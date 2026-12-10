import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { billingHandoffs, billingLocationPlans, billingWebhookEvents, programs, subscriptions, tenants } from "@/db/schema";
import { checkoutFirst, ownerTenant, terminLocations } from "./billing";
import { DomainError } from "./loyalty";
import { assertPlateOperator } from "./plates";
import { isBillingMonthEnd, nextBillingMonthEnd } from "./contract-end";
import { addDays, MIN_NOTICE_DAYS } from "./programme-end-date";
import { checkoutOpen, expectedFreeUntil, GUARANTEE_LINE, guaranteeSettings, isPlanCode, planCharge, PLANS, stripeEnabled, VAT_NOTE, vatMode, type PlanCode, type PriceKey } from "./stripe-config";

/**
 * Real billing through Stripe (ENG-055): hosted Checkout for the monthly subscription, the hosted customer portal for card
 * changes, invoices and cancellation, and signed webhooks. Runs only when the billing group is fully configured AND the
 * billing surface is shown; otherwise the local fixture in ./billing stays the only provider.
 */
type Env = Record<string, string | undefined>;
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const STRIPE_API_VERSION = "2025-03-31.basil";
const SIGNATURE_WINDOW_MS = 5 * 60_000;
export const STRIPE_EVENT_MAX_BYTES = 256 * 1024;
// A suspended (unpaid) subscription still exists in Stripe: the owner fixes the card in the portal, never a second checkout.
const RUNNING = ["active", "past_due", "suspended"];

export type StripeClient = (method: "GET" | "POST" | "DELETE", path: string, params?: Record<string, string>, idempotencyKey?: string) => Promise<unknown>;

const httpClient: StripeClient = async (method, path, params, idempotencyKey) => {
  if (process.env.NODE_ENV === "test") throw new Error("Tests must use a fake Stripe client");
  const form = new URLSearchParams(params).toString();
  const response = await fetch(`https://api.stripe.com/v1${path}${method === "GET" && form ? `?${form}` : ""}`, {
    method, signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, "Stripe-Version": STRIPE_API_VERSION, "Content-Type": "application/x-www-form-urlencoded", ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
    body: method === "POST" ? form : undefined,
  });
  const json = await response.json().catch(() => null) as { error?: { code?: string } } | null;
  // Stripe's error message can quote request values; only the status and the error code leave this function.
  if (!response.ok) throw new DomainError("PROVIDER_ERROR", `Stripe request failed (${response.status}${json?.error?.code ? `, ${json.error.code}` : ""})`);
  return json;
};
let client: StripeClient = httpClient;
/** Test seam: tests install a fake; never the real API. */
export function setStripeClient(next?: StripeClient) { client = next ?? httpClient; }

function requireStripe() { if (!stripeEnabled()) throw new DomainError("BILLING_DISABLED", "Live billing is unavailable"); }

const berlinDay = (at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(at);
const appUrl = (path: string) => new URL(path, process.env.PUBLIC_BASE_URL).toString();

const checkoutSession = z.object({ id: z.string().regex(/^cs_[A-Za-z0-9_]+$/), status: z.enum(["open", "complete", "expired"]), url: z.string().startsWith("https://checkout.stripe.com/").nullable() });
const stripePrice = z.object({ id: z.string(), active: z.boolean(), currency: z.string(), unit_amount: z.number().int().nullable(), recurring: z.object({ interval: z.string(), interval_count: z.number() }).nullable() });
const stripeSubscription = z.object({
  id: z.string().regex(/^sub_[A-Za-z0-9]+$/), customer: z.string(), start_date: z.number().int(),
  status: z.enum(["active", "trialing", "past_due", "unpaid", "paused", "canceled", "incomplete", "incomplete_expired"]),
  cancel_at_period_end: z.boolean(), cancel_at: z.number().int().nullable(), ended_at: z.number().int().nullable(),
  metadata: z.object({ tenant_id: z.uuid() }),
  billing_cycle_anchor: z.number().int().optional(),
  items: z.object({ data: z.array(z.object({ id: z.string(), price: z.object({ id: z.string() }).optional(), quantity: z.number().int(), current_period_start: z.number().int().optional(), current_period_end: z.number().int() })).min(1) }),
});
const stripeInvoice = z.object({
  id: z.string().regex(/^in_[A-Za-z0-9]+$/), customer: z.string(), status: z.string(), billing_reason: z.string().nullable(), created: z.number().int(),
  parent: z.object({ subscription_details: z.object({ subscription: z.string() }).nullable().optional() }).nullable().optional(),
  lines: z.object({ data: z.array(z.object({ id: z.string(), metadata: z.record(z.string(), z.string()).nullable().optional() })) }).optional(),
});
const taggedList = z.object({ data: z.array(z.object({ id: z.string(), metadata: z.record(z.string(), z.string()).nullable().optional() })) });
const stripeEvent = z.object({ id: z.string().regex(/^evt_[A-Za-z0-9]{8,100}$/), type: z.string().max(64), data: z.object({ object: z.object({ id: z.string().max(120) }) }) });

/** Our states for Stripe's. `incomplete_expired` is a first payment that never happened: back to the start, not a cancellation. */
export const STRIPE_STATUS = {
  active: "active", trialing: "active", past_due: "past_due", unpaid: "suspended", paused: "suspended",
  canceled: "cancelled", incomplete: "pending_checkout", incomplete_expired: "manual_pending",
} as const;

async function lockedSubscription(tx: Transaction, tenantId: string) {
  const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.tenantId, tenantId)).for("update");
  if (!sub) throw new DomainError("NOT_FOUND", "Dein Abo haben wir nicht gefunden. Bitte wende dich an den Support.");
  return sub;
}

/** A Stripe price, verified against its amount in PLANS, so a swapped or wrong price ID is refused, never charged. */
async function verifiedPrice(key: PriceKey) {
  const price = stripePrice.parse(await client("GET", `/prices/${process.env[PLANS[key].priceEnv]}`));
  if (!price.active || price.currency !== "eur" || price.unit_amount !== PLANS[key].priceMinor || price.recurring?.interval !== "month" || price.recurring.interval_count !== 1) {
    throw new DomainError("PLAN_MISCONFIGURED", "The Stripe price does not match the plan");
  }
  return price;
}

/** The charge's lines as Stripe form fields (`items` for a subscription, `line_items` for checkout), each price verified. */
async function stripeLines(charge: NonNullable<ReturnType<typeof planCharge>>, field: "items" | "line_items") {
  const params: Record<string, string> = {};
  for (const [index, line] of charge.lines.entries()) {
    params[`${field}[${index}][price]`] = (await verifiedPrice(line.key)).id;
    params[`${field}[${index}][quantity]`] = String(line.quantity);
  }
  return params;
}

