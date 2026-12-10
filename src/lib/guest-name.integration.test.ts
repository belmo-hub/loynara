import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pool } from "@/db";
import { closeCard } from "./card-lifecycle";
import { getCustomerExport, getMerchantExport } from "./export";
import { cleanFirstName, deleteFirstName, GUEST_NAME_AVV_VERSION, NAME_TEXT_VERSION, nameFieldText, setFirstName, skipFirstName } from "./guest-name";
import { award, redeem } from "./loyalty";
import { getMerchantMember, listMerchantMembers } from "./merchant-members";
import { operatorOverview, setGuestNamesEnabled } from "./operator";
import { createMerchant, enroll, getCard, lookupCard } from "./product";
import { walletPassDataByMembershipId } from "./wallet/data";

if (!process.env.DATABASE_URL?.endsWith("/looplocal_test")) throw new Error("Integration tests require looplocal_test");

beforeEach(async () => { await pool.query('TRUNCATE TABLE tenants, "user", demo_requests CASCADE'); });
afterEach(() => { vi.unstubAllEnvs(); });
afterAll(async () => { await pool.end(); });

/** A shop whose names are on (the operator's paper switch) unless `names` is false. */
async function shop(businessName: string, { names = true, rewardCost = 10 } = {}) {
  const owner = randomUUID();
  await pool.query('INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, false)', [owner, "Synthetic owner", `${owner}@example.test`]);
  const m = await createMerchant({ userId: owner, businessName, city: "Kassel", country: "DE", timezone: "Europe/Berlin", locale: "de", currency: "EUR", programName: "Karte", programType: "stamp", rulesText: "Ein Stempel pro Besuch.", rewardTitle: "Kaffee gratis", rewardCost });
  if (names) await pool.query("UPDATE tenants SET guest_names_enabled = true WHERE id = $1", [m.tenantId]);
  return { owner, slug: m.programSlug, locationId: m.locationId, tenantId: m.tenantId };
}
type Shop = Awaited<ReturnType<typeof shop>>;
const give = (s: Shop, membershipId: string) => award({ userId: s.owner, locationId: s.locationId, membershipId, quantity: 1, idempotencyKey: randomUUID(), requestId: randomUUID() });

describe("cleanFirstName", () => {
  it("keeps real first names in any script, tidied", () => {
    expect(cleanFirstName("  Sara ")).toBe("Sara");
    expect(cleanFirstName("Anna-Lena")).toBe("Anna-Lena");
    expect(cleanFirstName("Zoë")).toBe("Zoë");
    expect(cleanFirstName("Zoë")).toBe("Zoë"); // NFC: one stored form
    expect(cleanFirstName("D’Angelo")).toBe("D’Angelo");
    expect(cleanFirstName("Mary  Jo")).toBe("Mary Jo");
    expect(cleanFirstName("Sara\nMüller")).toBe("Sara Müller");
    expect(cleanFirstName("Ayşe")).toBe("Ayşe");
    expect(cleanFirstName("محمد")).toBe("محمد");
    expect(cleanFirstName("A".repeat(40))).toBe("A".repeat(40));
  });

  it("refuses markup, emoji, digits, empty and too long input", () => {
    for (const bad of ["<b>Sara</b>", "<script>alert(1)</script>", "Sara 😀", "😀", "Sara1", "", "   ", "-", "A".repeat(41), "Sara\u0000", 42, null]) {
      expect(cleanFirstName(bad), String(bad)).toBeNull();
    }
  });
});

