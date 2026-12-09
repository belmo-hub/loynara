import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/db";
import { ledgerEntries, membershipContacts, memberships, referrals, staffRoles } from "@/db/schema";
import { formatCardLocator } from "./card-locator";
import { createAdditionalLocation } from "./locations";
import { award, redeem, reverseEntry } from "./loyalty";
import { createMerchant, enroll, getCard, getMerchantRewards } from "./product";
import { configureReferrals, getCardReferralShare, getReferralSettings, listReferrals, reviewReferral } from "./referrals";

if (!process.env.DATABASE_URL?.endsWith("/looplocal_test")) throw new Error("Referral tests require looplocal_test");

const originalBaseUrl = process.env.PUBLIC_BASE_URL;
beforeEach(async () => {
  process.env.PUBLIC_BASE_URL = "http://localhost:3000";
  await pool.query('TRUNCATE TABLE tenants, "user", demo_requests CASCADE');
});
afterAll(async () => {
  if (originalBaseUrl === undefined) delete process.env.PUBLIC_BASE_URL;
  else process.env.PUBLIC_BASE_URL = originalBaseUrl;
  await pool.end();
});

async function user() {
  const id = randomUUID();
  await pool.query('INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, false)', [id, "Synthetic referral tester", `${id}@example.test`]);
  return id;
}

async function shop(ownerId: string, name = "Synthetic Referral Café") {
  return createMerchant({ userId: ownerId, businessName: name, city: "Kassel", country: "DE", timezone: "Europe/Berlin", locale: "de", currency: "EUR", programName: `${name} card`, programType: "stamp", rulesText: "One stamp per confirmed checkout.", rewardTitle: "Coffee", rewardCost: 5 });
}

function awardOne(input: { ownerId: string; locationId: string; membershipId: string }) {
  return award({ userId: input.ownerId, locationId: input.locationId, membershipId: input.membershipId, quantity: 1, idempotencyKey: randomUUID(), requestId: randomUUID() });
}