/** The VAT mode, with the 19 % rate verified (active, exclusive) when it is "standard". */
async function verifiedVatMode() {
  const mode = vatMode();
  if (mode === "standard") {
    const rate = z.object({ active: z.boolean(), percentage: z.number(), inclusive: z.boolean() }).parse(await client("GET", `/tax_rates/${process.env.STRIPE_TAX_RATE_ID}`));
    if (!rate.active || rate.percentage !== 19 || rate.inclusive) throw new DomainError("PLAN_MISCONFIGURED", "The Stripe tax rate must be an active, exclusive 19 % rate");
  }
  return mode;
}

/** The shop's Stripe customer, created once. */
async function ensureCustomer(tx: Transaction, sub: { tenantId: string; providerCustomerId: string | null }) {
  if (sub.providerCustomerId) return sub.providerCustomerId;
  const [shop] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, sub.tenantId));
  // Every invoice names the shop (custom field) next to the owner's name and address. Kleinunternehmer: the § 19 UStG note
  // is the footer and prices carry no tax rate; with no VAT mode set, no VAT wording at all (D-021).
  // shortcut: the VAT mode is fixed per customer and subscription when billing starts; switching a running shop needs a one-time Stripe update, add a job if an operator ever registers for VAT mid-contract.
  const customer = z.object({ id: z.string().regex(/^cus_[A-Za-z0-9]+$/) }).parse(await client("POST", "/customers", {
    "metadata[tenant_id]": sub.tenantId, "preferred_locales[0]": "de", "invoice_settings[custom_fields][0][name]": "Geschäft", "invoice_settings[custom_fields][0][value]": shop.name.slice(0, 140),
    ...(vatMode() === "kleinunternehmer" ? { "invoice_settings[footer]": VAT_NOTE } : {}),
  }, `customer-${sub.tenantId}`));
  await tx.update(subscriptions).set({ providerCustomerId: customer.id }).where(eq(subscriptions.tenantId, sub.tenantId));
  return customer.id;
}

/** The owner-facing last free day (Berlin, YYYY-MM-DD) for a free month that ends at `freeUntil` (Legal: trial end minus one day). */
export const lastFreeDay = (freeUntil: Date) => berlinDay(new Date(freeUntil.getTime() - 86_400_000));

/**
 * Legal (1 Nov): a cancellation that reached us by the last free day (Berlin, until 23:59) ends on the later of that day and
 * the request day + 14, so customers see the end at least 14 days ahead, and is never charged. The earliest request among the
 * business's running programmes counts (an ended location's old request doesn't, review R-3); null when there is no free
 * month or no request inside it.
 */
async function freeMonthRequestEnd(executor: Pick<Transaction, "select">, sub: { tenantId: string; freeUntil: Date | null; startedAt: Date | null }) {
  if (!sub.freeUntil) return null;
  // Only requests made since this subscription started (CTO ruling on R-3): an older one belongs to no free month of it.
  const [row] = await executor.select({ requested: sql<Date | null>`min(${programs.cancellationRequestedAt})` }).from(programs)
    .where(and(eq(programs.tenantId, sub.tenantId), eq(programs.status, "active"), sub.startedAt ? sql`${programs.cancellationRequestedAt} >= ${sub.startedAt.toISOString()}::timestamptz` : undefined));
  if (!row?.requested) return null;
  const day = berlinDay(new Date(row.requested));
  const lastFree = lastFreeDay(sub.freeUntil);
  if (day > lastFree) return null;
  const notice = addDays(day, MIN_NOTICE_DAYS);
  return notice > lastFree ? notice : lastFree;
}

/**
 * Operator, at go-live (§ 2 (1): the start day is the day billing is switched on): starts the shop's Stripe subscription with
 * the free first month (ENG-123, D-021). No payment method is asked for, no trial is used and no invoice is issued: the
 * subscription's first billing date is set to the same date next month with proration off, so Stripe's first invoice is the
 * month-two invoice (acceptance 10). The plan defaults to the list price; one unit per location that starts with the shop.
 */
// § 14 UStG: the invoice names the recipient with full name and address; the operator records them at go-live (CTO, 28 Oct).
const billingRecipient = z.object({
  name: z.string().trim().min(2).max(120), line1: z.string().trim().min(3).max(120),
  postalCode: z.string().trim().regex(/^\d{5}$/), city: z.string().trim().min(2).max(80),
  // Stripe sends invoices, payment reminders and receipts only to the customer's email; a go-live customer never passes Checkout.
  email: z.email().max(254),
}).strict();

export async function startBilling(input: { actorUserId: string; env: Env; tenantId: string; billing: unknown; at?: Date }) {
  requireStripe();
  if (!z.uuid().safeParse(input.tenantId).success) throw new DomainError("INVALID_INPUT", "Bitte wähle ein gültiges Geschäft.");
  const recipient = billingRecipient.safeParse(input.billing);
  if (!recipient.success) throw new DomainError("INVALID_INPUT", "Bitte gib Name, Straße, Postleitzahl, Ort und E-Mail-Adresse für die Rechnung an.");
  const at = input.at ?? new Date();
  // The anchor is that day of the month at 00:00 UTC; in the first hours after Berlin midnight that UTC moment is still ahead, which would end the free month within hours.
  if (berlinDay(at) !== at.toISOString().slice(0, 10)) throw new DomainError("BILLING_START_TIME", "Bitte schalte die Abrechnung nach 2 Uhr frei.");
  return db.transaction(async tx => {
    await assertPlateOperator(tx, input.actorUserId, input.env);
    let sub = await lockedSubscription(tx, input.tenantId);
    // shortcut: one free month per shop, ever; a restart after a cancellation goes through the owner's checkout. Add a restart path if shops come back.
    if (sub.providerSubscriptionId || sub.freeUntil) throw new DomainError("BILLING_STATE", "Die Abrechnung für dieses Geschäft wurde schon gestartet.");
    // The free month belongs to the older Fassungen only (Legal, 2 Dec); a newer shop starts by its owner's checkout.
    if (await checkoutFirst(tx, sub.tenantId)) throw new DomainError("BILLING_STATE", "Dieses Geschäft schließt das Abo vor dem Go-live im Inhaberbereich ab. Ein kostenloser Monat gilt dafür nicht.");
    if (sub.currency !== "EUR") throw new DomainError("PLAN_UNAVAILABLE", "Tarife gibt es nur in Euro. Bitte prüfe die Währung des Geschäfts.");
    if (!isPlanCode(sub.planCode)) sub = await applyPlan(tx, sub.tenantId, "list");
    const charge = planCharge(sub, await terminLocations(tx, sub.tenantId))!;
    const lines = await stripeLines(charge, "items");
    const standardVat = await verifiedVatMode() === "standard";
    const customer = await ensureCustomer(tx, sub);
    await client("POST", `/customers/${customer}`, {
      name: recipient.data.name, email: recipient.data.email, "address[line1]": recipient.data.line1, "address[postal_code]": recipient.data.postalCode,
      "address[city]": recipient.data.city, "address[country]": "DE",
    });
    const created = stripeSubscription.parse(await client("POST", "/subscriptions", {
      customer, ...lines, "metadata[tenant_id]": sub.tenantId,
      "billing_cycle_anchor_config[day_of_month]": String(Number(berlinDay(at).slice(8))), "billing_cycle_anchor_config[hour]": "0",
      "billing_cycle_anchor_config[minute]": "0", "billing_cycle_anchor_config[second]": "0", proration_behavior: "none",
      collection_method: "charge_automatically", "payment_settings[save_default_payment_method]": "on_subscription",
      ...(standardVat ? { "default_tax_rates[0]": process.env.STRIPE_TAX_RATE_ID! } : {}),
    }, `billing-start-${sub.tenantId}`));
    const expected = expectedFreeUntil(at);
    if (created.billing_cycle_anchor !== Math.floor(expected.getTime() / 1000)) {
      // Never keep a subscription whose free month is not the one the contract promises.
      await client("DELETE", `/subscriptions/${created.id}`, {}, `billing-start-undo-${created.id}`);
      throw new DomainError("PROVIDER_ERROR", "Stripe set an unexpected first billing date");
    }
    await tx.update(subscriptions).set({
      status: STRIPE_STATUS[created.status], provider: "stripe", providerSubscriptionId: created.id, startedAt: new Date(created.start_date * 1000),
      freeUntil: expected, currentPeriodEnd: new Date(created.items.data[0].current_period_end * 1000), cancelAtPeriodEnd: false, updatedAt: at,
    }).where(eq(subscriptions.tenantId, sub.tenantId));
    return { tenantId: sub.tenantId, planCode: charge.planCode, freeUntil: expected, lastFreeDay: lastFreeDay(expected) };
  });
}

