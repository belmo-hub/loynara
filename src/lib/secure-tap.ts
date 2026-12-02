import { cookieValue, customerCookieAttributes, issueCustomerSession, readCustomerSession } from "./customer-session";
import { randomBytes } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { and, desc, eq, gt, inArray, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { ledgerEntries, locations, memberships, programs, secureTags, staffRoles, tapRequests, tenants } from "@/db/schema";
import { APPOINTMENT_ALREADY_CREDITED, DomainError, awardTapInTransaction, awardInTransaction, lockProgrammeForBooking, type AwardInput } from "./loyalty";
import { verifySdm } from "./secure-tap-crypto";
import { AUTOMATIC_TAP_REFUSAL, automaticTapAllowed, isProductionDeployment } from "./pilot-policy";
import { formatCardLocator } from "./card-locator";
import { ownerTenant } from "./billing";
import { programInForce } from "./rule-versions";
import { enqueueTapPush } from "./staff-push";
import { completeInAwardTransaction } from "./booking/cashier";
import { derivedProviderFromEnv, type TapKeyContext, type TapKeyProvider, type TapKeys } from "./nfc-keys";

export type { TapKeyProvider, TapKeys };
export type TapMode = "disabled" | "automatic_fixed" | "staff_confirmed";
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
const uidPattern = /^[a-f0-9]{14}$/;
type BoundTag = typeof secureTags.$inferSelect & { tenantId: string; locationId: string; programId: string };
/** Linked to a shop. Only an unlinked plate (or one revoked while unlinked) has no binding. */
const isBound = (tag: typeof secureTags.$inferSelect): tag is BoundTag => tag.tenantId !== null && tag.locationId !== null && tag.programId !== null;
const publicRefPattern = /^[A-Za-z0-9_-]{24}$/;
export function tapCookieName(programId: string) { return `loynara_member_${programId.replaceAll("-", "")}`; }
export function tapCookieHeader(programId: string, cardToken: string, origin: string, shared = false) {
  return `${tapCookieName(programId)}=${issueCustomerSession(programId, cardToken, shared)}; ${customerCookieAttributes(origin, "/api/tap")}`;
}
export function tapMemberSession(request: Request, programId: string) {
  return readCustomerSession(cookieValue(request, tapCookieName(programId)), programId);
}
export function tapCardToken(request: Request, programId: string): string | undefined {
  return tapMemberSession(request, programId)?.token;
}
export async function bindTapCard(token: string): Promise<string> {
  if (!/^card_[A-Za-z0-9_-]{32,80}$/.test(token)) throw new DomainError("NOT_FOUND", "Diese Karte haben wir nicht gefunden.");
  const [member] = await db.select({ programId: memberships.programId }).from(memberships).where(and(eq(memberships.cardToken, token), isNull(memberships.closedAt)));
  if (!member) throw new DomainError("NOT_FOUND", "Diese Karte haben wir nicht gefunden.");
  return member.programId;
}

// Synthetic file keys are for development, preview and device-test processes only. They are refused on the real
// production deployment, which is identified by the canonical production marker (the preview and device-test web
// processes also run NODE_ENV=production, so NODE_ENV cannot make this distinction). Production verifies taps with
// the derived provider (lib/nfc-keys) once the owner has approved where its master secret lives.
export const localTapKeyProvider: TapKeyProvider = {
  async getKeys(ref) {
    if (isProductionDeployment() || !process.env.TAP_SYNTHETIC_KEY_FILE || !/^[A-Za-z0-9_-]{1,80}$/.test(ref)) throw new DomainError("TAP_KEY_UNAVAILABLE", "Tap unavailable");
    const path = process.env.TAP_SYNTHETIC_KEY_FILE;
    const info = await stat(path);
    if ((info.mode & 0o077) !== 0) throw new DomainError("TAP_KEY_UNAVAILABLE", "Tap unavailable");
    const document = JSON.parse(await readFile(path, "utf8")) as Record<string, { metaReadKey?: string; fileReadKey?: string }>;
    const entry = document[ref];
    if (!entry || !/^[a-fA-F0-9]{32}$/.test(entry.metaReadKey ?? "") || !/^[a-fA-F0-9]{32}$/.test(entry.fileReadKey ?? "")) throw new DomainError("TAP_KEY_UNAVAILABLE", "Tap unavailable");
    return { metaReadKey: Buffer.from(entry.metaReadKey!, "hex"), fileReadKey: Buffer.from(entry.fileReadKey!, "hex") };
  },
};

/** The provider this deployment verifies taps with. Production: derived keys only. Elsewhere: derived if configured, else the synthetic file. */
export function defaultTapKeyProvider(): TapKeyProvider {
  const derived = derivedProviderFromEnv();
  if (isProductionDeployment()) {
    if (!derived) throw new DomainError("TAP_KEY_UNAVAILABLE", "Tap unavailable");
    return derived;
  }
  return derived ?? localTapKeyProvider;
}

async function owner(tx: Transaction, actorUserId: string, tenantId: string) {
  const [role] = await tx.select().from(staffRoles).where(and(eq(staffRoles.tenantId, tenantId), eq(staffRoles.userId, actorUserId), eq(staffRoles.role, "owner"), eq(staffRoles.active, true)));
  if (!role) throw new DomainError("FORBIDDEN", "Das darf nur die Inhaberin oder der Inhaber.");
}

export async function setTapPolicy(input: { actorUserId: string; programId: string; mode: TapMode; cooldownSeconds: number | null }) {
  if (input.mode === "automatic_fixed" && !automaticTapAllowed()) throw new DomainError("TAP_AUTOMATIC_NOT_ALLOWED", AUTOMATIC_TAP_REFUSAL);
  if (!["disabled", "automatic_fixed", "staff_confirmed"].includes(input.mode) || (input.mode !== "disabled" && (!Number.isInteger(input.cooldownSeconds) || input.cooldownSeconds === null || input.cooldownSeconds < 1 || input.cooldownSeconds > 86400))) throw new DomainError("INVALID_TAP_POLICY", "An approved cooldown is required");
  return db.transaction(async tx => {
    // The owner first: another shop's programme is never locked, and reads as not there (ENG-197).
    const tenantId = await ownerTenant(input.actorUserId, tx);
    const [program] = await tx.select().from(programs).where(and(eq(programs.id, input.programId), eq(programs.tenantId, tenantId))).for("update");
    if (!program) throw new DomainError("NOT_FOUND", "Dieses Programm haben wir nicht gefunden.");
    // A stamp tap is always one fixed stamp. Points are always entered and confirmed by the team, so only a fixed stamp
    // can ever be booked by the tap itself.
    const fixedStamp = program.type === "stamp" && program.earningMode === "manual";
    if (input.mode !== "disabled" && !fixedStamp && (program.type === "stamp" || input.mode === "automatic_fixed")) throw new DomainError("INVALID_TAP_POLICY", "Tap supports fixed stamps, or points confirmed by the team");
    await tx.update(programs).set({ tapMode: input.mode, tapCooldownSeconds: input.mode === "disabled" ? null : input.cooldownSeconds }).where(eq(programs.id, program.id));
    return { mode: input.mode, cooldownSeconds: input.mode === "disabled" ? null : input.cooldownSeconds };
  });
}

export type PreparedTagPolicy = { tenantId: string; locationId: string; programId: string; mode: "staff_confirmed"; cooldownSeconds: number };
function assertPreparedPolicy(program: typeof programs.$inferSelect, policy?: PreparedTagPolicy): void {
  if (policy && (program.id !== policy.programId || program.tenantId !== policy.tenantId || program.locationId !== policy.locationId || program.status !== "active" || program.tapMode !== policy.mode || program.tapCooldownSeconds !== policy.cooldownSeconds)) throw new DomainError("PREPARED_POLICY_MISMATCH", "Approved tag policy changed");
}
export async function provisionSecureTag(input: { actorUserId: string; programId: string; uid: string; keyRef: string; configVersion: number; replacesTagId?: string; expectedPolicy?: PreparedTagPolicy; /** The reference already written on the chip; generated when omitted. */ publicRef?: string }) {
  if (input.publicRef !== undefined && !publicRefPattern.test(input.publicRef)) throw new DomainError("INVALID_TAG", "Invalid tag reference");
  if (!uidPattern.test(input.uid) || !/^[A-Za-z0-9_-]{1,80}$/.test(input.keyRef) || !Number.isInteger(input.configVersion) || input.configVersion < 1) throw new DomainError("INVALID_TAG", "Invalid provisioning metadata");
  return db.transaction(async tx => {
    const [program] = await tx.select().from(programs).where(eq(programs.id, input.programId)).for("update");
    if (!program) throw new DomainError("INVALID_TAG", "Programme not found");
    await owner(tx, input.actorUserId, program.tenantId);
    assertPreparedPolicy(program, input.expectedPolicy);
    if (input.replacesTagId) {
      const [old] = await tx.select().from(secureTags).where(and(eq(secureTags.id, input.replacesTagId), eq(secureTags.tenantId, program.tenantId), eq(secureTags.programId, program.id))).for("update");
      if (!old || old.status !== "active") throw new DomainError("INVALID_TAG", "Active tag to replace not found");
      await tx.update(secureTags).set({ status: "replaced", revokedAt: new Date() }).where(eq(secureTags.id, old.id));
    }
    const [tag] = await tx.insert(secureTags).values({ publicRef: input.publicRef ?? randomBytes(18).toString("base64url"), tenantId: program.tenantId, locationId: program.locationId, programId: program.id, uid: input.uid, keyRef: input.keyRef, configVersion: input.configVersion, replacesTagId: input.replacesTagId, provisionedAt: new Date() }).returning();
    return { id: tag.id, publicRef: tag.publicRef, status: tag.status };
  });
}

export async function activateSecureTag(input: { actorUserId: string; tagId: string; expectedPolicy?: PreparedTagPolicy; expectedTag?: { uid: string; keyRef: string; publicRef: string }; /** Highest counter already seen (verification reads made during provisioning), so those URLs can never be replayed. */ initialCounter?: number }) {
  return db.transaction(async tx => {
    // Programme before tag, like taps, provisioning and replacement: locking the tag first deadlocked with a tap read of
    // this tag (programme, then tag). A tag never moves to another programme, so the plain lookup is safe.
    const [located] = await tx.select({ programId: secureTags.programId, tenantId: secureTags.tenantId }).from(secureTags).where(eq(secureTags.id, input.tagId));
    if (!located?.programId || !located.tenantId) throw new DomainError("NOT_FOUND", "Dieses Schild haben wir nicht gefunden.");
    const query = tx.select().from(programs).where(and(eq(programs.id, located.programId), eq(programs.tenantId, located.tenantId)));
    const [lockedProgram] = input.expectedPolicy ? await query.for("update") : [];
    const [tag] = await tx.select().from(secureTags).where(eq(secureTags.id, input.tagId)).for("update");
    if (!tag || tag.status !== "provisioned" || tag.programId !== located.programId || !isBound(tag)) throw new DomainError("NOT_FOUND", "Dieses Schild haben wir nicht gefunden.");
    await owner(tx, input.actorUserId, tag.tenantId);
    if (input.expectedTag && (tag.uid !== input.expectedTag.uid || tag.keyRef !== input.expectedTag.keyRef || tag.publicRef !== input.expectedTag.publicRef)) throw new DomainError("PREPARED_POLICY_MISMATCH", "Approved tag binding changed");
    const [program] = input.expectedPolicy ? [lockedProgram] : await query;
    if (!program || program.status !== "active" || program.tapMode === "disabled") throw new DomainError("TAP_DISABLED", "Tap is disabled");
    assertPreparedPolicy(program, input.expectedPolicy);
    if (input.expectedPolicy && tag.locationId !== input.expectedPolicy.locationId) throw new DomainError("PREPARED_POLICY_MISMATCH", "Approved location changed");
    await tx.update(secureTags).set({ status: "active", activatedAt: new Date(), ...(input.initialCounter ? { lastCounter: Math.max(tag.lastCounter, input.initialCounter) } : {}) }).where(eq(secureTags.id, tag.id));
    return { id: tag.id, status: "active" as const };
  });
}

export async function revokeSecureTag(input: { actorUserId: string; tagId: string }) {
  return db.transaction(async tx => {
    const [tag] = await tx.select().from(secureTags).where(eq(secureTags.id, input.tagId)).for("update");
    if (!tag || !isBound(tag)) throw new DomainError("NOT_FOUND", "Dieses Schild haben wir nicht gefunden.");
    await owner(tx, input.actorUserId, tag.tenantId);
    if (tag.status === "active" || tag.status === "provisioned") await tx.update(secureTags).set({ status: "revoked", revokedAt: new Date() }).where(eq(secureTags.id, tag.id));
    return { id: tag.id, status: "revoked" as const };
  });
}

/**
 * Console retirement of a shop's live tag (operator-plate revoke-tag): the owner rule of revokeSecureTag, but a dry run
 * unless `execute`, and only a provisioned or active tag that is not a plate (plates retire through unlink + revoke).
 */
export async function retireSecureTag(input: { actorUserId: string; tagId: string; execute: boolean }) {
  if (!/^[0-9a-f-]{36}$/i.test(input.tagId)) throw new DomainError("NOT_FOUND", "Dieses Schild haben wir nicht gefunden.");
  return db.transaction(async tx => {
    const [tag] = await tx.select().from(secureTags).where(eq(secureTags.id, input.tagId)).for("update");
    if (!tag || !isBound(tag)) throw new DomainError("NOT_FOUND", "Dieses Schild haben wir nicht gefunden.");
    await owner(tx, input.actorUserId, tag.tenantId);
    if (tag.plateLabel) throw new DomainError("TAG_IS_PLATE", "Use the plate commands for a plate");
    if (tag.status !== "active" && tag.status !== "provisioned") throw new DomainError("TAG_NOT_LIVE", "This tag was revoked or replaced");
    const summary = { tagId: tag.id, publicRef: tag.publicRef, was: tag.status, tenantId: tag.tenantId, programId: tag.programId, everTapped: tag.lastCounter > 0 };
    if (!input.execute) return { result: "would_revoke" as const, ...summary };
    await tx.update(secureTags).set({ status: "revoked", revokedAt: new Date() }).where(eq(secureTags.id, tag.id));
    return { result: "revoke" as const, ...summary };
  });
}

export async function replaceSecureTag(input: { actorUserId: string; tagId: string; uid: string; keyRef: string; configVersion: number }) {
  const [old] = await db.select().from(secureTags).where(eq(secureTags.id, input.tagId));
  if (!old || !isBound(old)) throw new DomainError("NOT_FOUND", "Dieses Schild haben wir nicht gefunden.");
  return provisionSecureTag({ actorUserId: input.actorUserId, programId: old.programId, uid: input.uid, keyRef: input.keyRef, configVersion: input.configVersion, replacesTagId: old.id });
}

type TapInput = { tagRef: string; fields: { encrypted: string; mac: string }; cardToken?: string; keyProvider?: TapKeyProvider; now?: Date };
export type TapResult = { customerActivityAt?: number; state: "awarded" | "already_processed" | "confirmed" | "cooldown" | "pending_staff" | "expired" | "cancelled" | "needs_enrollment" | "disabled"; expiresAt?: Date; merchantName: string; locationName: string; programName: string; programSlug: string; balance?: number; requestId?: string; statusRef?: string;
  /** The card number, so the guest can tell the cashier which waiting request is theirs. Never a credential. */
  cardLocator?: string;
  /** What the confirmation booked (one stamp, or the points the team entered). */
  credited?: number;
  /** Server-internal: the wake-up job created with a new pending request, sent right after commit. Never sent to the browser. */
  pushJobId?: string };

async function verifiedContext(tx: Transaction, input: TapInput) {
  if (!publicRefPattern.test(input.tagRef)) throw new DomainError("NOT_FOUND", "Dieses Schild funktioniert gerade nicht. Bitte sage an der Kasse Bescheid.");
  // Programme before tag, as in tag provisioning and replacement (programme, then the old tag). The request a tap
  // inserts takes a key-share lock on the programme through its foreign key; taken after the tag, that deadlocked
  // with a replacement of the same tag. Only an operator relink moves a plate to another programme; see the re-check below.
  const [located] = await tx.select({ programId: secureTags.programId }).from(secureTags).where(eq(secureTags.publicRef, input.tagRef));
  if (!located?.programId) throw new DomainError("NOT_FOUND", "Dieses Schild funktioniert gerade nicht. Bitte sage an der Kasse Bescheid.");
  await tx.select({ id: programs.id }).from(programs).where(eq(programs.id, located.programId)).for("key share");
  const [tag] = await tx.select().from(secureTags).where(eq(secureTags.publicRef, input.tagRef)).for("update");
  // An operator relink can move a plate between the two reads; the re-check under the lock refuses that tap.
  if (!tag || tag.status !== "active" || tag.programId !== located.programId || !isBound(tag)) throw new DomainError("NOT_FOUND", "Dieses Schild funktioniert gerade nicht. Bitte sage an der Kasse Bescheid.");
  const keys = await (input.keyProvider ?? defaultTapKeyProvider()).getKeys(tag.keyRef, { uid: tag.uid } satisfies TapKeyContext);
  let decoded: { uid: string; counter: number };
  try { decoded = verifySdm(input.fields, keys); }
  catch { throw new DomainError("INVALID_TAP", "Tap could not be verified"); }
  if (decoded.uid !== tag.uid || decoded.counter < 1) throw new DomainError("INVALID_TAP", "Tap could not be verified");
  const [row] = await tx.select({ program: programs, location: locations, tenant: tenants }).from(programs)
    .innerJoin(locations, and(eq(locations.id, programs.locationId), eq(locations.tenantId, programs.tenantId)))
    .innerJoin(tenants, eq(tenants.id, programs.tenantId))
    .where(and(eq(programs.id, tag.programId), eq(programs.tenantId, tag.tenantId), eq(programs.locationId, tag.locationId)));
  if (!row || row.program.status !== "active") throw new DomainError("NOT_FOUND", "Dieses Schild funktioniert gerade nicht. Bitte sage an der Kasse Bescheid.");
  return { tag, counter: decoded.counter, ...row };
}

export async function previewSecureTap(input: TapInput) {
  return db.transaction(async tx => {
    const { tag, program, location, tenant } = await verifiedContext(tx, input);
    const [member] = input.cardToken ? await tx.select({ id: memberships.id, cardLocator: memberships.cardLocator }).from(memberships).where(and(eq(memberships.cardToken, input.cardToken), eq(memberships.tenantId, tag.tenantId), eq(memberships.programId, tag.programId), isNull(memberships.closedAt))) : [];
    return { merchantName: tenant.name, locationName: location.name, programName: program.name, programSlug: program.slug, programType: program.type, brandColor: location.brandColor, mode: program.tapMode, hasMembership: Boolean(member), cardLocator: member ? formatCardLocator(member.cardLocator) : undefined, cardPath: member ? `/card/${input.cardToken}` : undefined };
  });
}

export async function processSecureTap(input: TapInput): Promise<TapResult> {
  const now = input.now ?? new Date();
  return db.transaction(async tx => {
    const { tag, counter, program, location, tenant } = await verifiedContext(tx, input);
    const base = { merchantName: tenant.name, locationName: location.name, programName: program.name, programSlug: program.slug };
    if (program.tapMode === "disabled" || !program.tapCooldownSeconds) return { ...base, state: "disabled" };
    const [member] = input.cardToken ? await tx.select().from(memberships).where(and(eq(memberships.cardToken, input.cardToken), eq(memberships.tenantId, tag.tenantId), eq(memberships.programId, tag.programId))).for("update") : [];
    if (!member || member.closedAt) return { ...base, state: "needs_enrollment" };
    const cardLocator = formatCardLocator(member.cardLocator);
    // Pending requests can be shared by two tags of one programme. Poll using the request's own tag binding.
    const statusRefFor = async (requestTagId: string) => {
      if (requestTagId === tag.id) return tag.publicRef;
      const [boundTag] = await tx.select({ publicRef: secureTags.publicRef }).from(secureTags).where(and(eq(secureTags.id, requestTagId), eq(secureTags.tenantId, tag.tenantId), eq(secureTags.programId, tag.programId)));
      if (!boundTag) throw new DomainError("NOT_FOUND", "Dieses Schild funktioniert gerade nicht. Bitte sage an der Kasse Bescheid.");
      return boundTag.publicRef;
    };
    // What a request means to the guest who tapped, reported without booking anything.
    const reportOf = async (request: typeof tapRequests.$inferSelect): Promise<TapResult> => {
      if (request.status === "awarded") return { ...base, state: "already_processed", balance: member.balance, cardLocator };
      if (request.status === "confirmed") return { ...base, state: "confirmed", balance: member.balance, cardLocator };
      if (request.status === "cooldown") return { ...base, state: "cooldown", balance: member.balance };
      if (request.status === "cancelled") return { ...base, state: "cancelled", balance: member.balance };
      if (request.status === "pending_staff" && request.expiresAt > now) return { ...base, state: "pending_staff", balance: member.balance, requestId: request.id, expiresAt: request.expiresAt, cardLocator, statusRef: await statusRefFor(request.tagId) };
      return { ...base, state: "expired", balance: member.balance };
    };
    if (counter <= tag.lastCounter) {
      const [old] = await tx.select().from(tapRequests).where(and(eq(tapRequests.tagId, tag.id), eq(tapRequests.counter, counter)));
      // The same tap seen again (reload, retry, polling) reports where that request stands. It never books anything.
      if (old?.membershipId === member.id) return reportOf(old);
      if (!old) {
        // A tap that arrived while this card already had a waiting request was attached to that request: its counter was
        // used up then, without a row of its own. Seen again (the guest's page polling, or a saved link much later), it
        // reports the card's latest request and can never open a new one.
        const [latest] = await tx.select().from(tapRequests).where(and(eq(tapRequests.tenantId, tag.tenantId), eq(tapRequests.programId, tag.programId), eq(tapRequests.membershipId, member.id), lte(tapRequests.createdAt, now))).orderBy(desc(tapRequests.createdAt)).limit(1);
        if (latest) return reportOf(latest);
      }
      throw new DomainError("REPLAYED_TAP", "Tap already used");
    }
    const [pending] = await tx.select().from(tapRequests).where(and(eq(tapRequests.tenantId, tag.tenantId), eq(tapRequests.locationId, tag.locationId), eq(tapRequests.programId, tag.programId), eq(tapRequests.membershipId, member.id), eq(tapRequests.status, "pending_staff"))).orderBy(desc(tapRequests.createdAt)).limit(1);
    if (pending && pending.expiresAt > now) {
      // Attach this tap to the waiting request and use up its counter, so the same link cannot open a new request later.
      await tx.update(secureTags).set({ lastCounter: counter }).where(eq(secureTags.id, tag.id));
      return { ...base, state: "pending_staff", balance: member.balance, requestId: pending.id, expiresAt: pending.expiresAt, cardLocator, statusRef: await statusRefFor(pending.tagId) };
    }
    const [recent] = await tx.select({ createdAt: tapRequests.createdAt }).from(tapRequests).where(and(eq(tapRequests.tenantId, tag.tenantId), eq(tapRequests.programId, tag.programId), eq(tapRequests.membershipId, member.id), inArray(tapRequests.status, ["awarded", "confirmed"]))).orderBy(desc(tapRequests.createdAt)).limit(1);
    const onCooldown = Boolean(recent && now.getTime() - recent.createdAt.getTime() < program.tapCooldownSeconds * 1000);
    // Pilot policy: never award automatically on the production deployment. Points always wait for the team's entry.
    if (onCooldown || program.tapMode === "staff_confirmed" || program.type !== "stamp" || !automaticTapAllowed()) {
      const status = onCooldown ? "cooldown" : "pending_staff";
      const [request] = await tx.insert(tapRequests).values({ tagId: tag.id, counter, tenantId: tag.tenantId, locationId: tag.locationId, programId: tag.programId, membershipId: member.id, status, expiresAt: new Date(now.getTime() + 5 * 60_000), createdAt: now }).returning();
      await tx.update(secureTags).set({ lastCounter: counter }).where(eq(secureTags.id, tag.id));
      if (status !== "pending_staff") return { ...base, state: status, balance: member.balance };
      // Wake the location's cashier phones. Queued in this transaction, so it exists exactly when the request does.
      const pushJobId = await enqueueTapPush(tx, { tenantId: tag.tenantId, tapRequestId: request.id }) ?? undefined;
      // Eligibility is decided in the same membership-locked transaction that consumes this fresh counter.
      // A previously committed, unreversed staff award establishes a qualifying existing customer.
      const [qualifying] = await tx.select({ id: ledgerEntries.id }).from(ledgerEntries).where(and(
        eq(ledgerEntries.tenantId, member.tenantId), eq(ledgerEntries.membershipId, member.id), eq(ledgerEntries.kind, "award"),
        inArray(ledgerEntries.source, ["staff_online", "staff_offline"]), lte(ledgerEntries.createdAt, now),
        sql`NOT EXISTS (SELECT 1 FROM ledger_entries undo WHERE undo.tenant_id = ${member.tenantId} AND undo.reversal_of_id = ${ledgerEntries.id})`
      )).limit(1);
      return { ...base, state: status, balance: member.balance, requestId: request.id, expiresAt: request.expiresAt, cardLocator, statusRef: tag.publicRef, pushJobId,
        customerActivityAt: qualifying ? Math.floor(now.getTime()/1000) : undefined };
    }
    // In a savepoint: when the owner already finished and credited this card's appointment (F-1), the tap is that same
    // visit. It is recorded as a cooldown, so the counter is used up and the link never books later; the guest sees
    // „Gerade erst gestempelt“, not an error.
    let booked: Awaited<ReturnType<typeof awardTapInTransaction>>;
    try { booked = await tx.transaction(inner => awardTapInTransaction(inner, { locationId: tag.locationId, membershipId: member.id, tagId: tag.id, counter })); }
    catch (error) {
      if (!(error instanceof DomainError && error.code === "STALE" && error.message === APPOINTMENT_ALREADY_CREDITED)) throw error;
      await tx.insert(tapRequests).values({ tagId: tag.id, counter, tenantId: tag.tenantId, locationId: tag.locationId, programId: tag.programId, membershipId: member.id, status: "cooldown", expiresAt: new Date(now.getTime() + 5 * 60_000), createdAt: now });
      await tx.update(secureTags).set({ lastCounter: counter }).where(eq(secureTags.id, tag.id));
      return { ...base, state: "cooldown", balance: member.balance };
    }
    if (!booked.duplicate) await completeInAwardTransaction(tx, booked.entryId);
    await tx.insert(tapRequests).values({ tagId: tag.id, counter, tenantId: tag.tenantId, locationId: tag.locationId, programId: tag.programId, membershipId: member.id, status: "awarded", ledgerEntryId: booked.entryId, expiresAt: new Date(now.getTime() + 5 * 60_000), createdAt: now });
    await tx.update(secureTags).set({ lastCounter: counter }).where(eq(secureTags.id, tag.id));
    return { ...base, state: "awarded", balance: booked.balance, cardLocator };
  });
}

/**
 * A tap on a plate that is not linked, or was revoked: verifies the chip's signature and moves its counter on, so the
 * chip state stays honest, and books nothing and opens no request. False when the tag is linked or unknown.
 */
export async function settleUnlinkedTap(input: Pick<TapInput, "tagRef" | "fields" | "keyProvider">): Promise<boolean> {
  if (!publicRefPattern.test(input.tagRef)) return false;
  return db.transaction(async tx => {
    const [tag] = await tx.select().from(secureTags).where(eq(secureTags.publicRef, input.tagRef)).for("update");
    if (!tag || !(tag.status === "unlinked" || (tag.status === "revoked" && tag.plateLabel))) return false;
    const keys = await (input.keyProvider ?? defaultTapKeyProvider()).getKeys(tag.keyRef, { uid: tag.uid } satisfies TapKeyContext);
    let decoded: { uid: string; counter: number };
    try { decoded = verifySdm(input.fields, keys); }
    catch { throw new DomainError("INVALID_TAP", "Tap could not be verified"); }
    if (decoded.uid !== tag.uid || decoded.counter < 1) throw new DomainError("INVALID_TAP", "Tap could not be verified");
    if (decoded.counter > tag.lastCounter) await tx.update(secureTags).set({ lastCounter: decoded.counter }).where(eq(secureTags.id, tag.id));
    return true;
  });
}

export async function tapProgramId(ref: string): Promise<string> {
  if (!publicRefPattern.test(ref)) throw new DomainError("NOT_FOUND", "Dieses Schild funktioniert gerade nicht. Bitte sage an der Kasse Bescheid.");
  const [tag] = await db.select({ programId: secureTags.programId }).from(secureTags).where(and(eq(secureTags.publicRef, ref), eq(secureTags.status, "active")));
  if (!tag?.programId) throw new DomainError("NOT_FOUND", "Dieses Schild funktioniert gerade nicht. Bitte sage an der Kasse Bescheid.");
  return tag.programId;
}

/** Read the exact waiting request for its card. This path never verifies a new tap, consumes a counter, or books. */
export async function secureTapStatus(input: { tagRef: string; requestId: string; cardToken?: string; now?: Date }): Promise<Pick<TapResult, "state" | "balance" | "cardLocator" | "requestId" | "expiresAt" | "statusRef" | "credited">> {
  if (!publicRefPattern.test(input.tagRef) || !/^[a-f0-9-]{36}$/.test(input.requestId) || !input.cardToken || !/^card_[A-Za-z0-9_-]{32,80}$/.test(input.cardToken)) throw new DomainError("NOT_FOUND", "Dieses Schild funktioniert gerade nicht. Bitte sage an der Kasse Bescheid.");
  const [row] = await db.select({ request: tapRequests, balance: memberships.balance, locator: memberships.cardLocator, tagStatus: secureTags.status, programStatus: programs.status, tapMode: programs.tapMode, credited: ledgerEntries.delta }).from(tapRequests)
    .innerJoin(secureTags, and(eq(secureTags.id, tapRequests.tagId), eq(secureTags.tenantId, tapRequests.tenantId), eq(secureTags.programId, tapRequests.programId), eq(secureTags.locationId, tapRequests.locationId)))
    .innerJoin(memberships, and(eq(memberships.id, tapRequests.membershipId), eq(memberships.tenantId, tapRequests.tenantId), eq(memberships.programId, tapRequests.programId)))
    .innerJoin(programs, and(eq(programs.id, tapRequests.programId), eq(programs.tenantId, tapRequests.tenantId), eq(programs.locationId, tapRequests.locationId)))
    .leftJoin(ledgerEntries, and(eq(ledgerEntries.id, tapRequests.ledgerEntryId), eq(ledgerEntries.tenantId, tapRequests.tenantId)))
    .where(and(eq(tapRequests.id, input.requestId), eq(secureTags.publicRef, input.tagRef), eq(memberships.cardToken, input.cardToken), isNull(memberships.closedAt)));
  if (!row) throw new DomainError("NOT_FOUND", "Dieses Schild funktioniert gerade nicht. Bitte sage an der Kasse Bescheid.");
  const { request, balance } = row;
  const cardLocator = formatCardLocator(row.locator);
  if (request.status === "confirmed") return { state: "confirmed", balance, cardLocator, credited: row.credited ?? undefined };
  if (request.status === "awarded") return { state: "already_processed", balance, cardLocator };
  if (request.status === "cancelled") return { state: "cancelled", balance };
  if (request.status === "cooldown") return { state: "cooldown", balance };
  if (request.status === "pending_staff" && request.expiresAt > (input.now ?? new Date()) && row.tagStatus === "active" && row.programStatus === "active" && row.tapMode === "staff_confirmed") return { state: "pending_staff", balance, cardLocator, requestId: request.id, expiresAt: request.expiresAt, statusRef: input.tagRef };
  return { state: "expired", balance };
}

const counterRule = ({ type, earningMode, pointsPerCurrencyUnit, ruleVersionId }: Awaited<ReturnType<typeof programInForce>>) => ({ programType: type, earningMode, pointsPerCurrencyUnit, ruleVersionId });

export async function pendingTapRequests(input: { userId: string; locationId: string; now?: Date }) {
  const [role] = await db.select().from(staffRoles).where(and(eq(staffRoles.userId, input.userId), eq(staffRoles.active, true)));
  if (!role || (role.role !== "owner" && role.locationId !== input.locationId)) throw new DomainError("FORBIDDEN", "Du hast an diesem Standort keinen Kassenzugang.");
  const now = input.now ?? new Date();
  // The card number only: the scan code is a credential and never leaves the server here. A points request also carries
  // what the cashier's entry needs, as a counter lookup does: earning mode, rate, currency and the rule version to confirm.
  const rows = await db.select({ id: tapRequests.id, createdAt: tapRequests.createdAt, expiresAt: tapRequests.expiresAt, balance: memberships.balance, locator: memberships.cardLocator,
    program: programs, currency: tenants.currency }).from(tapRequests)
    .innerJoin(memberships, and(eq(memberships.id, tapRequests.membershipId), eq(memberships.tenantId, tapRequests.tenantId)))
    .innerJoin(programs, and(eq(programs.id, tapRequests.programId), eq(programs.tenantId, tapRequests.tenantId)))
    .innerJoin(tenants, eq(tenants.id, tapRequests.tenantId))
    .where(and(eq(tapRequests.tenantId, role.tenantId), eq(tapRequests.locationId, input.locationId), eq(tapRequests.status, "pending_staff"), gt(tapRequests.expiresAt, now), isNull(memberships.closedAt)))
    .orderBy(desc(tapRequests.createdAt)).limit(20);
  // Remaining and elapsed time are computed here, so a cashier phone with a wrong clock still shows the right countdown.
  // The rule in force (ENG-100), read once per programme: a waiting change reaches the counter at its date.
  const rules = new Map<string, Awaited<ReturnType<typeof programInForce>>>();
  for (const { program } of rows) if (!rules.has(program.id)) rules.set(program.id, await programInForce(db, program));
  return rows.map(({ locator, program, ...row }) => ({ ...row, ...counterRule(rules.get(program.id)!), cardLocator: formatCardLocator(locator), expiresInMs: Math.max(0, row.expiresAt.getTime() - now.getTime()), ageMs: Math.max(0, now.getTime() - row.createdAt.getTime()) }));
}

/** `award` is the cashier's entry for a points programme (purchase amount and rule version, or points); a stamp tap takes none. */
export async function confirmTapRequest(input: { userId: string; locationId: string; requestId: string; award?: Pick<AwardInput, "quantity" | "purchaseAmountMinor" | "ruleVersionId">; now?: Date }) {
  return db.transaction(async tx => {
    const [request] = await tx.select().from(tapRequests).where(eq(tapRequests.id, input.requestId)).for("update");
    if (!request || request.locationId !== input.locationId) throw new DomainError("NOT_FOUND", "Diese Anfrage ist abgelaufen oder schon erledigt.");
    const [staff] = await tx.select().from(staffRoles).where(and(eq(staffRoles.tenantId, request.tenantId), eq(staffRoles.userId, input.userId), eq(staffRoles.active, true)));
    if (!staff || (staff.role !== "owner" && staff.locationId !== request.locationId)) throw new DomainError("FORBIDDEN", "Du hast an diesem Standort keinen Kassenzugang.");
    const idempotencyKey = `tap:${request.tagId}:${request.counter}`;
    if (request.status === "confirmed") {
      // An entry sent again is checked against what was booked, like any award replay: same entry, nothing more; another one, KEY_REUSED.
      if (input.award && request.membershipId) await awardInTransaction(tx, { ...input.award, userId: input.userId, locationId: request.locationId, membershipId: request.membershipId, idempotencyKey, requestId: request.id });
      return { state: "already_processed" as const, entryId: request.ledgerEntryId };
    }
    if (request.status !== "pending_staff" || request.expiresAt <= (input.now ?? new Date()) || !request.membershipId) throw new DomainError("TAP_EXPIRED", "Pending tap expired");
    // Both held until commit, and taken before the card: switching NFC off or revoking the tag waits for this
    // confirmation, or this confirmation sees it. Programme, then tag, then card, so neither a tap (tag, then card) nor
    // a checkout (card, then a shared programme lock) can form a cycle with it.
    // Bounded like a checkout's programme lock (an already confirmed request was answered above, before any lock).
    const [program] = await lockProgrammeForBooking(tx, () => tx.select().from(programs).where(and(eq(programs.id, request.programId), eq(programs.tenantId, request.tenantId))).for("share"));
    if (!program || program.tapMode !== "staff_confirmed" || program.status !== "active") throw new DomainError("TAP_EXPIRED", "Tap programme changed");
    // A stamp tap books its one fixed stamp; a points tap books the cashier's entry under the counter's rules and limits.
    if ((program.type === "points") !== Boolean(input.award)) throw new DomainError("INVALID_EARNING_MODE", program.type === "points" ? "Enter the purchase amount or points first" : "A stamp tap books one fixed stamp");
    const [tag] = await tx.select().from(secureTags).where(eq(secureTags.id, request.tagId)).for("share");
    // A plate unlinked or moved to another shop since the tap no longer confirms the old shop's request.
    if (!tag || tag.status !== "active" || tag.tenantId !== request.tenantId || tag.programId !== request.programId) throw new DomainError("TAP_EXPIRED", "Tag is no longer active");
    await tx.select({ id: memberships.id }).from(memberships).where(eq(memberships.id, request.membershipId)).for("update");
    const [recent] = await tx.select({ createdAt: tapRequests.createdAt }).from(tapRequests).where(and(eq(tapRequests.tenantId, request.tenantId), eq(tapRequests.programId, request.programId), eq(tapRequests.membershipId, request.membershipId), inArray(tapRequests.status, ["awarded", "confirmed"]))).orderBy(desc(tapRequests.createdAt)).limit(1);
    if (recent && (input.now ?? new Date()).getTime() - recent.createdAt.getTime() < (program.tapCooldownSeconds ?? 0) * 1000) throw new DomainError("TAP_COOLDOWN", "This card is still within its tap cooldown");
    // Waiting for the membership lock can cross the expiry boundary. Decide again immediately before booking.
    if (request.expiresAt <= (input.now ?? new Date())) throw new DomainError("TAP_EXPIRED", "Pending tap expired");
    const booked = await awardInTransaction(tx, { ...(input.award ?? { quantity: 1 }), userId: input.userId, locationId: request.locationId, membershipId: request.membershipId, idempotencyKey, requestId: request.id });
    await tx.update(tapRequests).set({ status: "confirmed", ledgerEntryId: booked.entryId }).where(eq(tapRequests.id, request.id));
    return { state: "confirmed" as const, balance: booked.balance, entryId: booked.entryId };
  });
}

/** A cashier declines a pending request (wrong card, customer left). It books nothing and cannot undo a confirmed award. */
export async function cancelTapRequest(input: { userId: string; locationId: string; requestId: string }) {
  return db.transaction(async tx => {
    const [request] = await tx.select().from(tapRequests).where(eq(tapRequests.id, input.requestId)).for("update");
    if (!request || request.locationId !== input.locationId) throw new DomainError("NOT_FOUND", "Diese Anfrage ist abgelaufen oder schon erledigt.");
    // Held until commit, like checkout's role lock: a revocation waits for this cancellation, or this one sees it.
    const [staff] = await tx.select().from(staffRoles).where(and(eq(staffRoles.tenantId, request.tenantId), eq(staffRoles.userId, input.userId), eq(staffRoles.active, true))).for("share");
    if (!staff || (staff.role !== "owner" && staff.locationId !== request.locationId)) throw new DomainError("FORBIDDEN", "Du hast an diesem Standort keinen Kassenzugang.");
    if (request.status === "cancelled") return { state: "cancelled" as const };
    if (request.status === "confirmed" || request.status === "awarded") throw new DomainError("TAP_ALREADY_CONFIRMED", "This tap was already confirmed");
    if (request.status !== "pending_staff") throw new DomainError("TAP_EXPIRED", "Pending tap expired");
    await tx.update(tapRequests).set({ status: "cancelled" }).where(eq(tapRequests.id, request.id));
    return { state: "cancelled" as const };
  });
}

/** Owner view of one programme's tags. Non-secret fields only: no key reference, no UID, no key material. */
export async function programTagStatus(input: { actorUserId: string; programId: string }) {
  const [program] = await db.select().from(programs).where(eq(programs.id, input.programId));
  if (!program) throw new DomainError("NOT_FOUND", "Dieses Programm haben wir nicht gefunden.");
  await db.transaction(async tx => owner(tx, input.actorUserId, program.tenantId));
  const tags = await db.select({ id: secureTags.id, status: secureTags.status, activatedAt: secureTags.activatedAt, revokedAt: secureTags.revokedAt, lastCounter: secureTags.lastCounter })
    .from(secureTags).where(and(eq(secureTags.tenantId, program.tenantId), eq(secureTags.programId, program.id))).orderBy(desc(secureTags.createdAt)).limit(20);
  return { mode: program.tapMode, cooldownSeconds: program.tapCooldownSeconds, tags: tags.map(tag => ({ id: tag.id, status: tag.status, activatedAt: tag.activatedAt, revokedAt: tag.revokedAt, everTapped: tag.lastCounter > 0 })) };
}
