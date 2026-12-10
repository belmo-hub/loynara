import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/db";
import { locations, secureTags, shopErasures, subscriptions } from "@/db/schema";
import { requestCardRecovery } from "./card-recovery";
import { createDraftCampaign } from "./campaigns";
import { consumeContactVerification, requestContactVerification } from "./contact-verification";
import { verificationTokenForChallenge } from "./contact-token";
import { assertDisposableDatabase, assertLocalTestDatabaseUrl } from "./disposable-test-database";
import { createAdditionalLocation } from "./locations";
import { award, redeem } from "./loyalty";
import { registerUnlinkedPlate, setPlateLink } from "./plates";
import { createMerchant, enroll, getMerchantRewards } from "./product";
import { operatorProgramme } from "./programme-end";
import { configureReferrals, getCardReferralShare } from "./referrals";
import { erasureDelayDays } from "./programme-end-date";
import { dueShopErasures, ERASURE_KEEP, reapplyErasures, recordErasureConfirmation, shopErasure, type ErasureProviders } from "./shop-erasure";
import { acceptStaffInvite, createStaffInvite } from "./staff";
import { overwriteGoogleClasses } from "./wallet/google-classes";
import { fakeGoogleApi, googleFixture, withEnv } from "./wallet/test-support";

assertLocalTestDatabaseUrl();
const envKeys = ["PLATE_OPERATOR_USER_IDS", "SMTP_HOST", "EXTERNAL_EMAIL_ENABLED", "SHOP_ERASURE_DELAY_DAYS", "OPERATOR_NAME", "OPERATOR_ADDRESS"];
const previous = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
let operatorId = "";
beforeEach(async () => {
  await assertDisposableDatabase(pool);
  await pool.query('TRUNCATE TABLE tenants, "user", demo_requests, apple_devices, card_recovery_challenges, secure_tags, plate_link_events, shop_erasures CASCADE');
  // The confirmation mail names the operator as sender (ENG-165); without it the card offers no e-mail.
  Object.assign(process.env, { SMTP_HOST: "localhost", EXTERNAL_EMAIL_ENABLED: "false", OPERATOR_NAME: "Synthetic Betreiber", OPERATOR_ADDRESS: "Teststraße 1, 34117 Kassel" });
  delete process.env.SHOP_ERASURE_DELAY_DAYS;
  operatorId = await user("Synthetic operator");
  process.env.PLATE_OPERATOR_USER_IDS = operatorId;
});
afterEach(() => { for (const key of envKeys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; } });
afterAll(async () => { await pool.end(); });

async function user(name: string) {
  const id = randomUUID();
  await pool.query('INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, false)', [id, name, `${id}@example.test`]);
  return id;
}
const key = () => randomUUID();
const location = (name: string) => ({ name, city: "Kassel", country: "DE" as const, timezone: "Europe/Berlin", programName: `Karte ${name}`, programType: "stamp" as const, rulesText: "Ein Stempel pro bestätigtem Kassenvorgang.", rewardTitle: "Kaffee", rewardCost: 2 });