describe("the first name on the card", () => {
  it("is asked only after the first stamp, once, and can be changed and deleted", async () => {
    const s = await shop("Café Kurz");
    const c = await enroll({ slug: s.slug, acceptedTerms: true });
    expect((await getCard(c.cardToken)).name).toEqual({ firstName: null, ask: false, text: nameFieldText("Café Kurz") });
    await give(s, c.id);
    expect((await getCard(c.cardToken)).name).toMatchObject({ firstName: null, ask: true });

    await expect(setFirstName(c.cardToken, "<b>Sara</b>")).rejects.toMatchObject({ code: "INVALID_NAME" });
    expect(await setFirstName(c.cardToken, " Sara ")).toEqual({ firstName: "Sara" });
    expect((await getCard(c.cardToken)).name).toMatchObject({ firstName: "Sara", ask: false });
    // The consent record (Legal): time and the version of the line under the field.
    const { rows: [saved] } = await pool.query("SELECT name_asked_at, name_text_version FROM memberships WHERE id = $1", [c.id]);
    expect(saved).toMatchObject({ name_text_version: NAME_TEXT_VERSION, name_asked_at: expect.any(Date) });
    expect(await setFirstName(c.cardToken, "Sarah")).toEqual({ firstName: "Sarah" });
    expect(await deleteFirstName(c.cardToken)).toEqual({ firstName: null });
    // Deleted means gone, the consent withdrawn, and the question stays answered.
    expect((await getCard(c.cardToken)).name).toMatchObject({ firstName: null, ask: false });
    expect((await pool.query("SELECT first_name, name_text_version FROM memberships WHERE id = $1", [c.id])).rows[0]).toEqual({ first_name: null, name_text_version: null });
  });

  it("„Später“ answers the question without a name", async () => {
    const s = await shop("Café Kurz");
    const c = await enroll({ slug: s.slug, acceptedTerms: true });
    await give(s, c.id);
    expect(await skipFirstName(c.cardToken)).toEqual({ firstName: null });
    expect((await getCard(c.cardToken)).name).toMatchObject({ firstName: null, ask: false });
  });

  it("yields to the referral row: not asked from the second booking or after a redeemed reward (Design)", async () => {
    const s = await shop("Café Kurz", { rewardCost: 1 });
    const twice = await enroll({ slug: s.slug, acceptedTerms: true });
    await give(s, twice.id); await give(s, twice.id);
    expect((await getCard(twice.cardToken)).name).toMatchObject({ ask: false });
    const redeemed = await enroll({ slug: s.slug, acceptedTerms: true });
    await give(s, redeemed.id);
    const open = await lookupCard({ userId: s.owner, locationId: s.locationId, scanCode: redeemed.cardLocator });
    await redeem({ userId: s.owner, locationId: s.locationId, membershipId: redeemed.id, rewardVersionId: open.rewards[0].id, idempotencyKey: randomUUID(), requestId: randomUUID() });
    expect((await getCard(redeemed.cardToken)).name).toMatchObject({ ask: false });
    // The row in „Deine Karte“ stays the way to add one.
    expect(await setFirstName(redeemed.cardToken, "Sara")).toEqual({ firstName: "Sara" });
  });

  it("a saved, changed or deleted name refreshes the card's Wallet passes", async () => {
    const s = await shop("Café Kurz");
    const c = await enroll({ slug: s.slug, acceptedTerms: true });
    await pool.query("INSERT INTO wallet_passes (tenant_id, membership_id, provider, provider_object_id, status) VALUES ($1, $2, 'google', $3, 'created')", [s.tenantId, c.id, `synthetic.loynara_${randomUUID()}`]);
    const queued = async () => (await pool.query("SELECT count(*)::int AS n FROM outbox_jobs WHERE kind = 'wallet.refresh' AND payload ->> 'membershipId' = $1", [c.id])).rows[0].n;
    expect(await queued()).toBe(0);
    await setFirstName(c.cardToken, "Sara");
    expect(await queued()).toBe(1);
    await pool.query("UPDATE outbox_jobs SET status = 'complete' WHERE kind = 'wallet.refresh'");
    await deleteFirstName(c.cardToken);
    expect(await queued()).toBe(2);
  });
});

