import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, pool } from "@/db";
import { campaignAttempts, campaignRecipients, campaigns, ledgerEntries, locations, memberships, programs, outboxJobs, programRuleVersions, referrals, rewardVersions, rewards, staffRoles } from "@/db/schema";
import { award, redeem, reverseEntry } from "./loyalty";
import { createMerchant, enroll } from "./product";
import { getMerchantAnalytics } from "./merchant-analytics";
import { configureReferrals, getCardReferralShare } from "./referrals";
import { createAdditionalLocation } from "./locations";

if (!process.env.DATABASE_URL?.endsWith("/looplocal_test")) throw new Error("Analytics tests require looplocal_test");

beforeEach(async () => { await pool.query('TRUNCATE TABLE tenants, "user", demo_requests CASCADE'); });
afterAll(async () => { await pool.end(); });

async function user() {
  const id = randomUUID();
  await pool.query('INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, false)', [id, "Synthetic analytics tester", `${id}@example.test`]);
  return id;
}

async function merchant(ownerId: string, name: string) {
  return createMerchant({ userId: ownerId, businessName: name, city: "Kassel", country: "DE", timezone: "Europe/Berlin", locale: "de", currency: "EUR", programName: `${name} Karte`, programType: "stamp", rulesText: "Ein Stempel pro bestätigtem Kassenvorgang.", rewardTitle: "Kaffee", rewardCost: 5 });
}

