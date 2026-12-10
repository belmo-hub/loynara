import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { and, desc, eq, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { billingHandoffs, billingInvoices, billingLocationPlans, bookingSettings, billingWebhookEvents, locations, memberships, programs, staffRoles, subscriptions } from "@/db/schema";
import { DomainError } from "./loyalty";
import { checkoutOpen, planCharge, PLANS, stripeEnabled, vatNote } from "./stripe-config";
import { NO_FREE_MONTH_TERMS } from "./owner-contract";
import { paymentOpen } from "@/components/owner/billing-copy";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
const GRACE_MS = 7 * 86_400_000;
const SIGNATURE_WINDOW_MS = 5 * 60_000;

type BillingProvider = {
  name: "local_fixture";
  checkoutUrl(handoffId: string): string;
  sign(raw: string, at: Date): string;
  verify(raw: string, signature: string, at: Date): void;
};

function fixtureOrigin() {
  // Exact URLs reject pg query-string host/user overrides, including ones
  // that would redirect a seemingly local connection to another database.
  // TEST_PG_PORT lets an isolated worktree container stand in for the compose database in tests only.
  const testPort = process.env.TEST_PG_PORT && /^\d{4,5}$/.test(process.env.TEST_PG_PORT) ? process.env.TEST_PG_PORT : "54329";
  const testDatabase = process.env.NODE_ENV === "test" && process.env.DATABASE_URL === `postgresql://looplocal:looplocal_local_only@localhost:${testPort}/looplocal_test`;
  const localDatabase = process.env.DATABASE_URL === "postgresql://looplocal:looplocal_local_only@localhost:54329/looplocal";
  if (process.env.BILLING_FIXTURE_MODE !== "true" || process.env.NODE_ENV === "production" ||
      !(testDatabase || localDatabase) ||
      process.env.LIVE_BILLING_ENABLED === "true" ||
      (!testDatabase && (process.env.PUBLIC_BASE_URL !== "http://localhost:3000" || process.env.BETTER_AUTH_URL !== "http://localhost:3000")) ||
      (process.env.BILLING_FIXTURE_SECRET?.length ?? 0) < 32) {
    throw new DomainError("BILLING_DISABLED", "Local billing fixture is unavailable");
  }
  return "http://localhost:3000";
}

const fixtureProvider: BillingProvider = {
  name: "local_fixture",
  checkoutUrl(handoffId) { return `${fixtureOrigin()}/merchant/billing/fixture/${handoffId}`; },
  sign(raw, at) {
    fixtureOrigin();
    const time = Math.floor(at.getTime() / 1000);
    const value = createHmac("sha256", process.env.BILLING_FIXTURE_SECRET!).update(`${time}.${raw}`).digest("hex");
    return `t=${time},v1=${value}`;
  },
  verify(raw, signature, at) {
    fixtureOrigin();
    const match = /^t=(\d{10,11}),v1=([a-f0-9]{64})$/.exec(signature);
    if (!match) throw new DomainError("INVALID_SIGNATURE", "Invalid fixture webhook signature");
    const signedAt = Number(match[1]) * 1000;
    if (!Number.isSafeInteger(signedAt) || Math.abs(at.getTime() - signedAt) > SIGNATURE_WINDOW_MS) throw new DomainError("INVALID_SIGNATURE", "Expired fixture webhook signature");
    const expected = createHmac("sha256", process.env.BILLING_FIXTURE_SECRET!).update(`${match[1]}.${raw}`).digest();
    const received = Buffer.from(match[2], "hex");
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) throw new DomainError("INVALID_SIGNATURE", "Invalid fixture webhook signature");
  },
};

export function signFixtureWebhook(raw: string, at = new Date()) { return fixtureProvider.sign(raw, at); }
export function billingFixtureAvailable() { try { fixtureOrigin(); return true; } catch { return false; } }