/** A shop with as much history as the product writes: two locations, staff, cards, stamps, a reward, referrals, contacts, consent, a campaign, a plate and a Wallet device. */
async function busyShop(label: string, plate: string) {
  const ownerId = await user(`Synthetic owner ${label}`);
  const shop = await createMerchant({ userId: ownerId, businessName: `Synthetic ${label}`, locationName: "Am Markt", city: "Kassel", country: "DE", timezone: "Europe/Berlin", locale: "de", currency: "EUR", programName: "Karte", programType: "stamp", rulesText: "Ein Stempel pro bestätigtem Kassenvorgang.", rewardTitle: "Kaffee", rewardCost: 2 });
  const second = await createAdditionalLocation(ownerId, location(`Bahnhof ${label}`));
  const cashierId = await user(`Synthetic cashier ${label}`);
  const cashierEmail = (await pool.query("SELECT email FROM \"user\" WHERE id = $1", [cashierId])).rows[0].email as string;
  const invite = await createStaffInvite({ actorUserId: ownerId, locationId: shop.locationId, email: cashierEmail, role: "cashier" });
  await acceptStaffInvite({ userId: cashierId, token: invite.token });
  await createStaffInvite({ actorUserId: ownerId, locationId: second.locationId, email: `${randomUUID()}@example.test`, role: "cashier" });
  const card = await enroll({ slug: shop.programSlug, acceptedTerms: true });
  await award({ userId: cashierId, locationId: shop.locationId, membershipId: card.id, quantity: 3, idempotencyKey: key(), requestId: key() });
  const [reward] = await getMerchantRewards({ actorUserId: ownerId, programSlug: shop.programSlug });
  await redeem({ userId: cashierId, locationId: shop.locationId, membershipId: card.id, rewardVersionId: reward.versionId, idempotencyKey: key(), requestId: key() });
  await configureReferrals({ actorUserId: ownerId, programSlug: shop.programSlug, enabled: true, referrerBonus: 1, referredBonus: 1 });
  const share = await getCardReferralShare(card.cardToken);
  const referred = await enroll({ slug: shop.programSlug, acceptedTerms: true, referralCode: new URL(share.shareUrl).searchParams.get("ref")! });
  await award({ userId: cashierId, locationId: shop.locationId, membershipId: referred.id, quantity: 1, idempotencyKey: key(), requestId: key() });
  const email = `card-${label}@example.test`;
  await requestContactVerification(card.cardToken, email);
  const challenge = (await pool.query("SELECT id FROM contact_verification_challenges WHERE membership_id = $1", [card.id])).rows[0];
  await consumeContactVerification(verificationTokenForChallenge(challenge.id));
  await requestCardRecovery(email);
  // An Apple pass with a device event, and the card's consent to Wallet messages.
  const pass = (await pool.query("INSERT INTO wallet_passes (tenant_id, membership_id, provider, provider_object_id, status) VALUES ($1, $2, 'apple', $3, 'active') RETURNING id", [shop.tenantId, card.id, `synthetic-${randomUUID()}`])).rows[0].id as string;
  await pool.query("INSERT INTO wallet_pass_events (pass_id, tenant_id, event, event_at) VALUES ($1, $2, 'device.registered', now())", [pass, shop.tenantId]);
  await pool.query("INSERT INTO wallet_message_consents (tenant_id, membership_id, text_version) VALUES ($1, $2, 'synthetic-v1')", [shop.tenantId, card.id]);
  await createDraftCampaign({ actorUserId: ownerId, programSlug: shop.programSlug, title: `Synthetic ${label}`, subject: "Nur synthetisch", body: "Kein Versand an echte Kunden", audienceDefinition: { kind: "new", withinDays: 7 } });
  await registerUnlinkedPlate({ actorUserId: operatorId, env: process.env, plateLabel: plate, uid: `04${randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`, keyRef: `synthetic-${randomUUID()}`, configVersion: 1, publicRef: `t_${randomUUID().replaceAll("-", "").slice(0, 20)}`, initialCounter: 1 });
  await pool.query("UPDATE programs SET tap_mode = 'staff_confirmed', tap_cooldown_seconds = 60 WHERE id = $1", [shop.programId]);
  await setPlateLink({ actorUserId: operatorId, env: process.env, plateLabel: plate, programId: shop.programId, execute: true });
  // History the fixture's flows don't write: a card security event, a template binding and a purchase award on the first stamp.
  await pool.query("INSERT INTO card_security_events (tenant_id, membership_id, action, actor_user_id) VALUES ($1, $2, 'recovered', $3)", [shop.tenantId, card.id, cashierId]);
  await pool.query("INSERT INTO wallet_template_binding_events (tenant_id, location_id, action, new_template_id, actor_user_id) VALUES ($1, $2, 'set', $3, $4)", [shop.tenantId, shop.locationId, randomUUID(), operatorId]);
  await pool.query(`INSERT INTO purchase_awards (ledger_entry_id, tenant_id, rule_version_id, amount_minor, currency, applied_rate, points_awarded)
    SELECT l.id, l.tenant_id, v.id, 500, 'EUR', 1, 3 FROM ledger_entries l, program_rule_versions v WHERE l.membership_id = $1 AND l.delta > 0 AND v.tenant_id = l.tenant_id LIMIT 1`, [card.id]);
  // Rows without a tenant_id that hang off shop rows: a delivery of one of its email jobs, and its own NFC tag (no plate) with an activation code.
  const job = (await pool.query("SELECT id FROM outbox_jobs WHERE tenant_id = $1 LIMIT 1", [shop.tenantId])).rows[0].id as string;
  await pool.query("INSERT INTO email_deliveries (job_id, provider, recipient_hash, status, updated_at) VALUES ($1, 'mailpit', 'synthetic-hash', 'accepted', now())", [job]);
  // A provider-reported unsubscribe from this shop's mail (ENG-170): erased with the shop.
  await pool.query("INSERT INTO email_unsubscribes (tenant_id, recipient_hash) VALUES ($1, 'synthetic-hash')", [shop.tenantId]);
  // Its Google Wallet class binding (ENG-175): erased with the shop. The class itself stays at Google, which has no delete.
  await pool.query("INSERT INTO wallet_google_classes (tenant_id, location_id, program_id, class_id) VALUES ($1, $2, $3, $4)", [shop.tenantId, shop.locationId, shop.programId, `3388000000023201754.program_${shop.programId}`]);
  const tag = (await pool.query(`INSERT INTO secure_tags (public_ref, tenant_id, location_id, program_id, uid, key_ref, config_version, last_counter, status)
    VALUES ($1, $2, $3, $4, $5, 'synthetic-key', 1, 0, 'active') RETURNING id`, [`t_${randomUUID().replaceAll("-", "").slice(0, 20)}`, shop.tenantId, shop.locationId, shop.programId, `04${randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`])).rows[0].id as string;
  await pool.query("INSERT INTO plate_activation_codes (tag_id, code_hash, issued_by_user_id, issued_at) VALUES ($1, 'synthetic-code-hash', $2, now())", [tag, operatorId]);
  // Loynara's billing records (kept), the owner's session (deleted with the login), and a Google pass (revoked first).
  const handoff = (await pool.query("INSERT INTO billing_handoffs (tenant_id, provider, status, currency, amount_minor, provider_ref) VALUES ($1, 'stripe', 'complete', 'EUR', 4900, $2) RETURNING id", [shop.tenantId, `cs_test_${randomUUID().slice(0, 8)}`])).rows[0].id as string;
  await pool.query("INSERT INTO billing_invoices (tenant_id, handoff_id, provider_invoice_id, status, currency, amount_minor, period_end) VALUES ($1, $2, $3, 'fixture_paid', 'EUR', 4900, now())", [shop.tenantId, handoff, `in_test_${randomUUID().slice(0, 8)}`]);
  await pool.query("INSERT INTO billing_webhook_events (event_id, tenant_id, event_type, payload_hash) VALUES ($1, $2, 'invoice.paid', 'synthetic')", [`evt_${randomUUID().replaceAll("-", "")}`, shop.tenantId]);
  // The owner's sign-up acceptance (ENG-277): kept with the contract record.
  await pool.query("INSERT INTO owner_acceptances (user_id, tenant_id, terms_version, avv_version, privacy_version, text_version) VALUES ('synthetic-owner', $1, 'v', 'v', 'v', 'v')", [shop.tenantId]);
  const sessionId = randomUUID();
  await pool.query('INSERT INTO session (id, "expiresAt", token, "createdAt", "updatedAt", "userId") VALUES ($1, now() + interval \'1 day\', $2, now(), now(), $3)', [sessionId, randomUUID(), ownerId]);
  await pool.query("UPDATE locations SET contact_email = $1, latitude = 51.3, longitude = 9.5 WHERE tenant_id = $2", [`laden-${label}@example.test`, shop.tenantId]);
  const googlePass = (await pool.query("INSERT INTO wallet_passes (tenant_id, membership_id, provider, provider_object_id, status) VALUES ($1, $2, 'google', $3, 'created') RETURNING id", [shop.tenantId, card.id, `synthetic.loynara_${randomUUID()}`])).rows[0].id as string;
  await seedEveryTable({ tenantId: shop.tenantId, programId: shop.programId, locationId: shop.locationId, cardId: card.id, ownerId, sessionId, tagId: tag, passId: googlePass, job });
  const device = `synthetic-device-${randomUUID()}`;
  await pool.query("INSERT INTO apple_devices (device_library_identifier, push_token, updated_at) VALUES ($1, 'synthetic-push-token', now())", [device]);
  await pool.query("INSERT INTO apple_registrations (device_library_identifier, tenant_id, membership_id, pass_type_identifier, serial_number) VALUES ($1, $2, $3, 'pass.synthetic.test', $4)", [device, shop.tenantId, card.id, randomUUID()]);
  return { ...shop, ownerId, cashierId, secondProgramId: second.programId, email, plate, device, cardId: card.id };
}

