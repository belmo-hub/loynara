import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { memberships, tenants } from "@/db/schema";
import { validCardToken } from "./card-lifecycle";
import { demoEnvironment } from "./demo-environment";
import { DomainError } from "./loyalty";
import { enqueueWalletRefresh } from "./wallet/enqueue";

// Optional first name (founder, 10 Dec 2026; Legal, 10 Dec): the guest gives it on the card after the first stamp and
// changes or deletes it there; the guest and this shop's staff see it. Consent (Art. 6 (1) (a)): saving with the line below
// in view; deleting withdraws it. The private card link is the credential, as for the birthday.

export const FIRST_NAME_MAX = 40;
/** The first AVV Fassung that lists the first name (Legal): an online acceptance of it or a later one turns names on. */
export const GUEST_NAME_AVV_VERSION = "2026-12-11";
/** The line under the field; a new wording gets a new version (stored with each save, Legal's condition 1). */
export const NAME_TEXT_VERSION = "2026-12-10";
export const nameFieldText = (shop: string) => `Freiwillig. Dein Vorname steht dann auf deiner Karte und in deiner Wallet, und das Team von ${shop} sieht ihn. Du kannst ihn jederzeit ändern oder löschen.`;
/** The ask yields to „Freunde einladen“, due from the second booking or after a redeemed reward (Design, 10 Dec). */
const ASK_BEFORE_BOOKINGS = 2;

// Letters (any script) with the marks, spaces, hyphens, apostrophes and dots real names carry; no digits, emoji or markup.
const namePattern = /^[\p{L}\p{M}](?:[\p{L}\p{M} .'’-]*[\p{L}\p{M}.])?$/u;

/** The stored form of what the guest typed, or null when it cannot be a first name. */
export function cleanFirstName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  return [...name].length <= FIRST_NAME_MAX && namePattern.test(name) ? name : null;
}

type Reader = Pick<typeof db, "select">;

/**
 * Legal's gate (Art. 28 (3)): a shop's guests are asked only once the shop agreed to an AVV that lists the first name,
 * online (an acceptance of GUEST_NAME_AVV_VERSION or later) or on paper (the operator's switch). Never in the demo.
 */
export async function guestNamesOn(tenantId: string, reader: Reader = db) {
  if (demoEnvironment()) return false;
  const [row] = await reader.select({ on: sql<boolean>`${tenants.guestNamesEnabled} OR EXISTS (SELECT 1 FROM owner_acceptances a
    WHERE a.tenant_id = ${tenantId}::uuid AND a.avv_version >= ${GUEST_NAME_AVV_VERSION})` }).from(tenants).where(eq(tenants.id, tenantId));
  return Boolean(row?.on);
}

/**
 * What the card shows: absent while the shop's names are off. `ask` once the card has a booking and the guest has not
 * answered, until the referral row is due (Design: one ask at a time under the card).
 */
export async function cardName(reader: Reader, member: typeof memberships.$inferSelect, shop: string, activity: Array<{ kind: string; source: string }>) {
  if (!(await guestNamesOn(member.tenantId, reader))) return undefined;
  const bookings = activity.filter(entry => entry.kind === "award" && ["staff_online", "staff_offline", "nfc_tap"].includes(entry.source)).length;
  const ask = !member.firstName && !member.nameAskedAt && bookings > 0 && bookings < ASK_BEFORE_BOOKINGS && !activity.some(entry => entry.kind === "redeem");
  return { firstName: member.firstName, ask, text: nameFieldText(shop) };
}

async function update(cardToken: string, set: Partial<typeof memberships.$inferInsert>, opts: { gated: boolean }) {
  if (!validCardToken(cardToken)) throw new DomainError("NOT_FOUND", "Diese Karte haben wir nicht gefunden.");
  return db.transaction(async tx => {
    const [member] = await tx.select({ id: memberships.id, tenantId: memberships.tenantId }).from(memberships)
      .where(and(eq(memberships.cardToken, cardToken), isNull(memberships.closedAt))).for("update");
    if (!member) throw new DomainError("NOT_FOUND", "Diese Karte haben wir nicht gefunden.");
    if (opts.gated && !(await guestNamesOn(member.tenantId, tx))) throw new DomainError("NOT_FOUND", "Diese Funktion ist noch nicht verfügbar.");
    const [row] = await tx.update(memberships).set({ ...set, nameAskedAt: new Date() })
      .where(and(eq(memberships.tenantId, member.tenantId), eq(memberships.id, member.id))).returning({ firstName: memberships.firstName });
    // Legal's condition 2: the Wallet copies follow every change, silently.
    if ("firstName" in set) await enqueueWalletRefresh(tx, member.tenantId, member.id);
    return { firstName: row.firstName };
  });
}

export async function setFirstName(cardToken: string, raw: unknown) {
  const firstName = cleanFirstName(raw);
  if (!firstName) throw new DomainError("INVALID_NAME", `Bitte nur deinen Vornamen, höchstens ${FIRST_NAME_MAX} Buchstaben.`);
  return update(cardToken, { firstName, nameTextVersion: NAME_TEXT_VERSION }, { gated: true });
}

/** Deletes the name and withdraws the consent: gone, not hidden. Allowed whatever the shop's switch says. */
export const deleteFirstName = (cardToken: string) => update(cardToken, { firstName: null, nameTextVersion: null }, { gated: false });

/** „Später“: the question is answered without a name and not asked again. */
export const skipFirstName = (cardToken: string) => update(cardToken, {}, { gated: true });

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The operator's paper switch (Legal, 10 Dec). Off, and not covered by an online acceptance either, the shop's instruction
 * for names has ended: its stored first names are deleted in the same step and its Wallet passes refreshed.
 */
export async function setShopGuestNames(tx: Tx, tenantId: string, enabled: boolean) {
  const [shop] = await tx.update(tenants).set({ guestNamesEnabled: enabled }).where(eq(tenants.id, tenantId)).returning({ id: tenants.id });
  if (!shop) throw new DomainError("NOT_FOUND", "Geschäft nicht gefunden");
  if (await guestNamesOn(tenantId, tx)) return { enabled, erased: 0 };
  const erased = await tx.update(memberships).set({ firstName: null, nameTextVersion: null })
    .where(and(eq(memberships.tenantId, tenantId), sql`${memberships.firstName} IS NOT NULL`)).returning({ id: memberships.id });
  for (const card of erased) await enqueueWalletRefresh(tx, tenantId, card.id);
  return { enabled, erased: erased.length };
}