describe("referral lifecycle with synthetic cards", () => {
  it("holds bonus until the first confirmed checkout, snapshots the rule, and processes once", async () => {
    const ownerId = await user();
    const merchant = await shop(ownerId);
    const referrer = await enroll({ slug: merchant.programSlug, acceptedTerms: true });
    await expect(getCardReferralShare(referrer.cardToken)).rejects.toMatchObject({ code: "REFERRAL_DISABLED" });
    await configureReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug, enabled: true, referrerBonus: 2, referredBonus: 1 });
    const share = await getCardReferralShare(referrer.cardToken);
    expect(share.shareUrl).toMatch(/^http:\/\/localhost:3000\/join\/.+\?ref=ref_[A-Za-z0-9_-]+$/);
    const referralCode = new URL(share.shareUrl).searchParams.get("ref")!;
    const referred = await enroll({ slug: merchant.programSlug, acceptedTerms: true, referralCode });
    expect((await db.select().from(memberships).where(eq(memberships.id, referrer.id)))[0].balance).toBe(0);
    expect((await db.select().from(memberships).where(eq(memberships.id, referred.id)))[0].balance).toBe(0);
    await configureReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug, enabled: true, referrerBonus: 5, referredBonus: 5 });
    const request = { userId: ownerId, locationId: merchant.locationId, membershipId: referred.id, quantity: 1, idempotencyKey: randomUUID(), requestId: randomUUID() };
    const first = await award(request);
    expect(first).toMatchObject({ balance: 2, duplicate: false });
    expect(await award(request)).toMatchObject({ balance: 2, duplicate: true, entryId: first.entryId });
    await awardOne({ ownerId, locationId: merchant.locationId, membershipId: referred.id });
    const [referrerAfter] = await db.select().from(memberships).where(eq(memberships.id, referrer.id));
    const [referredAfter] = await db.select().from(memberships).where(eq(memberships.id, referred.id));
    expect([referrerAfter.balance, referredAfter.balance]).toEqual([2, 3]);
    const bonusEntries = await db.select().from(ledgerEntries).where(eq(ledgerEntries.source, "referral_bonus"));
    expect(bonusEntries.map(row => row.delta).sort()).toEqual([1, 2]);
    // The card read says whose bonus it is: the inviter's card closes the loop, the new card names its bonus.
    expect((await getCard(referrer.cardToken)).activity[0]).toMatchObject({ delta: 2, referralBonus: "referrer" });
    expect((await getCard(referred.cardToken)).activity.find(entry => entry.referralBonus)).toMatchObject({ delta: 1, referralBonus: "referred" });
    expect((await db.select().from(referrals))[0]).toMatchObject({ status: "qualified", referrerBonus: 2, referredBonus: 1, qualifyingEntryId: first.entryId });
  });

  it("places a known verified-email self-referral in owner review without crediting bonuses", async () => {
    const ownerId = await user();
    const merchant = await shop(ownerId);
    await configureReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug, enabled: true, referrerBonus: 2, referredBonus: 1 });
    const referrer = await enroll({ slug: merchant.programSlug, acceptedTerms: true });
    const code = new URL((await getCardReferralShare(referrer.cardToken)).shareUrl).searchParams.get("ref")!;
    const referred = await enroll({ slug: merchant.programSlug, acceptedTerms: true, referralCode: code });
    await db.insert(membershipContacts).values([
      { tenantId: merchant.tenantId, membershipId: referrer.id, email: "same@example.test", emailVerified: true },
      { tenantId: merchant.tenantId, membershipId: referred.id, email: "same@example.test", emailVerified: true },
    ]);
    await awardOne({ ownerId, locationId: merchant.locationId, membershipId: referred.id });
    const [flagged] = await listReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug });
    expect(flagged).toMatchObject({ status: "review", reviewReason: "same_verified_email" });
    expect(JSON.stringify(flagged)).not.toContain("same@example.test");
    expect((await db.select().from(memberships).where(eq(memberships.id, referrer.id)))[0].balance).toBe(0);
    // A real checkout held for review must not be presented as a credited referral.
    expect((await getCardReferralShare(referrer.cardToken)).progress).toEqual({ signedUp: 1, qualified: 0 });
    await reviewReferral({ actorUserId: ownerId, referralId: flagged.id, action: "reject", reason: "Confirmed same verified owner" });
    expect((await db.select().from(referrals))[0].status).toBe("rejected");
    // Rejecting the bonus does not erase the recorded signup from the funnel.
    expect((await getCardReferralShare(referrer.cardToken)).progress).toEqual({ signedUp: 1, qualified: 0 });
    expect(await listReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug })).toHaveLength(1);
  });

  it("awards the referral bonus only once for simultaneous distinct checkout requests", async () => {
    const ownerId = await user();
    const merchant = await shop(ownerId);
    await configureReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug, enabled: true, referrerBonus: 2, referredBonus: 1 });
    const referrer = await enroll({ slug: merchant.programSlug, acceptedTerms: true });
    const code = new URL((await getCardReferralShare(referrer.cardToken)).shareUrl).searchParams.get("ref")!;
    const referred = await enroll({ slug: merchant.programSlug, acceptedTerms: true, referralCode: code });
    await Promise.all([
      awardOne({ ownerId, locationId: merchant.locationId, membershipId: referred.id }),
      awardOne({ ownerId, locationId: merchant.locationId, membershipId: referred.id }),
    ]);
    expect((await db.select().from(ledgerEntries).where(eq(ledgerEntries.source, "referral_bonus")))).toHaveLength(2);
    expect((await db.select().from(memberships).where(eq(memberships.id, referrer.id)))[0].balance).toBe(2);
    expect((await db.select().from(memberships).where(eq(memberships.id, referred.id)))[0].balance).toBe(3);
  });

  it("reverses both ledger bonuses when the qualifying checkout is corrected", async () => {
    const ownerId = await user();
    const merchant = await shop(ownerId);
    await configureReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug, enabled: true, referrerBonus: 2, referredBonus: 1 });
    const referrer = await enroll({ slug: merchant.programSlug, acceptedTerms: true });
    const code = new URL((await getCardReferralShare(referrer.cardToken)).shareUrl).searchParams.get("ref")!;
    const referred = await enroll({ slug: merchant.programSlug, acceptedTerms: true, referralCode: code });
    const qualified = await awardOne({ ownerId, locationId: merchant.locationId, membershipId: referred.id });
    await reverseEntry({ userId: ownerId, locationId: merchant.locationId, entryId: qualified.entryId, reason: "Synthetic checkout correction", idempotencyKey: randomUUID(), requestId: randomUUID() });
    const [referral] = await db.select().from(referrals);
    expect(referral.status).toBe("reversed");
    expect((await db.select().from(memberships).where(eq(memberships.id, referrer.id)))[0].balance).toBe(0);
    expect((await db.select().from(memberships).where(eq(memberships.id, referred.id)))[0].balance).toBe(0);
    expect((await db.select().from(ledgerEntries)).filter(row => row.source === "staff_correction" && row.kind === "reversal")).toHaveLength(3);
  });

  it("keeps an unspendable bonus in review and lets the owner retry its reversal after new credit", async () => {
    const ownerId = await user();
    const merchant = await shop(ownerId);
    await configureReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug, enabled: true, referrerBonus: 5, referredBonus: 0 });
    const referrer = await enroll({ slug: merchant.programSlug, acceptedTerms: true });
    const code = new URL((await getCardReferralShare(referrer.cardToken)).shareUrl).searchParams.get("ref")!;
    const referred = await enroll({ slug: merchant.programSlug, acceptedTerms: true, referralCode: code });
    const qualified = await awardOne({ ownerId, locationId: merchant.locationId, membershipId: referred.id });
    const [reward] = await getMerchantRewards({ actorUserId: ownerId, programSlug: merchant.programSlug });
    await redeem({ userId: ownerId, locationId: merchant.locationId, membershipId: referrer.id, rewardVersionId: reward.versionId, idempotencyKey: randomUUID(), requestId: randomUUID() });
    await reverseEntry({ userId: ownerId, locationId: merchant.locationId, entryId: qualified.entryId, reason: "Synthetic checkout correction", idempotencyKey: randomUUID(), requestId: randomUUID() });
    const [needsReview] = await listReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug });
    expect(needsReview).toMatchObject({ status: "review", reviewReason: "bonus_spent" });
    await award({ userId: ownerId, locationId: merchant.locationId, membershipId: referrer.id, quantity: 5, idempotencyKey: randomUUID(), requestId: randomUUID() });
    const retried = await reviewReferral({ actorUserId: ownerId, referralId: needsReview.id, action: "retry_reversal" });
    expect(retried.status).toBe("reversed");
    expect((await db.select().from(memberships).where(eq(memberships.id, referrer.id)))[0].balance).toBe(0);
  });

  it("requires owner configuration and rejects foreign referral codes without creating a card", async () => {
    const ownerA = await user();
    const ownerB = await user();
    const cashier = await user();
    const a = await shop(ownerA, "Synthetic Referral A");
    const b = await shop(ownerB, "Synthetic Referral B");
    await db.insert(staffRoles).values({ tenantId: a.tenantId, userId: cashier, role: "cashier", locationId: a.locationId });
    await expect(configureReferrals({ actorUserId: cashier, programSlug: a.programSlug, enabled: true, referrerBonus: 1, referredBonus: 0 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await configureReferrals({ actorUserId: ownerB, programSlug: b.programSlug, enabled: true, referrerBonus: 1, referredBonus: 0 });
    const referrer = await enroll({ slug: b.programSlug, acceptedTerms: true });
    const code = new URL((await getCardReferralShare(referrer.cardToken)).shareUrl).searchParams.get("ref")!;
    await expect(enroll({ slug: a.programSlug, acceptedTerms: true, referralCode: code })).rejects.toMatchObject({ code: "INVALID_REFERRAL" });
    expect((await getReferralSettings({ actorUserId: ownerA, programSlug: a.programSlug })).enabled).toBe(false);
    expect((await db.select().from(memberships).where(eq(memberships.tenantId, a.tenantId)))).toHaveLength(0);
  });
});

describe("referral progress shown to merchant and customer", () => {
  it("shows sign-up versus qualified progress only for the sharing card, and card numbers to the owner", async () => {
    const ownerId = await user();
    const merchant = await shop(ownerId);
    await configureReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug, enabled: true, referrerBonus: 2, referredBonus: 1 });
    const referrer = await enroll({ slug: merchant.programSlug, acceptedTerms: true });
    const bystander = await enroll({ slug: merchant.programSlug, acceptedTerms: true });
    expect((await getCardReferralShare(referrer.cardToken)).progress).toEqual({ signedUp: 0, qualified: 0 });
    const code = new URL((await getCardReferralShare(referrer.cardToken)).shareUrl).searchParams.get("ref")!;
    const first = await enroll({ slug: merchant.programSlug, acceptedTerms: true, referralCode: code });
    await enroll({ slug: merchant.programSlug, acceptedTerms: true, referralCode: code });
    // Signing up is not success: nothing qualified until a checkout is confirmed.
    expect((await getCardReferralShare(referrer.cardToken)).progress).toEqual({ signedUp: 2, qualified: 0 });
    await awardOne({ ownerId, locationId: merchant.locationId, membershipId: first.id });
    expect((await getCardReferralShare(referrer.cardToken)).progress).toEqual({ signedUp: 2, qualified: 1 });
    expect((await getCardReferralShare(bystander.cardToken)).progress).toEqual({ signedUp: 0, qualified: 0 });

    const listed = await listReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug });
    const [referrerRow] = await db.select({ locator: memberships.cardLocator }).from(memberships).where(eq(memberships.id, referrer.id));
    expect(listed).toHaveLength(2);
    for (const row of listed) {
      expect(row.referrerCard).toMatch(/^K-[0-9A-Z]{6}$/);
      expect(row.referrerCard).toBe(formatCardLocator(referrerRow.locator));
      expect(JSON.stringify(row)).not.toContain(referrer.id);
    }
  });
});