/** Owner: open (or reuse) a Stripe Checkout at the list price, one unit per location. */
export async function createStripeCheckout(actorUserId: string, at = new Date()) {
  requireStripe();
  // shortcut: Stripe calls run inside the row lock, which serializes one shop's checkouts (no second open session); fine at pilot volume.
  return db.transaction(async tx => {
    const tenantId = await ownerTenant(actorUserId, tx);
    let sub = await lockedSubscription(tx, tenantId);
    if (!checkoutOpen(sub, await checkoutFirst(tx, tenantId))) throw new DomainError("BILLING_STATE", "Für dieses Geschäft läuft bereits ein Abo oder die Abrechnung startet mit dem Go-live.");
    const charge = planCharge(sub, await terminLocations(tx, tenantId));
    if (!charge) throw new DomainError("PLAN_UNAVAILABLE", "Tarife gibt es nur in Euro. Bitte wende dich an den Support.");
    if (!isPlanCode(sub.planCode)) sub = await applyPlan(tx, sub.tenantId, "list");
    const amountMinor = charge.totalMinor;
    const [pending] = await tx.select().from(billingHandoffs).where(and(eq(billingHandoffs.tenantId, tenantId), eq(billingHandoffs.provider, "stripe"), eq(billingHandoffs.status, "pending")))
      .orderBy(desc(billingHandoffs.createdAt)).limit(1);
    if (pending?.providerRef) {
      const open = checkoutSession.parse(await client("GET", `/checkout/sessions/${pending.providerRef}`));
      if (open.status === "open" && open.url && pending.amountMinor === amountMinor) return { provider: "stripe" as const, url: open.url };
      if (open.status === "complete") throw new DomainError("BILLING_STATE", "Die Zahlung wird gerade bestätigt. Bitte lade die Seite gleich neu.");
      // The total changed (a location was added): close the old session so it can never complete later.
      if (open.status === "open") await client("POST", `/checkout/sessions/${open.id}/expire`, {}, `expire-${open.id}`);
      await tx.update(billingHandoffs).set({ status: "expired", completedAt: at }).where(eq(billingHandoffs.id, pending.id));
    }
    const lines = await stripeLines(charge, "line_items");
    const standardVat = await verifiedVatMode() === "standard";
    const customerId = await ensureCustomer(tx, sub);
    const [handoff] = await tx.insert(billingHandoffs).values({ tenantId, provider: "stripe", currency: "EUR", amountMinor, createdAt: at }).returning();
    const session = checkoutSession.parse(await client("POST", "/checkout/sessions", {
      mode: "subscription", customer: customerId, client_reference_id: tenantId, locale: "de",
      ...lines,
      "subscription_data[metadata][tenant_id]": tenantId, "metadata[handoff_id]": handoff.id,
      billing_address_collection: "required", "customer_update[address]": "auto", "customer_update[name]": "auto",
      ...(standardVat ? { "subscription_data[default_tax_rates][0]": process.env.STRIPE_TAX_RATE_ID! } : {}),
      success_url: appUrl("/merchant/billing?checkout=done"), cancel_url: appUrl("/merchant/billing"),
    }, `checkout-${handoff.id}`));
    if (session.status !== "open" || !session.url) throw new DomainError("PROVIDER_ERROR", "Stripe did not open a checkout");
    await tx.update(billingHandoffs).set({ providerRef: session.id }).where(eq(billingHandoffs.id, handoff.id));
    await tx.update(subscriptions).set({ status: "pending_checkout", updatedAt: at }).where(eq(subscriptions.tenantId, tenantId));
    return { provider: "stripe" as const, url: session.url };
  });
}

/** Owner: the Stripe customer portal (card, invoices, cancellation at period end). */
export async function createStripePortal(actorUserId: string) {
  requireStripe();
  const tenantId = await ownerTenant(actorUserId);
  const [sub] = await db.select({ customerId: subscriptions.providerCustomerId }).from(subscriptions).where(eq(subscriptions.tenantId, tenantId));
  if (!sub?.customerId) throw new DomainError("BILLING_STATE", "Es gibt noch kein Zahlungskonto für dieses Geschäft.");
  const session = z.object({ url: z.string().startsWith("https://billing.stripe.com/") }).parse(await client("POST", "/billing_portal/sessions", { customer: sub.customerId, return_url: appUrl("/merchant/billing"), locale: "de" }));
  return { provider: "stripe" as const, url: session.url };
}