describe("owner-only merchant analytics", () => {
  it("deduplicates checkouts, excludes seed/reversed awards, and reports redemptions and delivery attempts", async () => {
    const ownerId = await user();
    const shop = await merchant(ownerId, "Synthetic Analytics A");
    const first = await enroll({ slug: shop.programSlug, acceptedTerms: true });
    const second = await enroll({ slug: shop.programSlug, acceptedTerms: true });
    const key = randomUUID();
    const requestId = randomUUID();
    await award({ userId: ownerId, locationId: shop.locationId, membershipId: first.id, quantity: 5, idempotencyKey: key, requestId });
    await award({ userId: ownerId, locationId: shop.locationId, membershipId: first.id, quantity: 5, idempotencyKey: key, requestId });
    await award({ userId: ownerId, locationId: shop.locationId, membershipId: first.id, quantity: 2, idempotencyKey: randomUUID(), requestId: randomUUID() });
    const corrected = await award({ userId: ownerId, locationId: shop.locationId, membershipId: first.id, quantity: 1, idempotencyKey: randomUUID(), requestId: randomUUID() });
    await reverseEntry({ userId: ownerId, locationId: shop.locationId, entryId: corrected.entryId, reason: "Synthetic correction", idempotencyKey: randomUUID(), requestId: randomUUID() });
    await award({ userId: ownerId, locationId: shop.locationId, membershipId: second.id, quantity: 1, idempotencyKey: randomUUID(), requestId: randomUUID() });
    await award({ userId: ownerId, locationId: shop.locationId, membershipId: second.id, quantity: 4, source: "synthetic_seed", idempotencyKey: randomUUID(), requestId: randomUUID() });
    const [reward] = await db.select({ id: rewardVersions.id }).from(rewardVersions).innerJoin(rewards, eq(rewards.id, rewardVersions.rewardId)).where(eq(rewards.programId, shop.programId));
    await redeem({ userId: ownerId, locationId: shop.locationId, membershipId: first.id, rewardVersionId: reward.id, idempotencyKey: randomUUID(), requestId: randomUUID() });

    const [campaign] = await db.insert(campaigns).values({ tenantId: shop.tenantId, programId: shop.programId, createdByUserId: ownerId, title: "Synthetic note", subject: "Local test", body: "Synthetic test body", audienceDefinition: { kind: "new", withinDays: 30 } }).returning();
    const [recipientA, recipientB] = await db.insert(campaignRecipients).values([
      { tenantId: shop.tenantId, campaignId: campaign.id, membershipId: first.id, status: "complete" },
      { tenantId: shop.tenantId, campaignId: campaign.id, membershipId: second.id, status: "failed" },
    ]).returning();
    const [jobA, jobB] = await db.insert(outboxJobs).values([
      { tenantId: shop.tenantId, kind: "email.campaign", payload: {} },
      { tenantId: shop.tenantId, kind: "email.campaign", payload: {} },
    ]).returning();
    await db.insert(campaignAttempts).values([
      { tenantId: shop.tenantId, recipientId: recipientA.id, outboxJobId: jobA.id, attempt: 1, status: "complete" },
      { tenantId: shop.tenantId, recipientId: recipientB.id, outboxJobId: jobB.id, attempt: 1, status: "failed" },
    ]);
    const report = await getMerchantAnalytics(ownerId, { windowDays: 30, asOf: new Date(Date.now() + 1000) });
    expect(report).toMatchObject({
      currentActiveCards: 2, newCards: 2, qualifyingCheckouts: 3, participatingCards: 2, repeatCards: 1,
      issued: { stampUnits: 8, pointUnits: 0, awardActions: 3 },
      rewards: { redemptions: 1 },
      campaignAttempts: { total: 2, complete: 1, failed: 1, suppressed: 0 },
    });
    expect(report.rewards.topTitles).toContainEqual({ title: "Kaffee", count: 1 });
    expect(report.series.reduce((sum, bucket) => sum + bucket.newCards, 0)).toBe(2);
    expect(report.series.reduce((sum, bucket) => sum + bucket.checkouts, 0)).toBe(3);
    expect(JSON.stringify(report)).not.toContain(first.cardToken);
    expect(JSON.stringify(report)).not.toContain(first.scanCode);
  });

  it("opens Ergebnisse 14 Berlin days after the first booking with 20 confirmed bookings, counted over all time (sales review 13)", async () => {
    const ownerId = await user();
    const shop = await merchant(ownerId, "Synthetic Gate");
    const other = await merchant(await user(), "Synthetic Gate Other");
    const card = await enroll({ slug: shop.programSlug, acceptedTerms: true });
    const foreign = await enroll({ slug: other.programSlug, acceptedTerms: true });
    const gate = async (asOf: Date) => (await getMerchantAnalytics(ownerId, { windowDays: 30, asOf })).gate;
    // Without a booking the days have not started.
    expect(await gate(new Date(Date.now() + 1000))).toMatchObject({ open: false, bookings: 0, needed: 20, days: 14, opensOn: null });
    const book = (membershipId: string, userId = ownerId, locationId = shop.locationId) => award({ userId, locationId, membershipId, quantity: 1, idempotencyKey: randomUUID(), requestId: randomUUID() });
    for (let i = 0; i < 19; i++) await book(card.id);
    const undone = await book(card.id);
    await reverseEntry({ userId: ownerId, locationId: shop.locationId, entryId: undone.entryId, reason: "Synthetic correction", idempotencyKey: randomUUID(), requestId: randomUUID() });
    const [{ ownerB }] = (await pool.query(`SELECT user_id AS "ownerB" FROM staff_roles WHERE tenant_id = $1 AND role = 'owner'`, [other.tenantId])).rows;
    for (let i = 0; i < 5; i++) await book(foreign.id, ownerB, other.locationId);
    // A referral bonus is a ledger award but not a booking (Reviewer N-1): it must not make the 20th.
    await db.insert(ledgerEntries).values({ tenantId: shop.tenantId, locationId: shop.locationId, membershipId: card.id, delta: 1, kind: "award", source: "referral_bonus", actorUserId: ownerId, requestId: randomUUID(), idempotencyKey: randomUUID() });
    const later = new Date(Date.now() + 15 * 86_400_000);
    // 19 counted (the corrected one and the referral bonus are not), the other shop's bookings are not ours: still closed after 15 days.
    expect(await gate(later)).toMatchObject({ open: false, bookings: 19 });
    await book(card.id);
    const now = await gate(new Date(Date.now() + 1000));
    expect(now).toMatchObject({ open: false, bookings: 20 });
    expect(now.opensOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(await gate(later)).toMatchObject({ open: true, bookings: 20 });
    // Bookings older than the 90-day window still count.
    expect((await getMerchantAnalytics(ownerId, { windowDays: 90, asOf: new Date(Date.now() + 120 * 86_400_000) })).gate).toMatchObject({ open: true, bookings: 20 });
  });

  it("keeps Ergebnisse open once it has opened, even when a correction takes a booking back (Design, 3 Dec)", async () => {
    const ownerId = await user();
    const shop = await merchant(ownerId, "Synthetic Gate Once");
    const card = await enroll({ slug: shop.programSlug, acceptedTerms: true });
    // Twenty bookings 20 days ago: the ledger only grows, so the past is written as new rows with their own time.
    const past = new Date(Date.now() - 20 * 86_400_000);
    const rows = await db.insert(ledgerEntries).values(Array.from({ length: 20 }, () => ({ tenantId: shop.tenantId, locationId: shop.locationId, membershipId: card.id, delta: 1, kind: "award", actorUserId: ownerId, requestId: randomUUID(), idempotencyKey: randomUUID(), createdAt: past }))).returning({ id: ledgerEntries.id });
    expect((await getMerchantAnalytics(ownerId, { windowDays: 30, asOf: new Date(Date.now() + 1000) })).gate).toMatchObject({ open: true, bookings: 20 });
    // The correction row as reverseEntry writes it (these rows bypassed the card balance, so reverseEntry itself refuses).
    await db.insert(ledgerEntries).values({ tenantId: shop.tenantId, locationId: shop.locationId, membershipId: card.id, delta: -1, kind: "reversal", source: "staff_correction", actorUserId: ownerId, requestId: randomUUID(), idempotencyKey: randomUUID(), reason: "Synthetic correction", reversalOfId: rows[0].id });
    expect((await getMerchantAnalytics(ownerId, { windowDays: 30, asOf: new Date(Date.now() + 1000) })).gate).toMatchObject({ open: true, bookings: 19 });
  });

  it("applies the selected rolling window and tenant scope and denies non-owners or revoked owners", async () => {
    const ownerA = await user();
    const ownerB = await user();
    const manager = await user();
    const cashier = await user();
    const a = await merchant(ownerA, "Synthetic Analytics B");
    await merchant(ownerB, "Synthetic Analytics C");
    const old = await enroll({ slug: a.programSlug, acceptedTerms: true });
    const asOf = new Date(Date.now() + 1000);
    const oldAt = new Date(asOf.getTime() - 45 * 86_400_000);
    await db.update(memberships).set({ createdAt: oldAt, balance: 2 }).where(eq(memberships.id, old.id));
    const repeatedRequestId = randomUUID();
    await db.insert(ledgerEntries).values([
      { tenantId: a.tenantId, locationId: a.locationId, membershipId: old.id, actorUserId: ownerA, requestId: repeatedRequestId, idempotencyKey: randomUUID(), kind: "award", source: "staff_online", delta: 1, createdAt: oldAt },
      { tenantId: a.tenantId, locationId: a.locationId, membershipId: old.id, actorUserId: ownerA, requestId: repeatedRequestId, idempotencyKey: randomUUID(), kind: "award", source: "staff_online", delta: 1, createdAt: new Date(oldAt.getTime() + 9 * 86_400_000) },
    ]);
    await db.insert(staffRoles).values([
      { tenantId: a.tenantId, userId: manager, role: "manager", locationId: a.locationId },
      { tenantId: a.tenantId, userId: cashier, role: "cashier", locationId: a.locationId },
    ]);

    expect(await getMerchantAnalytics(ownerA, { windowDays: 30, asOf })).toMatchObject({ currentActiveCards: 1, newCards: 0, qualifyingCheckouts: 0 });
    const wide = await getMerchantAnalytics(ownerA, { windowDays: 90, asOf });
    expect(wide).toMatchObject({ currentActiveCards: 1, newCards: 1, qualifyingCheckouts: 1, participatingCards: 1, repeatCards: 0, issued: { stampUnits: 2, awardActions: 2 } });
    expect(wide.series.reduce((sum, bucket) => sum + bucket.checkouts, 0)).toBe(1);
    expect(await getMerchantAnalytics(ownerB, { windowDays: 90, asOf })).toMatchObject({ currentActiveCards: 0, newCards: 0, qualifyingCheckouts: 0 });
    await expect(getMerchantAnalytics(manager, { windowDays: 90, asOf })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(getMerchantAnalytics(cashier, { windowDays: 90, asOf })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await db.update(staffRoles).set({ active: false }).where(and(eq(staffRoles.userId, ownerA), eq(staffRoles.tenantId, a.tenantId)));
    await expect(getMerchantAnalytics(ownerA, { windowDays: 90, asOf })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("reports ledger-backed staff activity including departed actors without foreign, reversed, seed or out-of-window awards", async () => {
    const owner = await user();
    const formerCashier = await user();
    const foreignOwner = await user();
    const a = await merchant(owner, "Synthetic Staff Report");
    const b = await merchant(foreignOwner, "Synthetic Foreign Report");
    const member = await enroll({ slug: a.programSlug, acceptedTerms: true });
    const foreignCard = await enroll({ slug: b.programSlug, acceptedTerms: true });
    await db.insert(staffRoles).values({ tenantId: a.tenantId, userId: formerCashier, role: "cashier", locationId: a.locationId, active: false });
    const asOf = new Date(Date.now() + 1000);
    const at = new Date(asOf.getTime() - 86_400_000);
    const base = { tenantId: a.tenantId, locationId: a.locationId, membershipId: member.id, createdAt: at };
    const insert = (actorUserId: string, extra: Partial<typeof ledgerEntries.$inferInsert> = {}) => db.insert(ledgerEntries).values({ ...base, actorUserId, requestId: randomUUID(), idempotencyKey: randomUUID(), kind: "award", source: "staff_online", delta: 1, ...extra }).returning();
    const sharedRequest = randomUUID();
    await insert(owner, { requestId: sharedRequest });
    await insert(owner, { requestId: sharedRequest });
    await insert(formerCashier, { source: "staff_offline", delta: 3 });
    const [reversed] = await insert(formerCashier);
    await insert(owner, { kind: "reversal", source: "staff_correction", delta: -1, reversalOfId: reversed.id });
    await insert(formerCashier, { source: "synthetic_seed", delta: 10 });
    await insert(formerCashier, { createdAt: new Date(asOf.getTime() - 31 * 86_400_000) });
    await insert(foreignOwner, { tenantId: b.tenantId, locationId: b.locationId, membershipId: foreignCard.id });
    const report = await getMerchantAnalytics(owner, { windowDays: 30, asOf });
    expect(report.staffActivity).toEqual(expect.arrayContaining([
      { userId: owner, name: expect.any(String), awardActions: 2, stampUnits: 2, pointUnits: 0 },
      { userId: formerCashier, name: expect.any(String), awardActions: 1, stampUnits: 3, pointUnits: 0 },
    ]));
    expect(report.staffActivity).toHaveLength(2);
    expect(report.staffActivity.reduce((sum, row) => sum + row.awardActions, 0)).toBe(report.issued.awardActions);
    expect(report.staffActivity.map(row => row.userId)).not.toContain(foreignOwner);
    await expect(getMerchantAnalytics(formerCashier, { windowDays: 30, asOf })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it.each([30, 90] as const)("reports persisted transaction locations and exact Berlin-day boundaries for %i days", async windowDays => {
    const owner = await user();
    const reassignedCashier = await user();
    const foreignOwner = await user();
    const a = await merchant(owner, "Synthetic Location Report");
    const b = await merchant(foreignOwner, "Synthetic Foreign Location");
    const second = await createAdditionalLocation(owner, { name: "Points counter", city: "Kassel", country: "DE", timezone: "Europe/Berlin", programName: "Points card", programType: "points", earningMode: "manual", rulesText: "Manual points.", rewardTitle: "Test reward", rewardCost: 20 });
    const [empty] = await db.insert(locations).values({ tenantId: a.tenantId, name: "Empty counter", city: "Kassel", country: "DE", timezone: "Europe/Berlin" }).returning();
    const stampCard = await enroll({ slug: a.programSlug, acceptedTerms: true });
    const pointCard = await enroll({ slug: second.programSlug, acceptedTerms: true });
    const foreignCard = await enroll({ slug: b.programSlug, acceptedTerms: true });
    await db.insert(staffRoles).values({ tenantId: a.tenantId, userId: reassignedCashier, role: "cashier", locationId: second.locationId, active: false });
    const asOf = new Date("2030-01-31T00:00:00.000Z");
    // Today (31 January, Berlin) and the days before it, from Berlin midnight: 23:00 UTC the evening before, in winter.
    const from = new Date(Date.UTC(2030, 0, 31) - (windowDays - 1) * 86_400_000 - 3_600_000);
    const base = { tenantId: a.tenantId, locationId: a.locationId, membershipId: stampCard.id, actorUserId: owner, createdAt: from };
    const insert = (extra: Partial<typeof ledgerEntries.$inferInsert> = {}) => db.insert(ledgerEntries).values({ ...base, requestId: randomUUID(), idempotencyKey: randomUUID(), kind: "award", source: "staff_online", delta: 1, ...extra }).returning();
    const shared = randomUUID();
    await insert({ requestId: shared });
    await insert({ requestId: shared });
    await insert({ actorUserId: reassignedCashier, source: "staff_offline", delta: 3 });
    const point = { locationId: second.locationId, membershipId: pointCard.id };
    await insert({ ...point, delta: 5 });
    await insert({ ...point, delta: 7, createdAt: new Date(asOf.getTime() - 1) });
    const [reversed] = await insert({ ...point, delta: 4 });
    await insert({ ...point, kind: "reversal", source: "staff_correction", delta: -4, reversalOfId: reversed.id, createdAt: new Date(asOf.getTime() - 1) });
    await insert({ source: "synthetic_seed", delta: 100 });
    await insert({ createdAt: new Date(from.getTime() - 1) });
    await insert({ createdAt: asOf });
    await insert({ tenantId: b.tenantId, locationId: b.locationId, membershipId: foreignCard.id, actorUserId: foreignOwner, delta: 9 });
    await db.update(locations).set({ name: "Renamed stamp counter" }).where(eq(locations.id, a.locationId));
    await db.update(programs).set({ status: "archived" }).where(eq(programs.id, a.programId));
    const report = await getMerchantAnalytics(owner, { windowDays, asOf });
    expect(report.locationActivity).toEqual(expect.arrayContaining([
      { locationId: a.locationId, name: "Renamed stamp counter", awardActions: 3, stampUnits: 5, pointUnits: 0 },
      { locationId: second.locationId, name: "Points counter", awardActions: 2, stampUnits: 0, pointUnits: 12 },
      { locationId: empty.id, name: "Empty counter", awardActions: 0, stampUnits: 0, pointUnits: 0 },
    ]));
    expect(report.locationActivity).toHaveLength(3);
    expect(report.issued).toEqual({ awardActions: 5, stampUnits: 5, pointUnits: 12 });
    for (const key of ["awardActions", "stampUnits", "pointUnits"] as const) expect(report.locationActivity.reduce((sum, row) => sum + row[key], 0)).toBe(report.issued[key]);
    expect(report.staffActivity.find(row => row.userId === reassignedCashier)).toMatchObject({ awardActions: 1, stampUnits: 3, pointUnits: 0 });
    expect(report.qualifyingCheckouts).toBe(4);
    expect((await getMerchantAnalytics(foreignOwner, { windowDays, asOf })).locationActivity.map(row => row.locationId)).toEqual([b.locationId]);
  });

  it("dates „30 Tage“ as today and the 29 days before, and draws the same Monday weeks on 30 and 90 Tage", async () => {
    const owner = await user();
    const shop = await merchant(owner, "Synthetic Week Report");
    const asOf = new Date("2026-11-06T15:00:00Z"); // a Friday
    // Sunday 18 Oct 23:30 UTC is Monday 19 Oct 00:30 in Berlin: it belongs to the week of the 19th, not the UTC day's week.
    const card = await enroll({ slug: shop.programSlug, acceptedTerms: true });
    await db.insert(ledgerEntries).values({ tenantId: shop.tenantId, locationId: shop.locationId, membershipId: card.id, actorUserId: owner, createdAt: new Date("2026-10-18T22:30:00Z"),
      requestId: randomUUID(), idempotencyKey: randomUUID(), kind: "award", source: "staff_online", delta: 1 });
    const short = await getMerchantAnalytics(owner, { windowDays: 30, asOf });
    const long = await getMerchantAnalytics(owner, { windowDays: 90, asOf });
    expect(short.from).toBe("2026-10-07T22:00:00.000Z"); // 8 October, 00:00 in Berlin (summer time)
    expect(long.from).toBe("2026-08-08T22:00:00.000Z");
    const full = (report: typeof short) => report.series.filter(week => Date.parse(week.to) - Date.parse(week.from) >= 7 * 86_400_000 - 3_600_000).map(week => week.from);
    // Monday 00:00 in Berlin; the week of 19 October is an hour longer (the clock went back on the 25th).
    expect(full(short)).toEqual(["2026-10-11T22:00:00.000Z", "2026-10-18T22:00:00.000Z", "2026-10-25T23:00:00.000Z"]);
    expect(full(long).slice(-3)).toEqual(full(short));
    const checkouts = (report: typeof short) => Object.fromEntries(report.series.map(week => [week.from, week.checkouts]));
    expect(checkouts(short)).toMatchObject({ "2026-10-11T22:00:00.000Z": 0, "2026-10-18T22:00:00.000Z": 1 });
    expect(checkouts(long)).toMatchObject({ "2026-10-11T22:00:00.000Z": 0, "2026-10-18T22:00:00.000Z": 1 });
    expect(long.series).toHaveLength(14); // the cut week of 3 August through this week, none missing
    expect(short.series.at(-1)).toMatchObject({ from: "2026-11-01T23:00:00.000Z", to: asOf.toISOString() }); // this week so far
    expect(short.series[0]).toMatchObject({ from: short.from, to: "2026-10-11T22:00:00.000Z" });
  });

  it("keeps points separate from stamps for recorded purchase awards", async () => {
    const ownerId = await user();
    const shop = await createMerchant({
      userId: ownerId, businessName: "Synthetic Points Shop", city: "Kassel", country: "DE", timezone: "Europe/Berlin", locale: "de", currency: "EUR",
      programName: "Synthetic points card", programType: "points", earningMode: "purchase", pointsPerCurrencyUnit: 2,
      rulesText: "Two points per euro in the synthetic purchase flow.", rewardTitle: "Synthetic reward", rewardCost: 10,
    });
    const card = await enroll({ slug: shop.programSlug, acceptedTerms: true });
    const [rule] = await db.select({ id: programRuleVersions.id }).from(programRuleVersions).where(eq(programRuleVersions.programId, shop.programId));
    await award({ userId: ownerId, locationId: shop.locationId, membershipId: card.id, purchaseAmountMinor: 1250, ruleVersionId: rule.id, idempotencyKey: randomUUID(), requestId: randomUUID() });
    const report = await getMerchantAnalytics(ownerId, { windowDays: 30, asOf: new Date(Date.now() + 1000) });
    expect(report).toMatchObject({ qualifyingCheckouts: 1, issued: { stampUnits: 0, pointUnits: 25, awardActions: 1 } });
    expect(report.staffActivity).toEqual([{ userId: ownerId, name: expect.any(String), awardActions: 1, stampUnits: 0, pointUnits: 25 }]);
  });

  it("counts referral attribution, qualification and reversal by their own event times without mixing tenants", async () => {
    const originalOrigin = process.env.PUBLIC_BASE_URL;
    process.env.PUBLIC_BASE_URL = "http://localhost:3000";
    try {
      const ownerA = await user();
      const ownerB = await user();
      const a = await merchant(ownerA, "Synthetic Referral Analytics A");
      await merchant(ownerB, "Synthetic Referral Analytics B");
      const referrer = await enroll({ slug: a.programSlug, acceptedTerms: true });
      await configureReferrals({ actorUserId: ownerA, programSlug: a.programSlug, enabled: true, referrerBonus: 2, referredBonus: 1 });
      const code = new URL((await getCardReferralShare(referrer.cardToken)).shareUrl).searchParams.get("ref")!;
      const referred = await enroll({ slug: a.programSlug, acceptedTerms: true, referralCode: code });
      const report = () => getMerchantAnalytics(ownerA, { windowDays: 30, asOf: new Date(Date.now() + 1000) });
      expect((await report()).referrals).toEqual({ attributed: 1, qualified: 0, reversed: 0 });
      const awardEntry = await award({ userId: ownerA, locationId: a.locationId, membershipId: referred.id, quantity: 1, idempotencyKey: randomUUID(), requestId: randomUUID() });
      expect((await report()).referrals).toEqual({ attributed: 1, qualified: 1, reversed: 0 });
      await reverseEntry({ userId: ownerA, locationId: a.locationId, entryId: awardEntry.entryId, reason: "Synthetic correction", idempotencyKey: randomUUID(), requestId: randomUUID() });
      expect((await report()).referrals).toEqual({ attributed: 1, qualified: 1, reversed: 1 });
      expect((await getMerchantAnalytics(ownerB, { windowDays: 30, asOf: new Date(Date.now() + 1000) })).referrals).toEqual({ attributed: 0, qualified: 0, reversed: 0 });
      const past = new Date(Date.now() - 45 * 86_400_000);
      await db.update(referrals).set({ createdAt: past }).where(eq(referrals.tenantId, a.tenantId));
      expect((await report()).referrals).toEqual({ attributed: 0, qualified: 1, reversed: 1 });
      expect((await getMerchantAnalytics(ownerA, { windowDays: 90, asOf: new Date(Date.now() + 1000) })).referrals).toEqual({ attributed: 1, qualified: 1, reversed: 1 });
    } finally {
      if (originalOrigin === undefined) delete process.env.PUBLIC_BASE_URL;
      else process.env.PUBLIC_BASE_URL = originalOrigin;
    }
  });
});


it("keeps business, staff and location totals in one snapshot across a concurrent committed award", async () => {
  const owner = await user(); const cashier = await user();
  const shop = await merchant(owner, "Synthetic Snapshot Shop");
  const second = await createAdditionalLocation(owner, { name: "Second counter", city: "Kassel", country: "DE", timezone: "Europe/Berlin", programName: "Second card", programType: "points", earningMode: "manual", rulesText: "Manual points.", rewardTitle: "Test reward", rewardCost: 20 });
  await db.insert(staffRoles).values({ tenantId: shop.tenantId, userId: cashier, role: "cashier", locationId: second.locationId, active: true });
  const stamp = await enroll({ slug: shop.programSlug, acceptedTerms: true });
  const points = await enroll({ slug: second.programSlug, acceptedTerms: true });
  await award({ userId: owner, locationId: shop.locationId, membershipId: stamp.id, quantity: 2, idempotencyKey: randomUUID(), requestId: randomUUID() });
  const asOf = new Date(Date.now() + 60_000);
  let readResolve!: () => void; const read = new Promise<void>(resolve => { readResolve = resolve; });
  let resumeResolve!: () => void; const resume = new Promise<void>(resolve => { resumeResolve = resolve; });
  const original = Client.prototype.query;
  let observed = false; let holdBreakdowns = true;
  const spy = vi.spyOn(Client.prototype, "query").mockImplementation((function (this: Client, ...args: unknown[]) {
    const config = args[0];
    const text = typeof config === "string" ? config : (config as { text?: string } | undefined)?.text;
    const breakdown = text?.includes('AS "userId"') || text?.includes('AS "locationId"');
    // Delay submission, never alter the real PostgreSQL rows. Preserve both
    // pg-pool callback and transaction-client Promise driver contracts.
    if (holdBreakdowns && breakdown) {
      const callback = args.at(-1);
      if (typeof callback === "function") { void resume.then(() => Reflect.apply(original, this, args)); return; }
      return resume.then(() => Reflect.apply(original, this, args));
    }
    const target = !observed && text?.includes('AS "qualifyingCheckouts"');
    if (!target) return Reflect.apply(original, this, args);
    observed = true;
    const callback = args.at(-1);
    if (typeof callback === "function") {
      args[args.length - 1] = (...results: unknown[]) => { if (!results[0]) readResolve(); Reflect.apply(callback, undefined, results); };
      return Reflect.apply(original, this, args);
    }
    return (Reflect.apply(original, this, args) as Promise<unknown>).then(rows => { readResolve(); return rows; });
  }) as typeof original);
  let pending: ReturnType<typeof getMerchantAnalytics> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    pending = getMerchantAnalytics(owner, { windowDays: 30, asOf });
    await Promise.race([read, new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error("Actual business report read not reached")), 2000); })]);
    // The writer must complete while reporting is paused; no writer lock or
    // manual ledger mutation substitutes for the real award transaction.
    await expect(award({ userId: cashier, locationId: second.locationId, membershipId: points.id, quantity: 3, idempotencyKey: randomUUID(), requestId: randomUUID() })).resolves.toMatchObject({ balance: 3 });
    holdBreakdowns = false; resumeResolve();
    const report = await pending;
    expect(report.issued).toEqual({ awardActions: 1, stampUnits: 2, pointUnits: 0 });
    for (const rows of [report.staffActivity, report.locationActivity]) {
      for (const key of ["awardActions", "stampUnits", "pointUnits"] as const) expect(rows.reduce((sum, row) => sum + row[key], 0)).toBe(report.issued[key]);
    }
    const fresh = await getMerchantAnalytics(owner, { windowDays: 30, asOf });
    expect(fresh.issued).toEqual({ awardActions: 2, stampUnits: 2, pointUnits: 3 });
    for (const rows of [fresh.staffActivity, fresh.locationActivity]) {
      for (const key of ["awardActions", "stampUnits", "pointUnits"] as const) expect(rows.reduce((sum, row) => sum + row[key], 0)).toBe(fresh.issued[key]);
    }
  } finally {
    if (timeout) clearTimeout(timeout);
    holdBreakdowns = false; resumeResolve();
    try { await pending; } finally { spy.mockRestore(); }
  }
});


it("rolls back a failed reporting read and releases a clean reusable client", async () => {
  const owner = await user(); await merchant(owner, "Synthetic Failed Report");
  const original = Client.prototype.query;
  const failure: { client?: Client } = {};
  const spy = vi.spyOn(Client.prototype, "query").mockImplementation((function (this: Client, ...args: unknown[]) {
    const config = args[0]; const text = typeof config === "string" ? config : (config as { text?: string } | undefined)?.text;
    if (!failure.client && text?.includes('AS "qualifyingCheckouts"')) {
      failure.client = this;
      // Actual PostgreSQL error exercises the aborted-transaction path.
      return Reflect.apply(original, this, ["SELECT 1 / 0"]);
    }
    return Reflect.apply(original, this, args);
  }) as typeof original);
  try { await expect(getMerchantAnalytics(owner, { windowDays: 30 })).rejects.toMatchObject({ code: "22012" }); }
  finally { spy.mockRestore(); }
  const client = await pool.connect();
  try {
    expect(client).toBe(failure.client);
    expect((await client.query("SELECT current_setting('transaction_read_only') AS read_only, 1 AS healthy")).rows[0]).toEqual({ read_only: "off", healthy: 1 });
  } finally { client.release(); }
  expect((await getMerchantAnalytics(owner, { windowDays: 30 })).issued.awardActions).toBe(0);
});

it.each([30, 90] as const)("counts referral lifecycle event timestamps at exact %i-day Berlin-day boundaries", async windowDays => {
  const owner = await user(); const foreignOwner = await user();
  const shop = await merchant(owner, "Synthetic Referral Boundary");
  const foreign = await merchant(foreignOwner, "Synthetic Foreign Referral Boundary");
  const asOf = new Date("2030-01-31T00:00:00.000Z");
  // Berlin midnight of today − (windowDays − 1): 23:00 UTC the evening before, in winter.
  const from = new Date(Date.UTC(2030, 0, 31) - (windowDays - 1) * 86_400_000 - 3_600_000);
  const before = new Date(from.getTime() - 1); const last = new Date(asOf.getTime() - 1);
  const seed = async (actor: string, target: typeof shop, createdAt: Date, qualifiedAt: Date, reversedAt: Date) => {
    await configureReferrals({ actorUserId: actor, programSlug: target.programSlug, enabled: true, referrerBonus: 2, referredBonus: 1 });
    const referrer = await enroll({ slug: target.programSlug, acceptedTerms: true });
    const referralCode = new URL((await getCardReferralShare(referrer.cardToken)).shareUrl).searchParams.get("ref")!;
    const referred = await enroll({ slug: target.programSlug, acceptedTerms: true, referralCode });
    const input = { userId: actor, locationId: target.locationId, membershipId: referred.id, quantity: 1, idempotencyKey: randomUUID(), requestId: randomUUID() };
    const checkout = await award(input);
    expect(await award(input)).toMatchObject({ duplicate: true, entryId: checkout.entryId });
    await reverseEntry({ userId: actor, locationId: target.locationId, entryId: checkout.entryId, reason: "Synthetic correction", idempotencyKey: randomUUID(), requestId: randomUUID() });
    const [lifecycle] = await db.select().from(referrals).where(eq(referrals.referredMembershipId, referred.id));
    expect(lifecycle.status).toBe("reversed");
    // Timestamp fixtures only after actual attribution/qualification/reversal.
    // Reporting counts events by their own time, not a new net-conversion KPI.
    await db.update(referrals).set({ createdAt, qualifiedAt, reversedAt }).where(eq(referrals.id, lifecycle.id));
  };
  await seed(owner, shop, before, before, before);
  await seed(owner, shop, from, from, from);
  await seed(owner, shop, last, last, last);
  await seed(owner, shop, asOf, asOf, asOf);
  await seed(owner, shop, before, from, asOf);
  await seed(foreignOwner, foreign, from, from, from);
  const report = await getMerchantAnalytics(owner, { windowDays, asOf });
  expect(report.timezone).toBe("Europe/Berlin");
  expect(report.referrals).toEqual({ attributed: 2, qualified: 3, reversed: 2 });
  expect((await getMerchantAnalytics(foreignOwner, { windowDays, asOf })).referrals).toEqual({ attributed: 1, qualified: 1, reversed: 1 });
});