export async function ownerTenant(actorUserId: string, tx: Transaction | typeof db = db) {
  const [role] = await tx.select({ tenantId: staffRoles.tenantId }).from(staffRoles)
    .where(and(eq(staffRoles.userId, actorUserId), eq(staffRoles.role, "owner"), eq(staffRoles.active, true))).limit(1);
  if (!role) throw new DomainError("FORBIDDEN", "Das darf nur die Inhaberin oder der Inhaber.");
  return role.tenantId;
}

/** ENG-382: the shop's billed locations with „Termin + Treue“ switched on, each charged the termin price (§ 3 (1)). */
export async function terminLocations(executor: Transaction | typeof db, tenantId: string) {
  const [row] = await executor.select({ count: sql<number>`count(*)::int` }).from(billingLocationPlans)
    .innerJoin(bookingSettings, and(eq(bookingSettings.tenantId, billingLocationPlans.tenantId), eq(bookingSettings.locationId, billingLocationPlans.locationId)))
    .where(and(eq(billingLocationPlans.tenantId, tenantId), eq(bookingSettings.enabled, true)));
  return row?.count ?? 0;
}

async function reconcileSubscription(tx: Transaction, tenantId: string, at: Date) {
  const [current] = await tx.select().from(subscriptions).where(eq(subscriptions.tenantId, tenantId)).for("update");
  if (!current) throw new DomainError("NOT_FOUND", "Dein Abo haben wir nicht gefunden. Bitte wende dich an den Support.");
  let status = current.status;
  if (current.cancelAtPeriodEnd && current.currentPeriodEnd && at >= current.currentPeriodEnd && ["active_fixture", "grace_fixture"].includes(status)) status = "cancelled";
  else if (status === "grace_fixture" && current.graceUntil && at >= current.graceUntil) status = "suspended_fixture";
  if (status === current.status) return current;
  const [updated] = await tx.update(subscriptions).set({ status, updatedAt: at }).where(eq(subscriptions.tenantId, tenantId)).returning();
  return updated;
}

/** Whether the shop pays by checkout before go-live instead of a free month: by its first 'register' acceptance (Legal: a later
 *  acceptance never takes an older shop's free month away); without one (a shop the operator made, a paper contract), by the
 *  Berlin day the shop was created (founder, 2 Dec: „No free month for all“). */
const checkoutFirstOf = (acceptance: SQL, createdAt: SQL) => sql<boolean>`coalesce((select a.terms_version >= ${NO_FREE_MONTH_TERMS} from owner_acceptances a
  where ${acceptance} and a.path = 'register' order by a.accepted_at, a.id limit 1),
  ((${createdAt}) at time zone 'Europe/Berlin')::date >= ${NO_FREE_MONTH_TERMS}::date, false)`;
export const checkoutFirstSql = (tenantId: SQLWrapper | string) =>
  checkoutFirstOf(sql`a.tenant_id = ${tenantId}`, sql`select t.created_at from tenants t where t.id = ${tenantId}`);
export async function checkoutFirst(tx: Transaction | typeof db, tenantId: string) {
  const { rows: [row] } = await tx.execute<{ first: boolean }>(sql`select ${checkoutFirstSql(tenantId)} as first`);
  return row.first === true;
}

/**
 * A-M4 (CTO, 6 Dec): whether Übersicht's payment notice shows, carried on /api/me so Übersicht spends none of Abrechnung's
 * read budget. One indexed read, no Stripe call, by Abrechnung's own rule: reconciling only moves the local test states,
 * so the stored status is the one Abrechnung shows.
 */
export async function paymentIssue(tx: Transaction | typeof db, tenantId: string) {
  const [row] = await tx.select({ status: subscriptions.status }).from(subscriptions).where(eq(subscriptions.tenantId, tenantId));
  return row ? paymentOpen({ liveBilling: stripeEnabled(), status: row.status }) : false;
}