describe("known verified referred identity abuse", () => {
  it("holds a second card sharing an already qualified verified identity for owner review", async () => {
    const ownerId = await user();
    const merchant = await shop(ownerId);
    await configureReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug, enabled: true, referrerBonus: 2, referredBonus: 1 });
    const referrerA = await enroll({ slug: merchant.programSlug, acceptedTerms: true });
    const referrerB = await enroll({ slug: merchant.programSlug, acceptedTerms: true });
    const codeA = new URL((await getCardReferralShare(referrerA.cardToken)).shareUrl).searchParams.get("ref")!;
    const codeB = new URL((await getCardReferralShare(referrerB.cardToken)).shareUrl).searchParams.get("ref")!;
    const first = await enroll({ slug: merchant.programSlug, acceptedTerms: true, referralCode: codeA });
    const duplicate = await enroll({ slug: merchant.programSlug, acceptedTerms: true, referralCode: codeB });
    await db.insert(membershipContacts).values([
      { tenantId: merchant.tenantId, membershipId: first.id, email: "known-person@example.test", emailVerified: true },
      { tenantId: merchant.tenantId, membershipId: duplicate.id, email: "KNOWN-PERSON@example.test", emailVerified: true },
    ]);
    await awardOne({ ownerId, locationId: merchant.locationId, membershipId: first.id });
    await awardOne({ ownerId, locationId: merchant.locationId, membershipId: duplicate.id });
    const rows = await listReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug });
    expect(rows.filter(row => row.status === "qualified")).toHaveLength(1);
    expect(rows.find(row => row.status === "review")).toMatchObject({ reviewReason: "duplicate_verified_email", hasCreditedBonus: false });
    expect(await db.select().from(ledgerEntries).where(eq(ledgerEntries.source, "referral_bonus"))).toHaveLength(2);
    expect((await db.select().from(memberships).where(eq(memberships.id, duplicate.id)))[0].balance).toBe(1);
    expect((await db.select().from(memberships).where(eq(memberships.id, referrerB.id)))[0].balance).toBe(0);
    expect(JSON.stringify(rows)).not.toContain("known-person@example.test");
    const foreignOwner = await user();
    await expect(reviewReferral({ actorUserId: foreignOwner, referralId: rows.find(row => row.status === "review")!.id, action: "reject", reason: "Unauthorized rejection attempt" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});


describe("verified referral duplicate concurrency", () => {
  it("credits only one known identity across concurrent different referrers", async () => {
    const ownerId = await user();
    const merchant = await shop(ownerId);
    await configureReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug, enabled: true, referrerBonus: 2, referredBonus: 1 });
    const recipients = [];
    for (let index = 0; index < 2; index++) {
      const referrer = await enroll({ slug: merchant.programSlug, acceptedTerms: true });
      const code = new URL((await getCardReferralShare(referrer.cardToken)).shareUrl).searchParams.get("ref")!;
      const referred = await enroll({ slug: merchant.programSlug, acceptedTerms: true, referralCode: code });
      await db.insert(membershipContacts).values({ tenantId: merchant.tenantId, membershipId: referred.id, email: "race-person@example.test", emailVerified: true });
      recipients.push(referred);
    }
    await Promise.all(recipients.map(member => awardOne({ ownerId, locationId: merchant.locationId, membershipId: member.id })));
    const rows = await listReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug });
    expect(rows.map(row => row.status).sort()).toEqual(["qualified", "review"]);
    expect(rows.find(row => row.status === "review")).toMatchObject({ reviewReason: "duplicate_verified_email", hasCreditedBonus: false });
    expect(await db.select().from(ledgerEntries).where(eq(ledgerEntries.source, "referral_bonus"))).toHaveLength(2);
  });
});