/** Stripe's `Stripe-Signature`: t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">[,v1=…]. Constant-time, five-minute window. */
export function verifyStripeSignature(raw: string, header: string, secret: string, at: Date) {
  const pairs = header.split(",").map(part => { const i = part.indexOf("="); return [part.slice(0, i), part.slice(i + 1)]; });
  const time = pairs.find(([key]) => key === "t")?.[1] ?? "";
  const received = pairs.filter(([key, value]) => key === "v1" && /^[a-f0-9]{64}$/.test(value)).map(([, value]) => Buffer.from(value, "hex"));
  if (!/^\d{9,11}$/.test(time) || !received.length) throw new DomainError("INVALID_SIGNATURE", "Invalid Stripe signature");
  if (Math.abs(at.getTime() - Number(time) * 1000) > SIGNATURE_WINDOW_MS) throw new DomainError("INVALID_SIGNATURE", "Expired Stripe signature");
  const expected = createHmac("sha256", secret).update(`${time}.${raw}`).digest();
  if (!received.some(value => timingSafeEqual(value, expected))) throw new DomainError("INVALID_SIGNATURE", "Invalid Stripe signature");
}

/**
 * Applies a signed `customer.subscription.*` or `invoice.created` event. Out-of-order safe: the event only says WHICH object
 * changed; what is written comes from that object as Stripe returns it now, read under the shop's row lock. Idempotent: an
 * event ID is stored once and a repeat is a no-op. Other event types are acknowledged and ignored.
 */