/**
 * Founder, 2 Dec („block until paid“): a shop on the Fassung without the free month takes no new cards until its first
 * checkout is done; an older Fassung is unchanged. Only with live billing: without it nobody can pay (development, preview, demo).
 */
export async function awaitsAbo(tx: Transaction | typeof db, tenantId: string) {
  if (!stripeEnabled()) return false;
  const { rows: [row] } = await tx.execute<{ waiting: boolean }>(sql`select ${checkoutFirstSql(tenantId)}
    and exists (select 1 from subscriptions s where s.tenant_id = ${tenantId} and s.status in ('manual_pending', 'pending_checkout')) as waiting`);
  return row.waiting === true;
}
/**
 * Setup's last step, before the shop exists (CTO, 3 Dec): whether the shop set up now will await its Abo, by the same rule
 * as awaitsAbo (the user's acceptance is moved onto the new tenant; a new shop's subscription starts manual_pending).
 */
export async function setupAwaitsAbo(userId: string) {
  if (!stripeEnabled()) return false;
  // A shop the operator created already exists: its own rule decides, as awaitsAbo will after setup (Reviewer N-1, 3 Dec).
  const [owned] = await db.select({ tenantId: staffRoles.tenantId }).from(staffRoles)
    .where(and(eq(staffRoles.userId, userId), eq(staffRoles.role, "owner"), eq(staffRoles.active, true))).limit(1);
  if (owned) return checkoutFirst(db, owned.tenantId);
  const { rows: [row] } = await db.execute<{ first: boolean }>(sql`select ${checkoutFirstOf(sql`a.user_id = ${userId} and a.tenant_id is null`, sql`select now()`)} as first`);
  return row.first === true;
}
/** Marketing, 2 Dec: what a guest sees on /join and gets from enrolment while the shop awaits its Abo. */
export const AWAITS_ABO = { title: "Dieses Programm hat noch nicht begonnen.", text: "Eine Karte kannst du hier noch nicht erstellen. Frage beim nächsten Besuch am Tresen nach." } as const;
export async function joinAwaitsAbo(slug: string) {
  const [program] = await db.select({ tenantId: programs.tenantId }).from(programs).where(and(eq(programs.slug, slug), eq(programs.status, "active"))).limit(1);
  return program ? awaitsAbo(db, program.tenantId) : false;
}

const checkoutState = async (tx: Transaction, tenantId: string, subscription: { status: string; providerSubscriptionId: string | null }) => {
  const first = await checkoutFirst(tx, tenantId);
  return { checkoutOpen: checkoutOpen(subscription, first), checkoutFirst: first };
};