/**
 * Review N-1: one row in each tenant table the product flows above don't reach, so every table is erased in the foreign-key
 * order and the key test has no empty column. Synthetic values only.
 */
async function seedEveryTable(ids: { tenantId: string; programId: string; locationId: string; cardId: string; ownerId: string; sessionId: string; tagId: string; passId: string; job: string }) {
  const q = (text: string, values: unknown[]) => pool.query(text, values);
  const rule = (await q("INSERT INTO automation_rules (tenant_id, program_id, created_by_user_id, trigger_kind, subject, body) VALUES ($1, $2, $3, 'first_checkout', 'Synthetisch', 'Synthetischer Text') RETURNING id", [ids.tenantId, ids.programId, ids.ownerId])).rows[0].id;
  await q("INSERT INTO automation_runs (tenant_id, rule_id, membership_id, rule_revision, trigger_key) VALUES ($1, $2, $3, 1, $4)", [ids.tenantId, rule, ids.cardId, `t-${randomUUID().slice(0, 8)}`]);
  const [campaign] = (await q("SELECT id FROM campaigns WHERE tenant_id = $1 LIMIT 1", [ids.tenantId])).rows;
  const recipient = (await q("INSERT INTO campaign_recipients (tenant_id, campaign_id, membership_id) VALUES ($1, $2, $3) RETURNING id", [ids.tenantId, campaign.id, ids.cardId])).rows[0].id;
  await q("INSERT INTO campaign_attempts (tenant_id, recipient_id, outbox_job_id, attempt, status) VALUES ($1, $2, $3, 1, 'complete')", [ids.tenantId, recipient, ids.job]);
  await q("INSERT INTO campaign_daily_usage (tenant_id, day) VALUES ($1, '2026-11-02')", [ids.tenantId]);
  await q("INSERT INTO card_birthdays (membership_id, tenant_id, day, month) VALUES ($1, $2, 14, 3)", [ids.cardId, ids.tenantId]);
  await q("UPDATE memberships SET first_name = 'Sara' WHERE id = $1 AND tenant_id = $2", [ids.cardId, ids.tenantId]);
  await q("INSERT INTO consent_events (tenant_id, membership_id, channel, purpose, granted, notice_version, source) VALUES ($1, $2, 'email', 'marketing', true, 'synthetic-v1', 'card')", [ids.tenantId, ids.cardId]);
  await q("INSERT INTO contact_verification_challenges (tenant_id, membership_id, email, token_hash, expires_at) VALUES ($1, $2, $3, $4, now() + interval '1 day')", [ids.tenantId, ids.cardId, `pending-${randomUUID()}@example.test`, `synthetic-${randomUUID()}`]);
  await q("INSERT INTO free_month_reminders (tenant_id, free_until) VALUES ($1, '2026-12-10T00:00:00Z')", [ids.tenantId]);
  const lease = (await q("INSERT INTO offline_award_leases (tenant_id, location_id, membership_id, actor_user_id, device_hash, expires_at) VALUES ($1, $2, $3, $4, 'synthetic-device-hash', now() + interval '1 day') RETURNING id", [ids.tenantId, ids.locationId, ids.cardId, ids.ownerId])).rows[0].id;
  await q("INSERT INTO offline_award_events (id, lease_id, tenant_id, location_id, membership_id, actor_user_id, award_payload, event_at, status) VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb, now(), 'rejected')", [randomUUID(), lease, ids.tenantId, ids.locationId, ids.cardId, ids.ownerId]);
  await q("INSERT INTO staff_push_subscriptions (tenant_id, location_id, user_id, session_id, endpoint, p256dh, auth) VALUES ($1, $2, $3, $4, $5, 'synthetic-p256dh', 'synthetic-auth')", [ids.tenantId, ids.locationId, ids.ownerId, ids.sessionId, `https://push.example.test/${randomUUID()}`]);
  await q("INSERT INTO tap_requests (tag_id, counter, tenant_id, location_id, program_id, status, expires_at) VALUES ($1, 7, $2, $3, $4, 'expired', now())", [ids.tagId, ids.tenantId, ids.locationId, ids.programId]);
  await q("INSERT INTO wallet_message_owner_confirmations (tenant_id, version, confirmed_by_user_id) VALUES ($1, 'synthetic-v1', $2)", [ids.tenantId, ids.ownerId]);
  const message = (await q("INSERT INTO wallet_messages (tenant_id, program_id, text) VALUES ($1, $2, 'Synthetische Nachricht') RETURNING id", [ids.tenantId, ids.programId])).rows[0].id;
  await q("INSERT INTO wallet_message_recipients (message_id, pass_id, tenant_id, membership_id) VALUES ($1, $2, $3, $4)", [message, ids.passId, ids.tenantId, ids.cardId]);
  await q("INSERT INTO wallet_template_bindings (tenant_id, location_id, template_id, created_by_user_id, changed_by_user_id) VALUES ($1, $2, $3, $4, $4)", [ids.tenantId, ids.locationId, randomUUID(), ids.ownerId]);
  await q("INSERT INTO weekly_owner_reports (tenant_id, week_start) VALUES ($1, '2026-11-02')", [ids.tenantId]);
  // Loynara Termin: one row in every booking table (an appointment cancelled by the shop, so no overlap rule applies).
  await q("INSERT INTO booking_settings (tenant_id, location_id) VALUES ($1, $2)", [ids.tenantId, ids.locationId]);
  const service = (await q("INSERT INTO booking_services (tenant_id, location_id, name, duration_min, price_minor) VALUES ($1, $2, 'Synthetische Leistung', 30, 2500) RETURNING id", [ids.tenantId, ids.locationId])).rows[0].id;
  const staff = (await q("INSERT INTO booking_staff (tenant_id, location_id, name) VALUES ($1, $2, 'Synthetische Person') RETURNING id", [ids.tenantId, ids.locationId])).rows[0].id;
  await q("INSERT INTO booking_staff_services (tenant_id, staff_id, service_id) VALUES ($1, $2, $3)", [ids.tenantId, staff, service]);
  await q("INSERT INTO booking_blocks (tenant_id, location_id, staff_id, during) VALUES ($1, $2, $3, tstzrange('2026-11-20T09:00:00Z', '2026-11-20T10:00:00Z', '[)'))", [ids.tenantId, ids.locationId, staff]);
  const appointment = (await q(`INSERT INTO booking_appointments (tenant_id, location_id, membership_id, service_id, staff_id, during, duration_min, price_minor, status, customer_name, idempotency_key, cancelled_at)
    VALUES ($1, $2, $3, $4, $5, tstzrange('2026-11-21T09:00:00Z', '2026-11-21T09:30:00Z', '[)'), 30, 2500, 'cancelled_by_shop', 'Synthetisch', $6, now()) RETURNING id`, [ids.tenantId, ids.locationId, ids.cardId, service, staff, `synthetic-${randomUUID()}`])).rows[0].id;
  await q("INSERT INTO booking_blocked_customers (tenant_id, membership_id) VALUES ($1, $2)", [ids.tenantId, ids.cardId]);
  await q("INSERT INTO booking_push_subscriptions (tenant_id, membership_id, endpoint, p256dh, auth) VALUES ($1, $2, $3, 'synthetic-p256dh', 'synthetic-auth')", [ids.tenantId, ids.cardId, `https://push.example.test/${randomUUID()}`]);
  await q("INSERT INTO booking_push_log (tenant_id, membership_id, appointment_id, kind) VALUES ($1, $2, $3, 'shop_cancel')", [ids.tenantId, ids.cardId, appointment]);
}