export async function applyStripeWebhook(raw: string, signature: string, at = new Date()) {
  requireStripe();
  if (Buffer.byteLength(raw) > STRIPE_EVENT_MAX_BYTES) throw new DomainError("TOO_LARGE", "Stripe event is too large");
  verifyStripeSignature(raw, signature, process.env.STRIPE_WEBHOOK_SECRET!, at);
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new DomainError("INVALID_JSON", "Invalid Stripe event"); }
  const event = stripeEvent.parse(parsed);
  if (!event.type.startsWith("customer.subscription.") && event.type !== "invoice.created") return { status: "ignored" as const };
  const payloadHash = createHash("sha256").update(raw).digest("hex");
  const result = await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${event.id}::text, 13))`);
    const [prior] = await tx.select({ tenantId: billingWebhookEvents.tenantId }).from(billingWebhookEvents).where(eq(billingWebhookEvents.eventId, event.id));
    if (prior) return { status: "duplicate" as const, tenantId: prior.tenantId };
    if (event.type === "invoice.created") return decideStartGuarantee(tx, event.data.object.id, { eventId: event.id, eventType: event.type, payloadHash }, at);
    const current = stripeSubscription.parse(await client("GET", `/subscriptions/${event.data.object.id}`));
    const tenantId = current.metadata.tenant_id;
    const sub = await lockedSubscription(tx, tenantId);
    if (sub.providerCustomerId !== current.customer) throw new DomainError("NOT_FOUND", "Abo gehört nicht zu diesem Geschäft.");
    const status = STRIPE_STATUS[current.status];
    if (sub.providerSubscriptionId && sub.providerSubscriptionId !== current.id) {
      // A late event for a subscription this shop has replaced: record it, change nothing.
      if (status === "cancelled" || status === "manual_pending") {
        await tx.insert(billingWebhookEvents).values({ eventId: event.id, tenantId, eventType: event.type, payloadHash });
        return { status: "stale" as const };
      }
      if (RUNNING.includes(sub.status)) {
        // Stripe retries a refused event for days and only a 4xx shows; this fixed line is what someone searches for.
        console.error(`Billing: second Stripe subscription for tenant ${tenantId} refused; review in Stripe (kept ${sub.providerSubscriptionId})`);
        throw new DomainError("BILLING_STATE", "Zweites Stripe-Abo für dieses Geschäft, bitte prüfen.");
      }
    }
    const periodEnd = new Date(current.items.data[0].current_period_end * 1000);
    const cancelling = status !== "cancelled" && (current.cancel_at_period_end || current.cancel_at !== null);
    await tx.update(subscriptions).set({
      status, provider: "stripe", providerSubscriptionId: current.id, currentPeriodEnd: periodEnd, cancelAtPeriodEnd: cancelling, graceUntil: null,
      startedAt: sub.providerSubscriptionId === current.id && sub.startedAt ? sub.startedAt : new Date(current.start_date * 1000), updatedAt: at,
    }).where(eq(subscriptions.tenantId, tenantId));
    if (status === "active") await tx.update(billingHandoffs).set({ status: "complete", completedAt: at }).where(and(eq(billingHandoffs.tenantId, tenantId), eq(billingHandoffs.provider, "stripe"), eq(billingHandoffs.status, "pending")));
    if (cancelling || status === "cancelled") {
      // #84: a Stripe cancellation proposes the programme's PROVISIONAL end date (the last paid Berlin day); only the operator's confirmation ends it.
      const endsAt = new Date(((current.cancel_at ?? current.ended_at) ?? current.items.data[0].current_period_end) * 1000);
      await tx.update(programs).set({ cancellationEndDate: berlinDay(endsAt), cancellationRequestedAt: at })
        .where(and(eq(programs.tenantId, tenantId), eq(programs.status, "active"), isNull(programs.cancellationEndDate)));
    } else if (sub.cancelAtPeriodEnd && sub.currentPeriodEnd) {
      // Cancellation withdrawn in the portal: remove the provisional date this link set (same day, still unconfirmed); an owner's own request or a confirmed date stays.
      await tx.update(programs).set({ cancellationEndDate: null, cancellationRequestedAt: null })
        .where(and(eq(programs.tenantId, tenantId), eq(programs.status, "active"), isNull(programs.cancellationConfirmedAt), eq(programs.cancellationEndDate, berlinDay(sub.currentPeriodEnd))));
    }
    await tx.insert(billingWebhookEvents).values({ eventId: event.id, tenantId, eventType: event.type, payloadHash });
    return { status: "applied" as const, tenantId };
  });
  // The guarantee decision is committed above; only now is the credit issued. If it fails, the error makes Stripe retry the
  // event, whose duplicate delivery lands here again and finishes the credit (the daily sweep is the backstop).
  if (event.type === "invoice.created" && "tenantId" in result && result.tenantId) await creditOwedGuarantees(result.tenantId);
  // ENG-125 (R-2): a renewal starts the billing month that may hold the shop's confirmed end; tell Stripe now. A failure is
  // left to the daily sweep rather than to Stripe's retry of an event that is already recorded.
  if (result.status === "applied" && "tenantId" in result && result.tenantId) {
    const tenantId = result.tenantId;
    await syncShopEnd(tenantId, at).catch(error => console.error(`Billing: Stripe end not synced for tenant ${tenantId} after a webhook (${error instanceof Error && "code" in error ? String(error.code) : "error"}); the daily billing job retries`));
  }
  return { status: result.status };
}

async function applyPlan(tx: Transaction, tenantId: string, planCode: PlanCode) {
  const priceMinor = PLANS[planCode].priceMinor;
  const [updated] = await tx.update(subscriptions).set({ planCode, priceMinor, updatedAt: new Date() }).where(eq(subscriptions.tenantId, tenantId)).returning();
  await tx.update(billingLocationPlans).set({ priceMinor }).where(eq(billingLocationPlans.tenantId, tenantId));
  return updated;
}

/**
 * Operator: the owner cancelled inside the free month (§ 2 (3): the contract ends with it and costs nothing). The subscription
 * is active from day one, so Stripe would still draw the month-two invoice at free_until; this ends it late on the last free
 * day (Berlin), before the first billing date, with proration off, so no invoice is ever created. The webhook then proposes
 * that day as the programmes' end date in the Kündigungen block, and the operator confirms it as for any cancellation (#84).
 */
export async function endInFreeMonth(input: { actorUserId: string; env: Env; tenantId: string; at?: Date }) {
  requireStripe();
  if (!z.uuid().safeParse(input.tenantId).success) throw new DomainError("INVALID_INPUT", "Bitte wähle ein gültiges Geschäft.");
  const at = input.at ?? new Date();
  return db.transaction(async tx => {
    await assertPlateOperator(tx, input.actorUserId, input.env);
    const sub = await lockedSubscription(tx, input.tenantId);
    if (!sub.freeUntil || !sub.providerSubscriptionId || at >= sub.freeUntil) throw new DomainError("BILLING_STATE", "Das Geschäft ist nicht im kostenlosen Monat.");
    // Three hours before the first billing date is still the last free day in Berlin in summer and winter.
    const endsAt = Math.floor(sub.freeUntil.getTime() / 1000) - 3 * 3600;
    // In those last hours that moment has passed and Stripe refuses a past cancel_at: end it now, with no final invoice.
    if (endsAt <= Math.floor(at.getTime() / 1000)) await client("DELETE", `/subscriptions/${sub.providerSubscriptionId}`, { invoice_now: "false", prorate: "false" }, `free-month-end-${sub.providerSubscriptionId}`);
    else await client("POST", `/subscriptions/${sub.providerSubscriptionId}`, { cancel_at: String(endsAt), proration_behavior: "none" }, `free-month-end-${sub.providerSubscriptionId}`);
    // Recorded as what Stripe holds, so an owner's withdrawal before the confirmation clears it again (review N-2). The last
    // free day is proposed here too, not only by the webhook, so no sweep in between can read the end as withdrawn.
    await tx.update(subscriptions).set({ cancelAtPeriodEnd: true, billingEndsAt: new Date(endsAt * 1000), updatedAt: at }).where(eq(subscriptions.tenantId, sub.tenantId));
    // Legal (1 Nov): the later of the last free day and the request day + 14; Stripe still ends with the free month.
    const notice = addDays(berlinDay(at), MIN_NOTICE_DAYS);
    const proposed = notice > lastFreeDay(sub.freeUntil) ? notice : lastFreeDay(sub.freeUntil);
    await tx.update(programs).set({ cancellationEndDate: proposed, cancellationRequestedAt: at })
      .where(and(eq(programs.tenantId, sub.tenantId), eq(programs.status, "active"), isNull(programs.cancellationEndDate)));
    return { tenantId: sub.tenantId, lastFreeDay: lastFreeDay(sub.freeUntil) };
  });
}

/**
 * ENG-125 (gate before live billing): the shop's Stripe subscription ends with the operator's confirmed end (#84). The
 * subscription is per business and programmes are per location, so it ends once no running programme is left without a
 * confirmed end date, with the billing month that contains the latest confirmed day. Pilot § 2: the contract ends on the last
 * day of a billing month, and that month is billed in full, never pro rata. So Stripe is told only once that month is the
 * current one (cancel_at_period_end); an end in a later month is held here and sent by the renewal webhook or the daily
 * sweep (review R-2, CTO ruling (a)), because Stripe prorates a cancel_at in a future period whatever the request says.
 * Inside the free month, #160's rule: cancel_at = free_until − 3 h, so no first invoice (at once, with no invoice, in its
 * last hours). What Stripe holds is recorded in billing_ends_at: a retry, the sweep or a repeated confirmation finds it equal
 * and calls Stripe no second time. When the owner withdraws, Stripe's end is cleared, with proration off (review R-1).
 */
export async function syncShopEnd(tenantId: string, now = new Date()) {
  if (!stripeEnabled()) return { action: "disabled" as const };
  return db.transaction(async tx => {
    const sub = await lockedSubscription(tx, tenantId);
    if (sub.provider !== "stripe" || !sub.providerSubscriptionId || !RUNNING.includes(sub.status)) return { action: "none" as const };
    const confirmedOrEnded = sql`${programs.status} = 'ended' or ${programs.cancellationConfirmedAt} is not null`;
    const [row] = await tx.select({
      open: sql<number>`(count(*) filter (where ${programs.status} = 'active' and (${programs.cancellationConfirmedAt} is null or ${programs.cancellationEndDate} is null)))::int`,
      awaiting: sql<number>`(count(*) filter (where ${programs.status} = 'active' and ${programs.cancellationConfirmedAt} is null and ${programs.cancellationEndDate} is not null))::int`,
      lastDay: sql<string | null>`(max(${programs.cancellationEndDate}) filter (where ${confirmedOrEnded}))::text`,
    }).from(programs).where(eq(programs.tenantId, tenantId));
    // A proposed end the operator hasn't confirmed yet (such as „Gekündigt im kostenlosen Monat“) leaves Stripe as it is.
    if (row.open > 0 && row.awaiting > 0) return { action: "unchanged" as const, endsAt: sub.billingEndsAt };
    const id = sub.providerSubscriptionId;
    const freeEnd = sub.freeUntil ? new Date(sub.freeUntil.getTime() - 3 * 3600_000) : null;
    let target: Date | null = null;
    if (row.open === 0 && row.lastDay) {
      // A free-month cancellation stays free up to its notice end: Stripe ends with the free month, the programme runs on.
      const freeLast = await freeMonthRequestEnd(tx, sub);
      if (freeEnd && (row.lastDay <= lastFreeDay(sub.freeUntil!) || (freeLast && row.lastDay <= freeLast))) target = freeEnd;
      else {
        // Stripe's own period, not our copy: a missed renewal webhook must not let a billing month pass unsent.
        const periodEnd = new Date(stripeSubscription.parse(await client("GET", `/subscriptions/${id}`)).items.data[0].current_period_end * 1000);
        if (row.lastDay < berlinDay(periodEnd)) target = periodEnd;
      }
    }
    if ((target?.getTime() ?? null) === (sub.billingEndsAt?.getTime() ?? null)) return { action: "unchanged" as const, endsAt: target };
    const at = (value: Date | null) => value ? String(Math.floor(value.getTime() / 1000)) : "";
    const isFree = (value: Date | null) => !!value && !!freeEnd && value.getTime() === freeEnd.getTime();
    // One key per transition: a retry of this one replays it, a later end, withdrawal and the same end again gets its own.
    const key = `shop-end-${id}-${at(sub.billingEndsAt) || "none"}-${isFree(target) && target! <= now ? "now" : at(target) || "none"}-${sub.updatedAt.getTime()}`;
    if (!target) {
      // Removing a cancel_at inside the period stretches the period back; without "none" Stripe charges that stretch again (R-1).
      await client("POST", `/subscriptions/${id}`, isFree(sub.billingEndsAt) ? { cancel_at: "", proration_behavior: "none" } : { cancel_at_period_end: "false" }, key);
    } else if (isFree(target)) {
      if (target <= now) {
        await client("DELETE", `/subscriptions/${id}`, { invoice_now: "false", prorate: "false" }, key);
        // ENG-167 (CTO): a free-month cancellation entered after Stripe drew the first invoice (an e-mail that arrived in time)
        // must cost nothing: that invoice is voided, or deleted while still a draft.
        if (sub.freeUntil && now >= sub.freeUntil) await voidFirstInvoice(id, sub.freeUntil, key);
      } else await client("POST", `/subscriptions/${id}`, { cancel_at: at(target), proration_behavior: "none" }, key);
    } else await client("POST", `/subscriptions/${id}`, { cancel_at_period_end: "true" }, key);
    await tx.update(subscriptions).set({ billingEndsAt: target, cancelAtPeriodEnd: target !== null, updatedAt: now }).where(eq(subscriptions.tenantId, tenantId));
    return { action: !target ? "cleared" as const : isFree(target) && target <= now ? "ended" as const : "scheduled" as const, endsAt: target };
  });
}

/** The month-two invoice of a subscription whose free-month cancellation came in time: voided if open, deleted if a draft. */
async function voidFirstInvoice(subscriptionId: string, freeUntil: Date, key: string) {
  const list = z.object({ data: z.array(z.object({ id: z.string().regex(/^in_[A-Za-z0-9]+$/), status: z.string(), created: z.number().int() })) })
    .parse(await client("GET", "/invoices", { subscription: subscriptionId, limit: "10" }));
  for (const invoice of list.data.filter(item => item.created >= Math.floor(freeUntil.getTime() / 1000) - 3600)) {
    if (invoice.status === "draft") await client("DELETE", `/invoices/${invoice.id}`, {}, `${key}-${invoice.id}`);
    else if (invoice.status === "open") await client("POST", `/invoices/${invoice.id}/void`, {}, `${key}-${invoice.id}`);
    // A paid one means a payment method was on file: a refund is a person's decision, so it is named, not done here.
    else if (invoice.status === "paid") console.error(`Billing: invoice ${invoice.id} was paid after a free-month cancellation in time; refund it in Stripe`);
  }
}

/**
 * Pilot § 2 (Legal, G-1): the contract, and so the programme, ends only on the last day of a billing month. Billing months
 * start on the go-live day of the month (the shorter month's last day where it has none). Refuses any other day while a
 * Stripe subscription runs, so a calendar-month date can never drive Stripe; the error names the next valid day.
 */
export async function assertBillingMonthEnd(tenantId: string, endDate: string) {
  if (!stripeEnabled()) return;
  const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.tenantId, tenantId));
  const anchor = sub?.freeUntil ?? sub?.currentPeriodEnd;
  if (!sub || sub.provider !== "stripe" || !sub.providerSubscriptionId || !RUNNING.includes(sub.status) || !anchor) return;
  const day = Number(berlinDay(anchor).slice(8));
  // A cancellation from the free month: exactly its notice end, or a later billing-month end the shop agreed to; never earlier.
  const freeLast = await freeMonthRequestEnd(db, sub);
  if (freeLast && endDate === freeLast) return;
  if (freeLast && endDate < freeLast) throw new DomainError("NOT_BILLING_MONTH_END", `Die Kündigung kam im kostenlosen Monat: Das Vertragsende ist der ${freeLast} oder, mit Zustimmung des Geschäfts, ein späteres Ende eines Abrechnungsmonats.`);
  // One rule for every billing-month end (contract-end.ts, bounded; review #211 N-4).
  if (isBillingMonthEnd(endDate, day)) return;
  const next = nextBillingMonthEnd(endDate, day);
  throw new DomainError("NOT_BILLING_MONTH_END", `Das Vertragsende muss der letzte Tag eines Abrechnungsmonats sein (Abrechnung jeweils am ${day}.). Nächstes mögliches Ende: ${next}.`);
}

type Recorded = { eventId: string; eventType: string; payloadHash: string };

/**
 * Start guarantee (pilot agreement § 3 (5)), off by default, decided when Stripe drafts a subscription-cycle invoice, so the
 * credit lands on the month-2 invoice (a daily job could run after Stripe drew it). Per location, once: its first billing
 * month runs from the Berlin day it started billing (the subscription start, or the day a later location was added) to the
 * day before the same day a month later. It qualifies with fewer than START_GUARANTEE_MIN_CUSTOMERS distinct customers who
 * got a team-confirmed credit there (a cashier award, or an NFC tap award, which production only books after the cashier
 * confirms it; not reversed within that month; bonuses and open tap requests do not count). Outcomes: credit, reached, ineligible (cancelling or unpaid shop, contract after the cut-off day), late.
 * Only the decision is written here, in the webhook's transaction; the credit itself is issued after commit
 * (creditOwedGuarantees), so a retry can never credit twice.
 */
async function decideStartGuarantee(tx: Transaction, invoiceId: string, recorded: Recorded, at: Date) {
  const invoice = stripeInvoice.parse(await client("GET", `/invoices/${invoiceId}`));
  const subscriptionId = invoice.parent?.subscription_details?.subscription;
  const [owner] = subscriptionId ? await tx.select({ tenantId: subscriptions.tenantId }).from(subscriptions)
    .where(and(eq(subscriptions.providerSubscriptionId, subscriptionId), eq(subscriptions.providerCustomerId, invoice.customer))) : [];
  // Not an invoice of a subscription we know: nothing to decide and no shop to record the event against.
  if (!owner) return { status: "ignored" as const };
  const sub = await lockedSubscription(tx, owner.tenantId);
  const settings = guaranteeSettings(process.env);
  let decided = 0;
  if (settings && invoice.billing_reason === "subscription_cycle" && sub.startedAt) {
    const eligible = sub.status === "active" && !sub.cancelAtPeriodEnd && (!settings.cutoff || berlinDay(sub.startedAt) <= settings.cutoff);
    const invoiceAt = new Date(invoice.created * 1000).toISOString();
    // A reversal counts only inside the month it measures: one made later cannot pull a location under the threshold.
    const { rows } = await tx.execute(sql`SELECT p.location_id AS "locationId",
        ${invoiceAt}::timestamptz < ((w.first_day + interval '2 months')::date::timestamp AT TIME ZONE 'Europe/Berlin') AS "onTime",
        (SELECT count(DISTINCT l.membership_id) FROM ledger_entries l
          WHERE l.tenant_id = p.tenant_id AND l.location_id = p.location_id AND l.kind = 'award' AND l.source IN ('staff_online', 'staff_offline', 'nfc_tap')
            AND l.created_at >= w.month_start AND l.created_at < w.month_end
            AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.tenant_id = l.tenant_id AND r.reversal_of_id = l.id AND r.created_at < w.month_end))::int AS customers
      FROM billing_location_plans p
      CROSS JOIN LATERAL (SELECT (greatest(${sub.startedAt.toISOString()}::timestamptz, p.created_at) AT TIME ZONE 'Europe/Berlin')::date AS first_day) d
      CROSS JOIN LATERAL (SELECT d.first_day, (d.first_day::timestamp AT TIME ZONE 'Europe/Berlin') AS month_start,
        ((d.first_day + interval '1 month')::date::timestamp AT TIME ZONE 'Europe/Berlin') AS month_end) w
      WHERE p.tenant_id = ${sub.tenantId} AND p.guarantee_decided_at IS NULL AND ${invoiceAt}::timestamptz >= w.month_end
      ORDER BY p.location_id`);
    for (const row of rows as Array<{ locationId: string; onTime: boolean; customers: number }>) {
      const outcome = !eligible ? "ineligible" : !row.onTime ? "late" : row.customers < settings.minCustomers ? "credit" : "reached";
      await tx.update(billingLocationPlans).set({ guaranteeDecidedAt: at, guaranteeCustomers: row.customers, guaranteeOutcome: outcome, guaranteeInvoiceId: outcome === "credit" ? invoice.id : null })
        .where(and(eq(billingLocationPlans.tenantId, sub.tenantId), eq(billingLocationPlans.locationId, row.locationId)));
      decided += 1;
    }
  }
  await tx.insert(billingWebhookEvents).values({ ...recorded, tenantId: sub.tenantId });
  return { status: decided ? "applied" as const : "ignored" as const, tenantId: sub.tenantId };
}

/**
 * Issues every start-guarantee credit that is decided but not yet in Stripe (one shop, or all for the daily sweep). Each one
 * runs under its location row's lock with the key (invoice, location), sent both as the idempotency key and as metadata: a
 * line „Monat 2 kostenlos – Startgarantie“ of the location's monthly price on the month-2 invoice while it is a draft, or,
 * once Stripe finalized it, a credit note on that invoice with the same line and amount. A credit Stripe already holds under
 * that key (issued, but its id never stored, even after the 24-hour idempotency window) is recorded instead of issued again.
 * A failure leaves the credit owed (shown on /operator) and the next webhook retry or the daily sweep issues it.
 */
export async function creditOwedGuarantees(tenantId?: string) {
  const owed = await db.select({ tenantId: billingLocationPlans.tenantId, locationId: billingLocationPlans.locationId }).from(billingLocationPlans)
    .where(and(eq(billingLocationPlans.guaranteeOutcome, "credit"), isNull(billingLocationPlans.guaranteeCreditRef), tenantId ? eq(billingLocationPlans.tenantId, tenantId) : undefined));
  let credited = 0;
  for (const owedRow of owed) {
    credited += await db.transaction(async tx => {
      const [row] = await tx.select().from(billingLocationPlans).where(and(eq(billingLocationPlans.tenantId, owedRow.tenantId), eq(billingLocationPlans.locationId, owedRow.locationId), isNull(billingLocationPlans.guaranteeCreditRef))).for("update");
      if (!row?.guaranteeInvoiceId) return 0;
      const invoice = stripeInvoice.parse(await client("GET", `/invoices/${row.guaranteeInvoiceId}`));
      const key = `guarantee-${invoice.id}-${row.locationId}`;
      const tagged = (list: { id: string; metadata?: Record<string, string> | null }[] | undefined) => list?.find(item => item.metadata?.guarantee_key === key)?.id;
      // shortcut: reads the invoice's first page of lines and credit notes; a month-2 invoice has one line per location plus its credits, far below a page.
      const existing = tagged(invoice.lines?.data)
        ?? (invoice.status === "draft" ? undefined : tagged(taggedList.parse(await client("GET", "/credit_notes", { invoice: invoice.id, limit: "100" })).data));
      if (existing) {
        await tx.update(billingLocationPlans).set({ guaranteeCreditRef: existing }).where(and(eq(billingLocationPlans.tenantId, row.tenantId), eq(billingLocationPlans.locationId, row.locationId)));
        return 1;
      }
      const taxRate = vatMode() === "standard" ? process.env.STRIPE_TAX_RATE_ID! : null;
      // shortcut: a credit note on a paid invoice goes to the customer's Stripe balance (Stripe's default), used by the next invoice; verify in Stripe test mode before live.
      const created = z.object({ id: z.string().regex(/^(ii|cn)_[A-Za-z0-9]+$/) }).parse(invoice.status === "draft"
        ? await client("POST", "/invoiceitems", { customer: invoice.customer, invoice: invoice.id, amount: String(-row.priceMinor), currency: "eur", description: GUARANTEE_LINE, "metadata[guarantee_key]": key, ...(taxRate ? { "tax_rates[0]": taxRate } : {}) }, key)
        : await client("POST", "/credit_notes", { invoice: invoice.id, "lines[0][type]": "custom_line_item", "lines[0][description]": GUARANTEE_LINE, "lines[0][quantity]": "1", "lines[0][unit_amount]": String(row.priceMinor), "metadata[guarantee_key]": key, ...(taxRate ? { "lines[0][tax_rates][0]": taxRate } : {}) }, key));
      await tx.update(billingLocationPlans).set({ guaranteeCreditRef: created.id }).where(and(eq(billingLocationPlans.tenantId, row.tenantId), eq(billingLocationPlans.locationId, row.locationId)));
      console.log(`Start guarantee credited: tenant ${row.tenantId}, location ${row.locationId}, ${created.id.startsWith("cn_") ? "credit note" : "invoice line"}`);
      return 1;
    });
  }
  return credited;
}

/**
 * The worker's daily billing job: issues any start-guarantee credit still owed, and keeps one unit per location (a later
 * location pro rata from its start day, see below).
 */
export async function runBillingJob(env: Env = process.env) {
  if (!stripeEnabled(env)) return { quantities: 0, credited: 0, ends: 0 };
  // ENG-125, first (review N-1b): sends an end whose billing month has begun, and is the only retry for a failed Stripe call
  // at confirmation, withdrawal or renewal; the credits and quantities below can still throw for one shop. Caught per shop,
  // so it never holds them up.
  let ends = 0;
  const live = await db.select({ tenantId: subscriptions.tenantId }).from(subscriptions)
    .where(and(eq(subscriptions.provider, "stripe"), inArray(subscriptions.status, RUNNING), isNotNull(subscriptions.providerSubscriptionId)));
  for (const shop of live) {
    try { if (!["unchanged", "none"].includes((await syncShopEnd(shop.tenantId)).action)) ends += 1; }
    catch (error) { console.error(`Billing: Stripe end not synced for tenant ${shop.tenantId} (${error instanceof Error && "code" in error ? String(error.code) : "error"}); retried tomorrow`); }
  }
  const credited = await creditOwedGuarantees();
  const { quantities, failed } = await syncQuantities(env);
  return { quantities, failed, credited, ends };
}

/**
 * Stripe's items equal the shop's locations: the list price for each, the termin price for each with „Termin + Treue“. Run
 * daily for every running shop, and at once for one shop when the operator switches booking (ENG-382, Legal § 8: a switch-off
 * on the billing month's last day must reach Stripe before the next invoice). Returns how many subscriptions changed and how many failed.
 */
export async function syncQuantities(env: Env = process.env, tenantId?: string) {
  if (!stripeEnabled(env)) return { quantities: 0, failed: 0 };
  let quantities = 0;
  // The subqueries name the outer row in full: a bare tenant_id resolved to their own table and read every shop's locations.
  // past_due too (CTO, 3 Dec): a shop behind on a payment that gets Termin + Treue switched off must not keep paying the Termin + Treue price.
  const running = await db.select({ tenantId: subscriptions.tenantId, subscriptionId: subscriptions.providerSubscriptionId, locations: subscriptions.activeLocationCount, freeUntil: subscriptions.freeUntil,
    newestLocation: sql<Date>`(SELECT max(p.created_at) FROM billing_location_plans p WHERE p.tenant_id = "subscriptions"."tenant_id")`,
    newestTermin: sql<Date | null>`(SELECT max(b.updated_at) FROM booking_settings b JOIN billing_location_plans p ON p.tenant_id = b.tenant_id AND p.location_id = b.location_id WHERE b.tenant_id = "subscriptions"."tenant_id" AND b.enabled)` })
    .from(subscriptions).where(and(eq(subscriptions.provider, "stripe"), inArray(subscriptions.status, ["active", "past_due"]), isNotNull(subscriptions.providerSubscriptionId), tenantId ? eq(subscriptions.tenantId, tenantId) : undefined));
  // One shop's Stripe error must not stop the others: the operator's switch relies on this job as its retry (Reviewer N-3).
  // shortcut: the switch and this job at the same moment can both add the same price; Stripe refuses the second and the next run settles it.
  let failed = 0;
  for (const shop of running) {
    try {
      const items = stripeSubscription.parse(await client("GET", `/subscriptions/${shop.subscriptionId}`)).items.data;
      const terminItem = items.find(item => item.price?.id === env[PLANS.termin.priceEnv]);
      // Either item may be missing: a shop whose every location has Termin + Treue holds no list item (CTO review, 3 Dec).
      const listItem = items.find(other => other !== terminItem);
      const want = planCharge({ activeLocationCount: shop.locations, currency: "EUR" }, await terminLocations(db, shop.tenantId))!;
      const termin = want.lines.find(line => line.key === "termin")?.quantity ?? 0, list = shop.locations - termin;
      const had = terminItem?.quantity ?? 0, hadList = listItem?.quantity ?? 0;
      if (hadList === list && had === termin) continue;
      // K-09 (ENG-123): a location added later pays from its own start day, pro rata in the shop's running billing month, on the
      // shop's one invoice; it gets no free month, also when it starts inside the shop's free month. Fewer locations change the
      // quantity from the next invoice on.
      const since = Math.max(Math.floor(new Date(shop.newestLocation).getTime() / 1000), items[0].current_period_start ?? 0);
      if (listItem && !terminItem && termin === 0) {
        await client("POST", `/subscription_items/${listItem.id}`, listItem.quantity < shop.locations
          ? { quantity: String(shop.locations), proration_behavior: "create_prorations", proration_date: String(since) }
          : { quantity: String(shop.locations), proration_behavior: "none" });
        quantities += 1;
        continue;
      }
      // ENG-382, Vertragsbedingungen § 3 (5): switched on, the termin price applies from that day and the difference for the rest
      // of the month is prorated onto the next invoice, never inside an older Fassung's free month (§ 2 (2) sentence 3); switched off, it applies from the
      // next billing month. Both items change in one update, so Stripe credits the list price for the time it charges the termin price.
      // The operator's switch syncs at once, so updated_at is the switch time. shortcut: if that sync failed, the daily retry reads
      // updated_at, which an owner's setup save in between moves later (in the shop's favour); record the switch time if that matters.
      const grew = hadList + had < shop.locations, switchedOn = had < termin, free = shop.freeUntil !== null && shop.freeUntil > new Date();
      const prorate = grew || (switchedOn && !free);
      const from = Math.max(since, switchedOn && shop.newestTermin ? Math.floor(new Date(shop.newestTermin).getTime() / 1000) : 0);
      // Each price's item: kept with its new quantity, added with the verified price, or deleted at zero (Stripe keeps no empty item).
      const lines: Record<string, string> = {};
      for (const [key, current, quantity] of [["list", listItem, list], ["termin", terminItem, termin]] as const) {
        const at = `items[${Object.keys(lines).length / 2}]`;
        if (current) Object.assign(lines, quantity > 0 ? { [`${at}[id]`]: current.id, [`${at}[quantity]`]: String(quantity) } : { [`${at}[id]`]: current.id, [`${at}[deleted]`]: "true" });
        else if (quantity > 0) Object.assign(lines, { [`${at}[price]`]: (await verifiedPrice(key)).id, [`${at}[quantity]`]: String(quantity) });
      }
      await client("POST", `/subscriptions/${shop.subscriptionId}`, {
        ...lines, ...(prorate ? { proration_behavior: "create_prorations", proration_date: String(from) } : { proration_behavior: "none" }),
      });
      quantities += 1;
    } catch (error) {
      failed += 1;
      // The message carries the HTTP status and Stripe's error code only, never a key or customer data.
      console.error(`Billing: Stripe quantities not synced for tenant ${shop.tenantId} (${error instanceof DomainError ? error.message : "error"})`);
    }
  }
  return { quantities, failed };
}