export async function getBillingOverview(actorUserId: string, at = new Date()) {
  return db.transaction(async tx => {
    const tenantId = await ownerTenant(actorUserId, tx);
    const subscription = await reconcileSubscription(tx, tenantId, at);
    const plans = await tx.select({ locationId: billingLocationPlans.locationId, locationName: locations.name, planCode: billingLocationPlans.planCode, priceMinor: billingLocationPlans.priceMinor, currency: billingLocationPlans.currency, memberLimit: billingLocationPlans.memberLimit, guaranteeOutcome: billingLocationPlans.guaranteeOutcome, bookingEnabled: sql<boolean>`coalesce(${bookingSettings.enabled}, false)` })
      .from(billingLocationPlans).innerJoin(locations, and(eq(locations.id, billingLocationPlans.locationId), eq(locations.tenantId, billingLocationPlans.tenantId)))
      .leftJoin(bookingSettings, and(eq(bookingSettings.tenantId, billingLocationPlans.tenantId), eq(bookingSettings.locationId, billingLocationPlans.locationId)))
      .where(eq(billingLocationPlans.tenantId, tenantId)).orderBy(locations.createdAt, locations.id);
    const locationUsage = await Promise.all(plans.map(async plan => {
      const [usage] = await tx.select({ activeMembers: sql<number>`count(*)::int` }).from(memberships)
        .innerJoin(programs, and(eq(programs.id, memberships.programId), eq(programs.tenantId, memberships.tenantId)))
        .where(and(eq(memberships.tenantId, tenantId), eq(programs.locationId, plan.locationId), sql`${memberships.closedAt} is null`));
      // A euro location with „Termin + Treue“ costs the termin price (ENG-382); otherwise its stored price.
      return { ...plan, priceMinor: plan.bookingEnabled && plan.currency === "EUR" ? PLANS.termin.priceMinor : plan.priceMinor, activeMembers: usage.activeMembers };
    }));
    const invoices = await tx.select({ id: billingInvoices.id, providerInvoiceId: billingInvoices.providerInvoiceId, status: billingInvoices.status, amountMinor: billingInvoices.amountMinor, currency: billingInvoices.currency, taxMinor: billingInvoices.taxMinor, periodEnd: billingInvoices.periodEnd, createdAt: billingInvoices.createdAt })
      .from(billingInvoices).where(eq(billingInvoices.tenantId, tenantId)).orderBy(desc(billingInvoices.createdAt)).limit(20);
    return {
      status: subscription.status, currency: subscription.currency, priceMinor: subscription.priceMinor,
      locationCount: locationUsage.length, monthlySubtotalMinor: locationUsage.reduce((sum, plan) => sum + plan.priceMinor, 0),
      locations: locationUsage, invoices, provider: subscription.provider, currentPeriodEnd: subscription.currentPeriodEnd,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd, graceUntil: subscription.graceUntil,
      // Live billing shows the amount Stripe will charge, from the same function as checkout; none before a plan is set.
      liveBilling: stripeEnabled(), charge: planCharge(subscription, locationUsage.filter(plan => plan.bookingEnabled).length), taxNote: vatNote(), planCode: subscription.planCode, paymentAccount: subscription.providerCustomerId !== null, ...await checkoutState(tx, tenantId, subscription), guaranteeApplied: locationUsage.some(plan => plan.guaranteeOutcome === "credit"),
      fixtureAvailable: billingFixtureAvailable(),
      countingRule: stripeEnabled()
        ? "Aktive Karten sind nicht geschlossene Mitgliedschaften je Standort. Der Monatsbetrag ist der Standortpreis mal die Zahl der Standorte."
        : "Aktive Karten sind nicht geschlossene Mitgliedschaften je Standort. Der Monatsbetrag ist die Summe der gespeicherten Standortpreise; Steuer ist nicht berechnet und es wird nichts abgebucht." + (billingFixtureAvailable() ? " Fixture-Belege sind keine Steuerrechnungen." : ""),
    };
  });
}

export async function createFixtureHandoff(actorUserId: string, at = new Date()) {
  const tenantId = await ownerTenant(actorUserId);
  fixtureOrigin();
  return db.transaction(async tx => {
    const subscription = await reconcileSubscription(tx, tenantId, at);
    if (!["manual_pending", "pending_checkout", "cancelled", "suspended_fixture"].includes(subscription.status)) throw new DomainError("BILLING_STATE", "Im aktuellen Abo-Status geht das nicht. Bitte lade die Seite neu.");
    const plans = await tx.select({ priceMinor: billingLocationPlans.priceMinor }).from(billingLocationPlans).where(eq(billingLocationPlans.tenantId, tenantId));
    const amountMinor = plans.reduce((sum, plan) => sum + plan.priceMinor, 0);
    if (!plans.length || amountMinor <= 0) throw new DomainError("PLAN_UNAVAILABLE", "Für deine Standorte ist noch kein Tarif hinterlegt. Bitte wende dich an den Support.");
    const [pending] = await tx.select().from(billingHandoffs).where(and(eq(billingHandoffs.tenantId, tenantId), eq(billingHandoffs.status, "pending"))).orderBy(desc(billingHandoffs.createdAt)).limit(1);
    if (pending) {
      if (pending.currency !== subscription.currency || pending.amountMinor !== amountMinor) throw new DomainError("BILLING_STATE", "Seit dem letzten Bezahlversuch hat sich dein Monatsbetrag geändert. Bitte wende dich an den Support.");
      return { id: pending.id, provider: fixtureProvider.name, status: pending.status, amountMinor, currency: pending.currency, url: fixtureProvider.checkoutUrl(pending.id) };
    }
    const [handoff] = await tx.insert(billingHandoffs).values({ tenantId, provider: fixtureProvider.name, currency: subscription.currency, amountMinor, createdAt: at }).returning();
    await tx.update(subscriptions).set({ status: "pending_checkout", updatedAt: at }).where(eq(subscriptions.tenantId, tenantId));
    return { id: handoff.id, provider: fixtureProvider.name, status: handoff.status, amountMinor, currency: handoff.currency, url: fixtureProvider.checkoutUrl(handoff.id) };
  });
}