describe("the shop's gate (Legal, Art. 28 (3))", () => {
  it("off: no field on the card and no name stored; deleting still works", async () => {
    const s = await shop("Café Kurz", { names: false });
    const c = await enroll({ slug: s.slug, acceptedTerms: true });
    await give(s, c.id);
    expect((await getCard(c.cardToken)).name).toBeUndefined();
    await expect(setFirstName(c.cardToken, "Sara")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(skipFirstName(c.cardToken)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await deleteFirstName(c.cardToken)).toEqual({ firstName: null });
  });

  it("on with an online acceptance of the Fassung that lists the first name, not an older one", async () => {
    const s = await shop("Café Kurz", { names: false });
    const c = await enroll({ slug: s.slug, acceptedTerms: true });
    const accept = (avv: string) => pool.query("INSERT INTO owner_acceptances (user_id, tenant_id, path, terms_version, avv_version, privacy_version, text_version) VALUES ($1, $2, 'booking', $3, $3, '2026-11-24', $3)", [s.owner, s.tenantId, avv]);
    await accept("2026-12-05");
    expect((await getCard(c.cardToken)).name).toBeUndefined();
    await accept(GUEST_NAME_AVV_VERSION);
    expect((await getCard(c.cardToken)).name).toMatchObject({ firstName: null });
  });

  it("never in the demo environment, even with the switch on", async () => {
    const s = await shop("Café Kurz");
    const c = await enroll({ slug: s.slug, acceptedTerms: true });
    vi.stubEnv("DEMO_ENVIRONMENT", "true");
    expect((await getCard(c.cardToken)).name).toBeUndefined();
    await expect(setFirstName(c.cardToken, "Sara")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("the database refuses an untrimmed or overlong name written past the code", async () => {
    const s = await shop("Café Kurz");
    const c = await enroll({ slug: s.slug, acceptedTerms: true });
    await expect(pool.query("UPDATE memberships SET first_name = ' Sara' WHERE id = $1", [c.id])).rejects.toThrow(/membership_first_name_valid/);
    await expect(pool.query("UPDATE memberships SET first_name = '' WHERE id = $1", [c.id])).rejects.toThrow(/membership_first_name_valid/);
    await expect(pool.query("UPDATE memberships SET first_name = $2 WHERE id = $1", [c.id, "A".repeat(41)])).rejects.toThrow();
  });

  it("an unknown or closed card cannot be named", async () => {
    await expect(setFirstName("card_" + "x".repeat(40), "Sara")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(setFirstName("not-a-token", "Sara")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("who sees the first name", () => {
  it("the shop's till and customer list show it; another shop sees nothing", async () => {
    const a = await shop("Café A");
    const b = await shop("Café B");
    const c = await enroll({ slug: a.slug, acceptedTerms: true });
    await give(a, c.id);
    await setFirstName(c.cardToken, "Sara");

    const till = await lookupCard({ userId: a.owner, locationId: a.locationId, scanCode: c.cardLocator });
    expect(till).toMatchObject({ stage: "open", firstName: "Sara", cardLocator: c.cardLocator });
    expect((await listMerchantMembers(a.owner, {})).members).toEqual([expect.objectContaining({ id: c.id, firstName: "Sara", cardLocator: c.cardLocator })]);
    expect((await getMerchantMember(a.owner, c.id)).member).toMatchObject({ firstName: "Sara" });

    await expect(lookupCard({ userId: b.owner, locationId: b.locationId, scanCode: c.cardLocator })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getMerchantMember(b.owner, c.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await listMerchantMembers(b.owner, {})).members).toEqual([]);
    expect(JSON.stringify(await getMerchantExport(b.owner))).not.toContain("Sara");
  });
});

describe("export and deletion", () => {
  it("the guest's and the shop's exports carry the name; closing the card erases it", async () => {
    const s = await shop("Café Kurz");
    const c = await enroll({ slug: s.slug, acceptedTerms: true });
    await give(s, c.id);
    await setFirstName(c.cardToken, "Sara");
    expect((await getCustomerExport(c.cardToken)).membership).toMatchObject({ firstName: "Sara" });
    expect((await getMerchantExport(s.owner)).memberships).toEqual([expect.objectContaining({ id: c.id, firstName: "Sara" })]);

    await closeCard(c.cardToken);
    expect((await pool.query("SELECT first_name FROM memberships WHERE id = $1", [c.id])).rows[0].first_name).toBeNull();
    expect((await getMerchantExport(s.owner)).memberships).toEqual([expect.objectContaining({ id: c.id, firstName: null })]);
  });
});

describe("the operator's paper switch (Legal, 10 Dec)", () => {
  async function operator() {
    const id = randomUUID();
    await pool.query('INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, false)', [id, "Synthetic operator", `${id}@example.test`]);
    return { id, env: { PLATE_OPERATOR_USER_IDS: id } };
  }

  it("turns names on; off erases the shop's names and refreshes its passes, and leaves another shop alone", async () => {
    const op = await operator();
    const s = await shop("Café A", { names: false });
    const other = await shop("Café B");
    const c = await enroll({ slug: s.slug, acceptedTerms: true });
    const keep = await enroll({ slug: other.slug, acceptedTerms: true });
    await expect(setGuestNamesEnabled({ actorUserId: s.owner, env: op.env, tenantId: s.tenantId, enabled: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await setGuestNamesEnabled({ actorUserId: op.id, env: op.env, tenantId: s.tenantId, enabled: true })).toMatchObject({ enabled: true, erased: 0 });
    await setFirstName(c.cardToken, "Sara");
    await setFirstName(keep.cardToken, "Ali");
    await pool.query("INSERT INTO wallet_passes (tenant_id, membership_id, provider, provider_object_id, status) VALUES ($1, $2, 'google', $3, 'created')", [s.tenantId, c.id, `synthetic.loynara_${randomUUID()}`]);
    // The overview carries the switch, never a name (condition 3).
    expect(JSON.stringify(await operatorOverview(op.id, op.env))).not.toContain("Sara");

    expect(await setGuestNamesEnabled({ actorUserId: op.id, env: op.env, tenantId: s.tenantId, enabled: false })).toMatchObject({ enabled: false, erased: 1 });
    expect((await pool.query("SELECT first_name, name_text_version FROM memberships WHERE id = $1", [c.id])).rows[0]).toEqual({ first_name: null, name_text_version: null });
    expect((await pool.query("SELECT count(*)::int AS n FROM outbox_jobs WHERE kind = 'wallet.refresh' AND status = 'pending' AND payload ->> 'membershipId' = $1", [c.id])).rows[0].n).toBe(1);
    expect((await getCard(c.cardToken)).name).toBeUndefined();
    expect((await pool.query("SELECT first_name FROM memberships WHERE id = $1", [keep.id])).rows[0].first_name).toBe("Ali");
  });

  it("off keeps the names of a shop that accepted the Fassung online", async () => {
    const op = await operator();
    const s = await shop("Café A");
    await pool.query("INSERT INTO owner_acceptances (user_id, tenant_id, path, terms_version, avv_version, privacy_version, text_version) VALUES ($1, $2, 'booking', $3, $3, '2026-11-24', $3)", [s.owner, s.tenantId, GUEST_NAME_AVV_VERSION]);
    const c = await enroll({ slug: s.slug, acceptedTerms: true });
    await setFirstName(c.cardToken, "Sara");
    expect(await setGuestNamesEnabled({ actorUserId: op.id, env: op.env, tenantId: s.tenantId, enabled: false })).toMatchObject({ erased: 0 });
    expect((await getCard(c.cardToken)).name).toMatchObject({ firstName: "Sara" });
  });
});

describe("the pass data (10 Dec)", () => {
  it("carries the stored name and no key without one", async () => {
    const s = await shop("Café Pass");
    const c = await enroll({ slug: s.slug, acceptedTerms: true });
    await give(s, c.id);
    expect(await walletPassDataByMembershipId(c.id)).not.toHaveProperty("firstName");
    await setFirstName(c.cardToken, "Sara");
    expect(await walletPassDataByMembershipId(c.id)).toMatchObject({ firstName: "Sara", cardLocator: expect.stringMatching(/^K-/) });
    await deleteFirstName(c.cardToken);
    expect(await walletPassDataByMembershipId(c.id)).not.toHaveProperty("firstName");
  });
});