/** Ends every programme of the shop now (operator `end`); the export window then counts from today (Berlin). */
async function endShop(shop: { programId: string; secondProgramId: string }) {
  for (const programId of [shop.programId, shop.secondProgramId]) await operatorProgramme({ actorUserId: operatorId, env: process.env, programId, command: "end", execute: true });
}
const DAY = 86_400_000;
// Ended today: the export window runs through day 30, so erasure may run from day 31; DS-05 (7 days) sets day 37 as the deadline.
const daysFromNow = (days: number) => new Date(Date.now() + days * DAY);
const berlin = (at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(at);

/** Every row anywhere that names a shop: tables with tenant_id and every *_tenant_id column, found in the schema itself. */
async function rowsNaming(tenantId: string) {
  const { rows: columns } = await pool.query<{ table: string; column: string }>(`SELECT table_name AS table, column_name AS column FROM information_schema.columns
    WHERE table_schema = 'public' AND (column_name = 'tenant_id' OR column_name LIKE '%\\_tenant\\_id') AND table_name <> 'shop_erasures' ORDER BY 1, 2`);
  const counts: Record<string, number> = {};
  for (const { table, column } of columns) counts[`${table}.${column}`] = (await pool.query(`SELECT count(*)::int AS n FROM "${table}" WHERE "${column}" = $1`, [tenantId])).rows[0].n;
  counts["tenants.id"] = (await pool.query("SELECT count(*)::int AS n FROM tenants WHERE id = $1", [tenantId])).rows[0].n;
  return counts;
}
const nonEmpty = (counts: Record<string, number>) => Object.keys(counts).filter(name => counts[name] > 0).sort();
// Legal's ruling with the CTO's (#210), pinned here rather than read from the module: billing records (8 years), the sign-up acceptance (ENG-277) and the tenant row.
const LEGAL_KEEP = ["billing_invoices", "billing_handoffs", "billing_webhook_events", "owner_acceptances", "subscriptions", "tenants"];
const kept = (name: string) => LEGAL_KEEP.includes(name.split(".")[0]);
/** Providers as the erasure calls them: Google objects deactivated (the pass rows marked revoked), Mailgun addresses recorded. */
function fakeProviders() {
  const removed: string[] = [];
  const providers: ErasureProviders = {
    google: async tenantId => (await pool.query("UPDATE wallet_passes SET status = 'revoked', revoked_at = now(), revoke_reason = 'closed' WHERE tenant_id = $1 AND provider = 'google' AND status <> 'revoked'", [tenantId])).rowCount ?? 0,
    googleClasses: async () => 1,
    mailgun: async address => { removed.push(address); },
  };
  return { providers, removed };
}
const erase = (tenantId: string, now: Date, execute = true, extra: { keep?: readonly string[]; providers?: ErasureProviders } = {}) =>
  shopErasure({ actorUserId: operatorId, env: process.env, tenantId, execute, now, keep: extra.keep, providers: extra.providers ?? fakeProviders().providers });
const userExists = async (id: string) => (await pool.query('SELECT count(*)::int AS n FROM "user" WHERE id = $1', [id])).rows[0].n === 1;

describe("shop erasure (ENG-166, DS-05)", () => {
  it("erases every row of the shop in every table the schema has, keeps only Loynara's records, and leaves the other shop as it was", async () => {
    const gone = await busyShop("A", "P-901");
    const other = await busyShop("B", "P-902");
    await endShop(gone);
    // A plate still bound to the shop (the end unlinks active plates; this one was linked again by hand) goes back to stock.
    await pool.query("UPDATE secure_tags SET tenant_id = $1, location_id = $2, program_id = $3, status = 'active' WHERE plate_label = $4", [gone.tenantId, gone.locationId, gone.programId, gone.plate]);
    expect([...ERASURE_KEEP].sort()).toEqual([...LEGAL_KEEP].sort());
    // A plate that moved straight from this shop to the other one: that history is the other shop's too and stays (ids only).
    await pool.query(`INSERT INTO plate_link_events (tag_id, plate_label, action, actor_user_id, old_tenant_id, old_location_id, old_program_id, new_tenant_id, new_location_id, new_program_id)
      SELECT id, plate_label, 'relink', $1, $2, $3, $4, $5, $6, $7 FROM secure_tags WHERE plate_label = $8`, [operatorId, gone.tenantId, gone.locationId, gone.programId, other.tenantId, other.locationId, other.programId, other.plate]);
    // E16 (ENG-164): both shops carry the sender details that name a person and identify the business.
    await pool.query("UPDATE tenants SET representative = 'Synthetische Inhaberin', legal_form = 'GmbH', register_court = 'Amtsgericht Kassel', register_number = 'HRB 12345', vat_id = 'DE123456789' WHERE id = ANY($1)", [[gone.tenantId, other.tenantId]]);
    const before = await rowsNaming(gone.tenantId);
    const otherBefore = await rowsNaming(other.tenantId);
    // The fixture reaches the history tables that refuse deletes, so the exemption is exercised for each of them.
    expect(nonEmpty(before)).toEqual(expect.arrayContaining(["ledger_entries.tenant_id", "program_rule_versions.tenant_id", "staff_audit_events.tenant_id", "card_security_events.tenant_id", "wallet_template_binding_events.tenant_id",
      "reward_versions.tenant_id", "redemptions.tenant_id", "wallet_message_consents.tenant_id", "programme_cancellation_events.tenant_id", "plate_link_events.old_tenant_id", "plate_link_events.new_tenant_id", "purchase_awards.tenant_id",
      "memberships.tenant_id", "membership_contacts.tenant_id", "referrals.tenant_id", "campaigns.tenant_id", "outbox_jobs.tenant_id", "apple_registrations.tenant_id", "wallet_passes.tenant_id",
      "subscriptions.tenant_id", "billing_invoices.tenant_id", "billing_handoffs.tenant_id", "billing_webhook_events.tenant_id", "billing_location_plans.tenant_id", "email_unsubscribes.tenant_id", "wallet_google_classes.tenant_id"]));

    // Review N-1: every column the fixture doesn't fill is pinned here, so a new table fails this test until it is seeded or listed.
    // Review N-1: every tenant column in the schema holds a row of this shop before the erasure.
    expect(Object.keys(before).filter(name => before[name] === 0).sort()).toEqual([]);
    const { providers, removed } = fakeProviders();
    const outcome = await erase(gone.tenantId, daysFromNow(31), true, { providers });
    expect(outcome).toMatchObject({ result: "erased", reasons: [], external: { googleCards: 1, mailgunAddresses: 1 } });
    // Only Loynara's own records still name the shop, exactly as many rows as before; everything else is gone.
    const after = await rowsNaming(gone.tenantId);
    expect(nonEmpty(after)).toEqual([...nonEmpty(before).filter(kept), "plate_link_events.old_tenant_id"].sort());
    for (const name of nonEmpty(after).filter(kept)) expect(after[name]).toBe(before[name]);
    expect(after["plate_link_events.old_tenant_id"]).toBe(1);
    await expect(pool.query("DELETE FROM plate_link_events WHERE old_tenant_id = $1", [gone.tenantId])).rejects.toThrow(/append-only/);
    expect(await rowsNaming(other.tenantId)).toEqual(otherBefore);
    // E16: the kept tenants row loses every sender detail; the other shop keeps its own.
    const senderOf = async (tenantId: string) => (await pool.query("SELECT representative, legal_form, register_court, register_number, vat_id FROM tenants WHERE id = $1", [tenantId])).rows[0];
    expect(await senderOf(gone.tenantId)).toEqual({ representative: null, legal_form: null, register_court: null, register_number: null, vat_id: null });
    expect(await senderOf(other.tenantId)).toEqual({ representative: "Synthetische Inhaberin", legal_form: "GmbH", register_court: "Amtsgericht Kassel", register_number: "HRB 12345", vat_id: "DE123456789" });
    // No location survives; its plan facts are in the record.
    expect(await db.select().from(locations).where(eq(locations.tenantId, gone.tenantId))).toEqual([]);
    // Logins: the owner's (with its session) and the cashier's are gone (a login holds one role, staff_roles_user_id_uq);
    // the operator and the other shop's logins stay.
    expect(await userExists(gone.ownerId)).toBe(false);
    expect((await pool.query('SELECT count(*)::int AS n FROM session WHERE "userId" = $1', [gone.ownerId])).rows[0].n).toBe(0);
    expect(await userExists(gone.cashierId)).toBe(false);
    expect(await userExists(operatorId)).toBe(true);
    expect(await userExists(other.ownerId)).toBe(true);
    // Mailgun's copies: only the address no other shop's card uses.
    expect(removed).toEqual([gone.email.toLowerCase()]);
    // The erasure record: the contract facts copied first, counts, provider clean-up, the confirmation's address; no customer data.
    const [record] = await db.select().from(shopErasures).where(eq(shopErasures.erasedTenantId, gone.tenantId));
    const today = berlin(new Date());
    expect(record).toMatchObject({ legalName: "Synthetic A", endDate: today, exportUntil: berlin(daysFromNow(30)), actorUserId: operatorId, rowCounts: outcome.rows,
      external: { googleCards: 1, mailgunAddresses: 1 }, confirmationName: "Synthetic owner A", confirmationSentAt: null, confirmationSendableAt: expect.any(Date) });
    expect(record.confirmationEmail).toMatch(/@example\.test$/);
    expect(record.contract).toMatchObject({ cancellation: [expect.objectContaining({ action: "end", by: `operator ${operatorId}`, newEndDate: today }), expect.objectContaining({ action: "end" })] });
    expect(record.contract).toMatchObject({ plan: { planCode: null, priceMinor: 3900, currency: "EUR", locationCount: 2, providerSubscriptionId: null } });
    expect(record.contract.locationPlans).toEqual(expect.arrayContaining([expect.objectContaining({ location: gone.locationId, priceMinor: expect.any(Number), currency: "EUR" })]));
    expect(record.contract.locationPlans).toHaveLength(2);
    for (const text of [gone.email.toLowerCase(), "Am Markt", "Bahnhof A", "Kassel", "laden-a@example.test"]) expect(JSON.stringify(record).toLowerCase()).not.toContain(text.toLowerCase());
    expect(outcome.rows).toMatchObject({ memberships: 2, "secure_tags (plates unlinked)": 1, "apple_devices (only this shop's)": 1, "card_recovery_challenges (only this shop's addresses)": 1,
      "email_deliveries (of outbox_jobs)": 1, "plate_activation_codes (of secure_tags)": 1, secure_tags: 1, "user (logins only this shop had, with sessions)": 2 });
    // Plate back in stock; the other shop's device, recovery request, delivery and NFC code stay.
    expect((await db.select().from(secureTags).where(eq(secureTags.plateLabel, gone.plate)))[0]).toMatchObject({ tenantId: null, programId: null, status: "unlinked" });
    expect((await pool.query("SELECT count(*)::int AS n FROM apple_devices WHERE device_library_identifier = ANY($1)", [[gone.device, other.device]])).rows[0].n).toBe(1);
    expect((await pool.query("SELECT email FROM card_recovery_challenges")).rows.map(row => row.email)).toEqual([other.email.toLowerCase()]);
    expect((await pool.query("SELECT count(*)::int AS n FROM email_deliveries")).rows[0].n).toBe(1);
    expect((await pool.query("SELECT count(*)::int AS n FROM plate_activation_codes")).rows[0].n).toBe(1);
    await expect(erase(gone.tenantId, daysFromNow(32))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("keeps what another shop still uses: a shared card address with its recovery request, a shared Apple device, no Mailgun removal (review R-1)", async () => {
    const a = await busyShop("A", "P-912");
    const b = await busyShop("B", "P-913");
    const [{ email: shared }] = (await pool.query("SELECT email FROM membership_contacts WHERE tenant_id = $1", [a.tenantId])).rows;
    // B's customer uses A's address, and B's pass is registered on A's device.
    await pool.query("UPDATE membership_contacts SET email = $1 WHERE tenant_id = $2", [shared, b.tenantId]);
    await pool.query("INSERT INTO apple_registrations (device_library_identifier, tenant_id, membership_id, pass_type_identifier, serial_number) VALUES ($1, $2, $3, 'pass.synthetic.test', $4)", [a.device, b.tenantId, b.cardId, randomUUID()]);
    await endShop(a);
    const { providers, removed } = fakeProviders();
    expect(await erase(a.tenantId, daysFromNow(31), true, { providers })).toMatchObject({ result: "erased", external: { mailgunAddresses: 0 } });
    expect(removed).toEqual([]);
    expect((await pool.query("SELECT count(*)::int AS n FROM card_recovery_challenges WHERE lower(email) = lower($1)", [shared])).rows[0].n).toBe(1);
    expect((await pool.query("SELECT count(*)::int AS n FROM apple_devices WHERE device_library_identifier = $1", [a.device])).rows[0].n).toBe(1);
    expect((await pool.query("SELECT count(*)::int AS n FROM membership_contacts WHERE tenant_id = $1 AND email = $2", [b.tenantId, shared])).rows[0].n).toBe(1);
  });

  it("the exemption ends with the erasure's transaction, and a Google pass added after the clean-up stops the erasure (review N-2)", async () => {
    const a = await busyShop("A", "P-914");
    await endShop(a);
    // A pass created between the provider clean-up and the transaction (here by the Mailgun step) is caught inside it.
    const late: ErasureProviders = { ...fakeProviders().providers, mailgun: async () => {
      await pool.query("INSERT INTO wallet_passes (tenant_id, membership_id, provider, provider_object_id, status) VALUES ($1, $2, 'google', $3, 'created')", [a.tenantId, a.cardId, `synthetic.loynara_${randomUUID()}`]);
    } };
    await expect(erase(a.tenantId, daysFromNow(31), true, { providers: late })).rejects.toMatchObject({ code: "EXTERNAL_PENDING" });
    expect(await db.select().from(shopErasures)).toEqual([]);
    expect(await erase(a.tenantId, daysFromNow(31))).toMatchObject({ result: "erased" });
    // Every pooled connection, the erasure's included, is asked at once: none still carries the setting.
    const settings = await Promise.all(Array.from({ length: 30 }, () => pool.query("SELECT current_setting('loynara.erasure', true) AS value, pg_sleep(0.05)")));
    expect(settings.map(result => result.rows[0].value ?? "")).toEqual(Array(30).fill(""));
  });

  it("may run once the export window is over, lists the shop with its DS-05 deadline, and shows a dry run that deletes nothing", async () => {
    const shop = await busyShop("A", "P-903");
    await endShop(shop);
    const before = await rowsNaming(shop.tenantId);
    expect(await erase(shop.tenantId, daysFromNow(30))).toMatchObject({ result: "blocked", reasons: ["EXPORT_WINDOW_OPEN"], exportUntil: berlin(daysFromNow(30)), deadline: berlin(daysFromNow(37)) });
    const dry = await erase(shop.tenantId, daysFromNow(31), false);
    expect(dry).toMatchObject({ result: "would_erase", reasons: [], rows: { memberships: 2, ledger_entries: expect.any(Number), "user (logins only this shop had, with sessions)": 2 } });
    expect(await rowsNaming(shop.tenantId)).toEqual(before);
    expect((await dueShopErasures(daysFromNow(30))).due).toEqual([]);
    expect((await dueShopErasures(daysFromNow(31))).due).toEqual([expect.objectContaining({ tenantId: shop.tenantId, deadline: berlin(daysFromNow(37)), overdue: false, billing: false })]);
    expect((await dueShopErasures(daysFromNow(38))).due).toEqual([expect.objectContaining({ overdue: true })]);
  });

  it("refuses while a programme runs, while any Stripe subscription that hasn't ended or an open checkout exists, and for a non-operator", async () => {
    const shop = await busyShop("A", "P-904");
    expect(await erase(shop.tenantId, daysFromNow(400))).toMatchObject({ result: "blocked", reasons: ["PROGRAMME_RUNNING"] });
    await endShop(shop);
    for (const status of ["active", "past_due", "suspended", "pending_checkout"]) {
      await db.update(subscriptions).set({ provider: "stripe", status, providerSubscriptionId: "sub_test_erasure" }).where(eq(subscriptions.tenantId, shop.tenantId));
      expect(await erase(shop.tenantId, daysFromNow(400))).toMatchObject({ result: "blocked", reasons: ["STRIPE_SUBSCRIPTION_RUNNING"] });
    }
    // Listed all the same once past the export window, so the operator sees it must be ended in Stripe.
    expect((await dueShopErasures(daysFromNow(400))).due).toEqual([expect.objectContaining({ tenantId: shop.tenantId, billing: true, overdue: true })]);
    await db.update(subscriptions).set({ status: "cancelled" }).where(eq(subscriptions.tenantId, shop.tenantId));
    await pool.query("INSERT INTO billing_handoffs (tenant_id, provider, status, currency, amount_minor) VALUES ($1, 'stripe', 'pending', 'EUR', 4900)", [shop.tenantId]);
    expect(await erase(shop.tenantId, daysFromNow(400))).toMatchObject({ result: "blocked", reasons: ["STRIPE_SUBSCRIPTION_RUNNING"] });
    await pool.query("UPDATE billing_handoffs SET status = 'expired' WHERE tenant_id = $1", [shop.tenantId]);
    await expect(shopErasure({ actorUserId: shop.ownerId, env: process.env, tenantId: shop.tenantId, execute: true, now: daysFromNow(400) })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await erase(shop.tenantId, daysFromNow(400))).toMatchObject({ result: "erased" });
  });

  it("does the provider clean-up first: a Google object it can't revoke stops the erasure before anything is deleted", async () => {
    const shop = await busyShop("A", "P-909");
    await endShop(shop);
    const before = await rowsNaming(shop.tenantId);
    let tries = 0;
    const providers: ErasureProviders = { google: async () => { tries += 1; return 0; }, mailgun: async () => {} };
    await expect(erase(shop.tenantId, daysFromNow(31), true, { providers })).rejects.toMatchObject({ code: "EXTERNAL_PENDING" });
    expect(await rowsNaming(shop.tenantId)).toEqual(before);
    expect(await db.select().from(shopErasures)).toEqual([]);
    // Mailgun failing three times stops it too; one failure is retried.
    let calls = 0;
    const flaky: ErasureProviders = { ...fakeProviders().providers, mailgun: async () => { calls += 1; if (calls === 1) throw new Error("synthetic 503"); } };
    expect(await erase(shop.tenantId, daysFromNow(31), true, { providers: flaky })).toMatchObject({ result: "erased" });
    expect(calls).toBe(2);
    expect(tries).toBe(1);
  });

  it("holds the erasure and its confirmation until Google has taken the overwrite of the shop's class, and a rerun finishes it (Legal)", async () => {
    const shop = await busyShop("A", "P-911");
    await endShop(shop);
    const classId = `3388000000023201754.program_${shop.programId}`;
    const google = googleFixture();
    try {
      await withEnv(google.env, async () => {
        const api = fakeGoogleApi();
        api.classes.set(classId, { id: classId, issuerName: "Shop A", programName: "Karte A", reviewStatus: "approved" });
        const providers: ErasureProviders = { ...fakeProviders().providers, googleClasses: tenantId => overwriteGoogleClasses(tenantId, process.env, api.fetcher) };
        const before = await rowsNaming(shop.tenantId);
        await expect(erase(shop.tenantId, daysFromNow(31), true, { providers })).rejects.toMatchObject({ code: "EXTERNAL_PENDING" });
        // Sent to Google, under its review: nothing erased, no record, so no confirmation is due.
        expect(api.classes.get(classId)).toMatchObject({ issuerName: "Programm beendet", reviewStatus: "UNDER_REVIEW" });
        expect((await rowsNaming(shop.tenantId))["wallet_google_classes.tenant_id"]).toBe(before["wallet_google_classes.tenant_id"]);
        expect(await db.select().from(shopErasures)).toEqual([]);
        expect((await dueShopErasures(daysFromNow(31))).confirmations).toEqual([]);

        api.classes.set(classId, { ...api.classes.get(classId), reviewStatus: "approved" });
        expect(await erase(shop.tenantId, daysFromNow(31), true, { providers })).toMatchObject({ result: "erased", external: { googleClasses: 1 } });
        expect((await dueShopErasures(daysFromNow(31))).confirmations).toEqual([expect.objectContaining({ tenantId: shop.tenantId })]);
      });
    } finally { google.cleanup(); }
  });

  it("keeps the history tables append-only outside an erasure, and inside one for any other shop", async () => {
    const a = await busyShop("A", "P-905");
    const b = await busyShop("B", "P-906");
    await expect(pool.query("DELETE FROM ledger_entries WHERE tenant_id = $1", [b.tenantId])).rejects.toThrow(/append-only/);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('loynara.erasure', $1, true)", [a.tenantId]);
      await expect(client.query("DELETE FROM redemptions WHERE tenant_id = $1", [b.tenantId])).rejects.toThrow(/append-only/);
      await client.query("ROLLBACK");
      // A plate's history row that also names another shop is refused inside A's erasure too.
      await client.query("BEGIN");
      await client.query(`INSERT INTO plate_link_events (tag_id, plate_label, action, actor_user_id, old_tenant_id, old_location_id, old_program_id, new_tenant_id, new_location_id, new_program_id)
        SELECT id, plate_label, 'relink', $1, $2, $3, $4, $5, $6, $7 FROM secure_tags WHERE plate_label = $8`, [operatorId, a.tenantId, a.locationId, a.programId, b.tenantId, b.locationId, b.programId, b.plate]);
      await client.query("SELECT set_config('loynara.erasure', $1, true)", [a.tenantId]);
      await expect(client.query("DELETE FROM plate_link_events WHERE action = 'relink'")).rejects.toThrow(/append-only/);
      await client.query("ROLLBACK");
      await client.query("BEGIN");
      await client.query("SELECT set_config('loynara.erasure', $1, true)", [a.tenantId]);
      await expect(client.query("UPDATE ledger_entries SET delta = delta WHERE tenant_id = $1", [a.tenantId])).rejects.toThrow(/append-only/);
      await client.query("ROLLBACK");
      // The setting is transaction-local: the next transaction on the same connection is guarded again.
      await expect(client.query("DELETE FROM ledger_entries WHERE tenant_id = $1", [a.tenantId])).rejects.toThrow(/append-only/);
    } finally { client.release(); }
  });

  it("the erasure record is append-only; the confirmation's sending is stamped once", async () => {
    const shop = await busyShop("A", "P-910");
    await endShop(shop);
    await erase(shop.tenantId, daysFromNow(31));
    expect((await dueShopErasures(daysFromNow(31))).confirmations).toEqual([{ tenantId: shop.tenantId, name: "Synthetic A" }]);
    await expect(pool.query("UPDATE shop_erasures SET legal_name = 'x'")).rejects.toThrow(/append-only/);
    await expect(pool.query("DELETE FROM shop_erasures")).rejects.toThrow(/append-only/);
    expect(await recordErasureConfirmation({ actorUserId: operatorId, env: process.env, tenantId: shop.tenantId })).toMatchObject({ tenantId: shop.tenantId });
    await expect(recordErasureConfirmation({ actorUserId: operatorId, env: process.env, tenantId: shop.tenantId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(pool.query("UPDATE shop_erasures SET confirmation_sent_at = now()")).rejects.toThrow(/append-only/);
    expect((await dueShopErasures(daysFromNow(31))).confirmations).toEqual([]);
  });

  it("after a restore, re-applies every erasure, also one the restored backup has no record of, and is idempotent", async () => {
    const restored = await busyShop("A", "P-911");
    await endShop(restored);
    const ownerId = restored.ownerId;
    // As exported from the live database before the restore: the shop was erased there after this backup was taken.
    const exported = [{ id: randomUUID(), erasedTenantId: restored.tenantId, legalName: "Synthetic A", endDate: berlin(new Date()), exportUntil: berlin(daysFromNow(30)), actorUserId: operatorId,
      contract: { cancellation: [] }, rowCounts: { memberships: 2 }, external: { googleCards: 0, mailgunAddresses: 0 }, confirmationName: null, confirmationEmail: null,
      erasedAt: daysFromNow(31), confirmationSendableAt: daysFromNow(31), confirmationSentAt: null }];
    const applied = await reapplyErasures(exported);
    expect(applied).toEqual([expect.objectContaining({ tenantId: restored.tenantId, rows: expect.objectContaining({ memberships: 2 }) })]);
    expect(nonEmpty(await rowsNaming(restored.tenantId)).every(kept)).toBe(true);
    expect(await userExists(ownerId)).toBe(false);
    expect(await db.select().from(shopErasures)).toHaveLength(1);
    expect(await reapplyErasures(exported)).toEqual([]);
  });

  it("keep-list: a kept table keeps the rows it references, and an incomplete list is refused before anything is deleted", async () => {
    const shop = await busyShop("A", "P-907");
    await endShop(shop);
    await expect(erase(shop.tenantId, daysFromNow(31), true, { keep: ["billing_invoices"] })).rejects.toMatchObject({ code: "ERASURE_KEEP_INCOMPLETE", message: expect.stringContaining("billing_handoffs") });
    expect((await rowsNaming(shop.tenantId))["memberships.tenant_id"]).toBe(2);
    expect(await db.select().from(shopErasures)).toEqual([]);
  });

  it("takes the DS-05 period from SHOP_ERASURE_DELAY_DAYS: 7 by default, longer when set, never shorter", async () => {
    expect(erasureDelayDays({})).toBe(7);
    expect(erasureDelayDays({ SHOP_ERASURE_DELAY_DAYS: "30" })).toBe(30);
    for (const value of ["6", "0", "-1", "7.5", "seven", "99999"]) expect(erasureDelayDays({ SHOP_ERASURE_DELAY_DAYS: value })).toBeNull();
    const shop = await busyShop("A", "P-908");
    await endShop(shop);
    process.env.SHOP_ERASURE_DELAY_DAYS = "14";
    expect(await erase(shop.tenantId, daysFromNow(31), false)).toMatchObject({ deadline: berlin(daysFromNow(44)) });
    process.env.SHOP_ERASURE_DELAY_DAYS = "3";
    await expect(erase(shop.tenantId, daysFromNow(31), false)).rejects.toMatchObject({ code: "ERASURE_CONFIG" });
  });
});