export async function getFixtureHandoff(actorUserId: string, handoffId: string) {
  const tenantId = await ownerTenant(actorUserId);
  fixtureOrigin();
  if (!z.uuid().safeParse(handoffId).success) throw new DomainError("NOT_FOUND", "Diesen Bezahlvorgang haben wir nicht gefunden. Bitte lade die Seite neu.");
  const [handoff] = await db.select().from(billingHandoffs).where(and(eq(billingHandoffs.id, handoffId), eq(billingHandoffs.tenantId, tenantId))).limit(1);
  if (!handoff) throw new DomainError("NOT_FOUND", "Diesen Bezahlvorgang haben wir nicht gefunden. Bitte lade die Seite neu.");
  return handoff;
}

export async function cancelSubscriptionAtPeriodEnd(actorUserId: string, at = new Date()) {
  return db.transaction(async tx => {
    const tenantId = await ownerTenant(actorUserId, tx);
    const current = await reconcileSubscription(tx, tenantId, at);
    if (!["active_fixture", "grace_fixture"].includes(current.status) || !current.currentPeriodEnd) throw new DomainError("BILLING_STATE", "Es gibt kein laufendes Abo, das du kündigen kannst.");
    const [updated] = await tx.update(subscriptions).set({ cancelAtPeriodEnd: true, updatedAt: at }).where(eq(subscriptions.tenantId, tenantId)).returning();
    return { status: updated.status, cancelAtPeriodEnd: updated.cancelAtPeriodEnd, currentPeriodEnd: updated.currentPeriodEnd };
  });
}

const baseEvent = z.object({ id: z.string().regex(/^evt_[A-Za-z0-9-]{8,116}$/), tenantId: z.uuid(), handoffId: z.uuid(), occurredAt: z.iso.datetime() });
const webhookEvent = z.discriminatedUnion("type", [
  baseEvent.extend({ type: z.literal("checkout.completed"), invoiceId: z.string().regex(/^inv_[A-Za-z0-9-]{8,116}$/), amountMinor: z.number().int().positive(), currency: z.enum(["EUR", "MAD"]), periodEnd: z.iso.datetime() }).strict(),
  baseEvent.extend({ type: z.literal("payment.failed") }).strict(),
]);