async function knownPair(ownerId: string, merchant: { tenantId: string; programSlug: string; locationId: string }, verified: boolean | null = true) {
  const referrer = await enroll({ slug: merchant.programSlug, acceptedTerms: true });
  const code = new URL((await getCardReferralShare(referrer.cardToken)).shareUrl).searchParams.get("ref")!;
  const referred = await enroll({ slug: merchant.programSlug, acceptedTerms: true, referralCode: code });
  if (verified !== null) await db.insert(membershipContacts).values({ tenantId: merchant.tenantId, membershipId: referred.id, email: "known-person@example.test", emailVerified: verified });
  const qualify = () => awardOne({ ownerId, locationId: merchant.locationId, membershipId: referred.id });
  return { referrer, referred, qualify };
}

describe("verified identity guard boundaries", () => {
  it.each([false, null])("does not infer identity from unverified or absent contacts (%s)", async verified => {
    const ownerId = await user(); const merchant = await shop(ownerId);
    await configureReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug, enabled: true, referrerBonus: 2, referredBonus: 1 });
    const a = await knownPair(ownerId, merchant, verified); const b = await knownPair(ownerId, merchant, verified);
    await a.qualify(); await b.qualify();
    expect((await listReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug })).map(row => row.status)).toEqual(["qualified", "qualified"]);
  });
  it.each(["tenant", "programme"])("does not carry verified identity limits across another %s", async scope => {
    const ownerId = await user(); const a = await shop(ownerId);
    const ownerB = scope === "tenant" ? await user() : ownerId;
    const b = scope === "tenant" ? await shop(ownerB, "Other merchant") : { ...await createAdditionalLocation(ownerId, { name: "Other location", city: "Kassel", country: "DE", timezone: "Europe/Berlin", programName: "Other programme", programType: "stamp", rulesText: "One stamp per confirmed checkout.", rewardTitle: "Coffee", rewardCost: 5 }), tenantId: a.tenantId };
    for (const [owner, merchant] of [[ownerId, a], [ownerB, b]] as const) {
      await configureReferrals({ actorUserId: owner, programSlug: merchant.programSlug, enabled: true, referrerBonus: 2, referredBonus: 1 });
      await (await knownPair(owner, merchant)).qualify();
      expect((await listReferrals({ actorUserId: owner, programSlug: merchant.programSlug }))[0].status).toBe("qualified");
    }
  });
  it.each([true, false])("retained bonus blocks duplicates while complete reversal restores eligibility (spent: %s)", async spent => {
    const ownerId = await user(); const merchant = await shop(ownerId);
    await configureReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug, enabled: true, referrerBonus: 5, referredBonus: 1 });
    const first = await knownPair(ownerId, merchant); const credited = await first.qualify();
    if (spent) {
      const [reward] = await getMerchantRewards({ actorUserId: ownerId, programSlug: merchant.programSlug });
      await redeem({ userId: ownerId, locationId: merchant.locationId, membershipId: first.referrer.id, rewardVersionId: reward.versionId, idempotencyKey: randomUUID(), requestId: randomUUID() });
    }
    await reverseEntry({ userId: ownerId, locationId: merchant.locationId, entryId: credited.entryId, reason: "Synthetic checkout correction", idempotencyKey: randomUUID(), requestId: randomUUID() });
    const second = await knownPair(ownerId, merchant); await second.qualify();
    const row = (await db.select().from(referrals)).find(row => row.referredMembershipId === second.referred.id)!;
    expect(row.status).toBe(spent ? "review" : "qualified");
    expect(row.reviewReason).toBe(spent ? "duplicate_verified_email" : null);
    expect((await db.select().from(memberships).where(eq(memberships.id, second.referrer.id)))[0].balance).toBe(spent ? 0 : 5);
  });
  it("preserves configured bonus bounds and integer balance limits", async () => {
    const ownerId = await user(); const merchant = await shop(ownerId);
    for (const bonus of [-1, 1001]) await expect(configureReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug, enabled: true, referrerBonus: bonus, referredBonus: 1 })).rejects.toThrow();
    await configureReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug, enabled: true, referrerBonus: 1000, referredBonus: 1 });
    const pair = await knownPair(ownerId, merchant);
    await db.update(memberships).set({ balance: 2_147_483_647 }).where(eq(memberships.id, pair.referrer.id));
    await pair.qualify();
    expect((await listReferrals({ actorUserId: ownerId, programSlug: merchant.programSlug }))[0]).toMatchObject({ status: "review", reviewReason: "balance_limit", hasCreditedBonus: false });
  });
});