export async function applyFixtureWebhook(raw: string, signature: string, at = new Date()) {
  if (Buffer.byteLength(raw) > 2048) throw new DomainError("TOO_LARGE", "Fixture event is too large");
  fixtureProvider.verify(raw, signature, at);
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new DomainError("INVALID_JSON", "Invalid fixture event"); }
  const event = webhookEvent.parse(parsed);
  const occurredAt = new Date(event.occurredAt);
  if (Math.abs(occurredAt.getTime() - at.getTime()) > SIGNATURE_WINDOW_MS) throw new DomainError("INVALID_EVENT_TIME", "Fixture event is outside the signed time window");
  const payloadHash = createHash("sha256").update(raw).digest("hex");
  return db.transaction(async tx => {
    // Provider event IDs are global. Serialize simultaneous reuse before
    // either merchant can write a fixture invoice or an outcome row.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${event.id}::text, 13))`);
    const [handoff] = await tx.select().from(billingHandoffs).where(eq(billingHandoffs.id, event.handoffId)).for("update");
    if (!handoff || handoff.tenantId !== event.tenantId || handoff.provider !== fixtureProvider.name) throw new DomainError("NOT_FOUND", "Diesen Bezahlvorgang haben wir nicht gefunden. Bitte lade die Seite neu.");
    const [prior] = await tx.select().from(billingWebhookEvents).where(eq(billingWebhookEvents.eventId, event.id));
    if (prior) {
      if (prior.payloadHash !== payloadHash || prior.tenantId !== event.tenantId) throw new DomainError("KEY_REUSED", "Fixture event ID reused with different content");
      return { status: "duplicate" as const };
    }
    const subscription = await reconcileSubscription(tx, event.tenantId, at);
    if (event.type === "checkout.completed") {
      if (event.currency !== handoff.currency || event.amountMinor !== handoff.amountMinor) throw new DomainError("AMOUNT_MISMATCH", "Fixture amount or currency differs from handoff");
      if (handoff.status !== "pending") throw new DomainError("BILLING_STATE", "Diese Zahlung ist schon abgeschlossen.");
      const periodEnd = new Date(event.periodEnd);
      if (periodEnd <= occurredAt) throw new DomainError("INVALID_PERIOD", "Fixture period must end after checkout");
      await tx.insert(billingInvoices).values({ tenantId: event.tenantId, handoffId: handoff.id, providerInvoiceId: event.invoiceId, status: "fixture_paid", currency: event.currency, amountMinor: event.amountMinor, taxMinor: null, periodEnd, createdAt: at });
      await tx.update(billingHandoffs).set({ status: "complete", completedAt: at }).where(eq(billingHandoffs.id, handoff.id));
      await tx.update(subscriptions).set({ status: "active_fixture", provider: fixtureProvider.name, currentPeriodEnd: periodEnd, cancelAtPeriodEnd: false, graceUntil: null, updatedAt: at }).where(eq(subscriptions.tenantId, event.tenantId));
    } else {
      if (handoff.status !== "complete" || !["active_fixture", "grace_fixture"].includes(subscription.status)) throw new DomainError("BILLING_STATE", "Es gibt keinen laufenden Abrechnungszeitraum.");
      const proposedGraceUntil = new Date(occurredAt.getTime() + GRACE_MS);
      const graceUntil = subscription.graceUntil && subscription.graceUntil < proposedGraceUntil ? subscription.graceUntil : proposedGraceUntil;
      await tx.update(subscriptions).set({ status: "grace_fixture", graceUntil, updatedAt: at }).where(eq(subscriptions.tenantId, event.tenantId));
    }
    await tx.insert(billingWebhookEvents).values({ eventId: event.id, tenantId: event.tenantId, eventType: event.type, payloadHash });
    return { status: "applied" as const };
  });
}

export async function completeFixtureHandoff(actorUserId: string, handoffId: string, at = new Date()) {
  const handoff = await getFixtureHandoff(actorUserId, handoffId);
  if (handoff.status !== "pending") throw new DomainError("BILLING_STATE", "Diese Zahlung ist schon abgeschlossen.");
  const event = { id: `evt_${randomUUID()}`, type: "checkout.completed", tenantId: handoff.tenantId, handoffId: handoff.id,
    invoiceId: `inv_${randomUUID()}`, amountMinor: handoff.amountMinor, currency: handoff.currency,
    periodEnd: new Date(at.getTime() + 30 * 86_400_000).toISOString(), occurredAt: at.toISOString() };
  const raw = JSON.stringify(event);
  return applyFixtureWebhook(raw, signFixtureWebhook(raw, at), at);
}
