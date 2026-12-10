import { sql } from "drizzle-orm";
import type { HappyHourWindow } from "@/lib/happy-hour";
import {
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const tenants = pgTable("tenants", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 180 }).notNull(),
  slug: varchar("slug", { length: 100 }).notNull().unique(),
  currency: varchar("currency", { length: 3 }).notNull().default("EUR"),
  locale: varchar("locale", { length: 5 }).notNull().default("de"),
  /** Monday report email to the owners (lib/weekly-owner-report). On unless an owner switches it off. */
  weeklyReportEnabled: boolean("weekly_report_enabled").notNull().default(true),
  /** Guest first names for a shop on a paper contract (Legal, 10 Dec: the operator's switch once the AVV Fassung with the
   *  first name is in the contract register). An online acceptance of that Fassung turns names on without it (lib/guest-name). */
  guestNamesEnabled: boolean("guest_names_enabled").notNull().default(false),
  // Sender details of the business (Legal, 19 Oct: per tenant, the same under every location's mail): the representative
  // is required before anything promotional is sent; legal form, register entry and VAT ID are optional.
  representative: varchar("representative", { length: 120 }),
  legalForm: varchar("legal_form", { length: 40 }),
  registerCourt: varchar("register_court", { length: 120 }),
  registerNumber: varchar("register_number", { length: 40 }),
  vatId: varchar("vat_id", { length: 14 }),
  createdAt: createdAt(),
});

export const locations = pgTable("locations", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  name: varchar("name", { length: 180 }).notNull(),
  city: varchar("city", { length: 120 }).notNull(),
  // Sender details under every marketing mail (Legal's footer), per location: street, postal code and a contact (contact
  // email or phone) are required before anything promotional is sent. The business's own details are on tenants.
  street: varchar("street", { length: 180 }),
  postalCode: varchar("postal_code", { length: 5 }),
  contactPhone: varchar("contact_phone", { length: 30 }),
  country: varchar("country", { length: 2 }).notNull(),
  timezone: varchar("timezone", { length: 80 }).notNull(),
  contactEmail: varchar("contact_email", { length: 320 }),
  brandColor: varchar("brand_color", { length: 7 }).notNull().default("#264C45"),
  logoData: text("logo_data"),
  latitude: doublePrecision("latitude"),
  longitude: doublePrecision("longitude"),
  // ENG-323: a point from Google's Places may be kept 30 days from its fetch, the place id for good (Google's EEA terms).
  // Null fetched-at means the point is the owner's or the operator's own and has no limit.
  googlePlaceId: text("google_place_id"),
  placeLocationFetchedAt: timestamp("place_location_fetched_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  unique("locations_tenant_id_id_uq").on(t.tenantId, t.id),
  // "x between a and b" is NULL, not false, for a NULL x, and a CHECK only rejects false: both sides are spelled out.
  check("location_coordinates_valid", sql`(${t.latitude} is null and ${t.longitude} is null) or (${t.latitude} is not null and ${t.longitude} is not null and ${t.latitude} between -90 and 90 and ${t.longitude} between -180 and 180)`),
]);

export const staffRoles = pgTable("staff_roles", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  userId: text("user_id").notNull(),
  role: varchar("role", { length: 12 }).notNull(),
  locationId: uuid("location_id"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.userId] }),
  unique("staff_roles_user_id_uq").on(t.userId),
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  check("staff_role_valid", sql`${t.role} in ('owner','manager','cashier')`),
]);

/** Staff invitations from an owner, and owner invitations from the operator for a shop it created (role owner, ENG-047). */
export const staffInvites = pgTable("staff_invites", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  locationId: uuid("location_id").notNull(),
  invitedEmail: varchar("invited_email", { length: 320 }).notNull(),
  role: varchar("role", { length: 12 }).notNull(),
  tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
  invitedByUserId: text("invited_by_user_id").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  check("staff_invite_role_valid", sql`${t.role} in ('owner','manager','cashier')`),
]);

export const staffAuditEvents = pgTable("staff_audit_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  action: varchar("action", { length: 24 }).notNull(),
  actorUserId: text("actor_user_id").notNull(),
  subjectUserId: text("subject_user_id"),
  inviteId: uuid("invite_id"),
  locationId: uuid("location_id"),
  role: varchar("role", { length: 12 }).notNull(),
  createdAt: createdAt(),
}, (t) => [
  index("staff_audit_tenant_time_idx").on(t.tenantId, t.createdAt),
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  check("staff_audit_action_valid", sql`${t.action} in ('invite_created','invite_accepted','access_revoked')`),
  check("staff_audit_role_valid", sql`${t.role} in ('owner','manager','cashier')`),
]);

export const programs = pgTable("programs", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  locationId: uuid("location_id").notNull(),
  slug: varchar("slug", { length: 120 }).notNull().unique(),
  name: varchar("name", { length: 180 }).notNull(),
  type: varchar("type", { length: 8 }).notNull(),
  status: varchar("status", { length: 10 }).notNull().default("active"),
  earningMode: varchar("earning_mode", { length: 8 }).notNull().default("manual"),
  tapMode: varchar("tap_mode", { length: 20 }).notNull().default("disabled"),
  tapCooldownSeconds: integer("tap_cooldown_seconds"),
  // Retain the legacy physical column name; rates are per EUR or MAD major unit.
  pointsPerCurrencyUnit: integer("points_per_euro").notNull().default(1),
  rulesText: text("rules_text").notNull(),
  // Extra stamps or points booked once, with a card's first staff-confirmed award. 0 = off.
  welcomeBonus: integer("welcome_bonus").notNull().default(0),
  // ENG-207: when the Startbonus is given: with the first confirmed booking (today) or at sign-up, never both. Read only
  // while HEAD_START_ENABLED is on; the sign-up amount is capped again at grant time (lib/loyalty headStartCap).
  welcomeBonusAt: varchar("welcome_bonus_at", { length: 12 }).notNull().default("first_award"),
  // Short plain-text news on the customer card; empty = hidden.
  cardNews: varchar("card_news", { length: 140 }).notNull().default(""),
  // The shop's Google review link, shown on the card after the third visit; never tied to a reward.
  reviewUrl: varchar("review_url", { length: 500 }),
  // Happy hour: weekly windows (lib/happy-hour) in the location's timezone with doubled purchase points. Off by default.
  happyHourEnabled: boolean("happy_hour_enabled").notNull().default(false),
  happyHourWindows: jsonb("happy_hour_windows").$type<HappyHourWindow[]>().notNull().default(sql`'[]'::jsonb`),
  // Win-back (lib/winback): a card back between day N and N + 14 after its last confirmed stamp gets this bonus with its
  // next confirmed award (0 = none; stamps 0 or 1, points up to a quarter of the cheapest reward, checked by the app). Off by default.
  winbackEnabled: boolean("winback_enabled").notNull().default(false),
  winbackDays: integer("winback_days").notNull().default(30),
  winbackBonus: integer("winback_bonus").notNull().default(1),
  // "Fast geschafft" (ENG-045): one Wallet reminder per reward cycle when a card is close to its next reward. Off by default.
  almostEnabled: boolean("almost_enabled").notNull().default(false),
  // Birthday bonus (ENG-049): booked with a confirmed award in the card's birthday week, once a year. Off by default.
  birthdayEnabled: boolean("birthday_enabled").notNull().default(false),
  birthdayBonus: integer("birthday_bonus").notNull().default(1),
  // Last day (Berlin calendar day) the programme works; the worker ends it after that day. Null = no cancellation.
  cancellationEndDate: date("cancellation_end_date"),
  // Points expiry (ENG-051): points expire this many months after they were earned, oldest first. Null = off. Only points
  // earned since `pointsExpirySince` (when the owner last switched it on or changed it) can expire; older points never do.
  pointsExpiryMonths: integer("points_expiry_months"),
  pointsExpirySince: timestamp("points_expiry_since", { withTimezone: true }),
  // Monthly challenge (ENG-052): this many cashier-confirmed visit days in a calendar month (location time) book the bonus
  // once that month. Null = off.
  challengeVisits: integer("challenge_visits"),
  challengeBonus: integer("challenge_bonus").notNull().default(0),
  // ENG-065: a change to a running challenge waits for the next calendar month (this month keeps the terms the card shows).
  // From `challengeNextFrom` (a 1st, location time) these apply, with no job: next visits null = switched off from then.
  challengeNextFrom: date("challenge_next_from"),
  challengeNextVisits: integer("challenge_next_visits"),
  challengeNextBonus: integer("challenge_next_bonus"),
  // Customer levels (ENG-053): Bronze from the first visit, Silber and Gold from these visit days in the last 90 days. A perk
  // is a text the cashier honours, never a booking. Off by default.
  levelsEnabled: boolean("levels_enabled").notNull().default(false),
  // No defaults (Product 22 Oct): the owner picks both when switching levels on; barbers and pizzerias need different ones.
  levelSilverVisits: integer("level_silver_visits"),
  levelGoldVisits: integer("level_gold_visits"),
  levelBronzePerk: varchar("level_bronze_perk", { length: 60 }).notNull().default(""),
  levelSilverPerk: varchar("level_silver_perk", { length: 60 }).notNull().default(""),
  levelGoldPerk: varchar("level_gold_perk", { length: 60 }).notNull().default(""),
  // ENG-070: the owner's average spend per visit in minor units, for the estimated spend of visits without a purchase
  // amount (stamp and manual points). Null = not entered: the results show visits only.
  averageVisitSpendMinor: integer("average_visit_spend_minor"),
  // Set only by the operator (scripts/operator-programme.ts schedule). Until then the end date is provisional and nothing ends.
  // When the owner first asked (kept on repeats); the operator page shows how old the request is.
  cancellationRequestedAt: timestamp("cancellation_requested_at", { withTimezone: true }),
  cancellationConfirmedAt: timestamp("cancellation_confirmed_at", { withTimezone: true }),
  effectiveAt: timestamp("effective_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: createdAt(),
}, (t) => [
  unique("programs_tenant_id_id_uq").on(t.tenantId, t.id),
  uniqueIndex("programs_one_active_per_location_uq").on(t.locationId).where(sql`${t.status} = 'active'`),
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  check("program_type_valid", sql`${t.type} in ('stamp','points')`),
  check("program_status_valid", sql`${t.status} in ('active','archived','ended')`),
  check("program_earning_mode_valid", sql`${t.earningMode} in ('manual','purchase')`),
  check("program_tap_mode_valid", sql`${t.tapMode} in ('disabled','automatic_fixed','staff_confirmed')`),
  check("program_tap_cooldown_valid", sql`${t.tapCooldownSeconds} is null or ${t.tapCooldownSeconds} between 1 and 86400`),
  check("program_points_positive", sql`${t.pointsPerCurrencyUnit} between 1 and 1000`),
  check("program_happy_hour_valid", sql`jsonb_typeof(${t.happyHourWindows}) = 'array' and jsonb_array_length(${t.happyHourWindows}) <= 3 and (not ${t.happyHourEnabled} or jsonb_array_length(${t.happyHourWindows}) > 0)`),
  check("program_points_expiry_valid", sql`(${t.pointsExpiryMonths} is null) = (${t.pointsExpirySince} is null) and (${t.pointsExpiryMonths} is null or (${t.pointsExpiryMonths} in (24,36) and ${t.type} = 'points'))`),
  check("program_challenge_next_valid", sql`(${t.challengeNextFrom} is null and ${t.challengeNextVisits} is null and ${t.challengeNextBonus} is null) or (${t.challengeNextFrom} is not null and extract(day from ${t.challengeNextFrom}) = 1 and ((${t.challengeNextVisits} is null and ${t.challengeNextBonus} is null) or (${t.challengeNextVisits} between 2 and 10 and ${t.challengeNextBonus} between 1 and (case when ${t.type} = 'stamp' then 3 else 25000 end))))`),
  check("program_average_visit_spend_valid", sql`${t.averageVisitSpendMinor} is null or ${t.averageVisitSpendMinor} between 1 and 100000`),
  check("program_challenge_valid", sql`${t.challengeVisits} is null or (${t.challengeVisits} between 2 and 10 and ${t.challengeBonus} between 1 and (case when ${t.type} = 'stamp' then 3 else 25000 end))`),
  check("program_levels_valid", sql`(not ${t.levelsEnabled} or (${t.levelSilverVisits} is not null and ${t.levelGoldVisits} is not null)) and (${t.levelSilverVisits} is null or ${t.levelSilverVisits} between 2 and 50) and (${t.levelGoldVisits} is null or (${t.levelGoldVisits} <= 90 and (${t.levelSilverVisits} is null or ${t.levelGoldVisits} > ${t.levelSilverVisits})))`),
  check("program_welcome_bonus_valid", sql`${t.welcomeBonus} between 0 and (case when ${t.type} = 'stamp' then 3 else 50 end)`),
  check("program_welcome_bonus_at_valid", sql`${t.welcomeBonusAt} in ('first_award','enrollment')`),
  check("program_birthday_bonus_valid", sql`${t.birthdayBonus} between 0 and (case when ${t.type} = 'stamp' then 1 else 10000 end)`),
  check("program_winback_valid", sql`${t.winbackDays} between 14 and 90 and ${t.winbackBonus} between 0 and (case when ${t.type} = 'stamp' then 1 else 10000 end)`),
]);

export const programRuleVersions = pgTable("program_rule_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  programId: uuid("program_id").notNull(),
  version: integer("version").notNull(),
  name: varchar("name", { length: 180 }).notNull(),
  type: varchar("type", { length: 8 }).notNull(),
  rulesText: text("rules_text").notNull(),
  earningMode: varchar("earning_mode", { length: 8 }).notNull(),
  pointsPerCurrencyUnit: integer("points_per_currency_unit").notNull(),
  // ENG-100: the points expiry that applies with this version (null = off), kept as Legal's proof of what applied when.
  pointsExpiryMonths: integer("points_expiry_months"),
  pointsExpirySince: timestamp("points_expiry_since", { withTimezone: true }),
  effectiveAt: timestamp("effective_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: createdAt(),
}, (t) => [
  unique("program_rule_versions_tenant_id_id_uq").on(t.tenantId, t.id),
  unique("program_rule_versions_number_uq").on(t.programId, t.version),
  foreignKey({ columns: [t.tenantId, t.programId], foreignColumns: [programs.tenantId, programs.id] }),
  check("program_rule_version_type_valid", sql`${t.type} in ('stamp','points')`),
  check("program_rule_version_earning_mode_valid", sql`${t.earningMode} in ('manual','purchase')`),
  check("program_rule_version_points_valid", sql`${t.pointsPerCurrencyUnit} between 1 and 1000`),
]);

export const rewards = pgTable("rewards", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  programId: uuid("program_id").notNull(),
  active: boolean("active").notNull().default(true),
  // ENG-100: an archive takes effect four weeks after saving and the reward stays redeemable until then. Null = not ending.
  endsAt: timestamp("ends_at", { withTimezone: true }),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: createdAt(),
}, (t) => [
  unique("rewards_tenant_id_id_uq").on(t.tenantId, t.id),
  foreignKey({ columns: [t.tenantId, t.programId], foreignColumns: [programs.tenantId, programs.id] }),
  check("reward_sort_order_nonnegative", sql`${t.sortOrder} >= 0`),
]);

export const rewardVersions = pgTable("reward_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  rewardId: uuid("reward_id").notNull(),
  version: integer("version").notNull(),
  title: varchar("title", { length: 180 }).notNull(),
  cost: integer("cost").notNull(),
  termsText: text("terms_text").notNull().default(""),
  effectiveAt: timestamp("effective_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: createdAt(),
}, (t) => [
  unique("reward_versions_tenant_id_id_uq").on(t.tenantId, t.id),
  unique("reward_versions_number_uq").on(t.rewardId, t.version),
  foreignKey({ columns: [t.tenantId, t.rewardId], foreignColumns: [rewards.tenantId, rewards.id] }),
  check("reward_cost_positive", sql`${t.cost} > 0`),
]);

export const memberships = pgTable("memberships", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  programId: uuid("program_id").notNull(),
  scanCode: varchar("scan_code", { length: 64 }).notNull().unique(),
  cardToken: varchar("card_token", { length: 100 }).notNull().unique(),
  balance: integer("balance").notNull().default(0),
  // Short random locator for manual counter lookup, displayed as "K-7QX2MA" (lib/card-locator). Six characters from a
  // 31-symbol alphabet without I, L, O, 0 or 1. Assigned by a database trigger (0019) when an insert leaves it empty;
  // unique per tenant, immutable, not sequential. It finds a card for authenticated staff and is never a credential.
  cardLocator: varchar("card_locator", { length: 6 }).notNull().default(""),
  // Optional first name the guest gives on the card after the first stamp (founder, 10 Dec 2026); shown to the guest and to
  // this shop's staff, never to another shop, and only while the shop's names are on (lib/guest-name.ts). Cleared at card
  // closure and when the shop's names go off; erased with the shop.
  firstName: varchar("first_name", { length: 40 }),
  // When the guest answered the one-time question (saved or „Später“), so it is not asked again; with a save, the consent time.
  nameAskedAt: timestamp("name_asked_at", { withTimezone: true }),
  // The version of the line under the field the guest saw when saving (Legal, 10 Dec: the consent record).
  nameTextVersion: varchar("name_text_version", { length: 32 }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  unique("memberships_tenant_id_id_uq").on(t.tenantId, t.id),
  unique("memberships_card_locator_uq").on(t.tenantId, t.cardLocator),
  check("membership_card_locator_valid", sql`${t.cardLocator} ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$'`),
  foreignKey({ columns: [t.tenantId, t.programId], foreignColumns: [programs.tenantId, programs.id] }),
  check("membership_balance_nonnegative", sql`${t.balance} >= 0`),
  check("membership_first_name_valid", sql`${t.firstName} IS NULL OR (${t.firstName} = btrim(${t.firstName}) AND char_length(${t.firstName}) BETWEEN 1 AND 40)`),
]);

export const membershipContacts = pgTable("membership_contacts", {
  tenantId: uuid("tenant_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  email: varchar("email", { length: 320 }),
  emailVerified: boolean("email_verified").notNull().default(false),
  recoveryTokenHash: varchar("recovery_token_hash", { length: 128 }),
  createdAt: createdAt(),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.membershipId] }),
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
]);

export const contactVerificationChallenges = pgTable("contact_verification_challenges", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  email: varchar("email", { length: 320 }).notNull(),
  tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
  // The link also confirms the marketing consent (double opt-in); the grant is written only when it is clicked.
  marketing: boolean("marketing").notNull().default(false),
  // The consent text version the guest ticked (email-consent-text.ts); the click writes it into the consent event.
  noticeVersion: varchar("notice_version", { length: 32 }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  index("contact_challenge_membership_idx").on(t.tenantId, t.membershipId, t.createdAt),
]);

export const cardRecoveryChallenges = pgTable("card_recovery_challenges", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: varchar("email", { length: 320 }).notNull(),
  tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [index("card_recovery_email_idx").on(t.email, t.createdAt)]);

export const cardSecurityEvents = pgTable("card_security_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  action: varchar("action", { length: 32 }).notNull(),
  // Set for staff-initiated actions (0019); customer self-service rows leave these empty.
  actorUserId: text("actor_user_id"),
  reason: varchar("reason", { length: 240 }),
  // How the merchant satisfied themselves that the person belongs to the card. Never proof that Loynara verified anyone.
  verificationMethod: varchar("verification_method", { length: 24 }),
  // Client-chosen key so a retried staff request after an unclear network result is applied once.
  idempotencyKey: varchar("idempotency_key", { length: 100 }),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  index("card_security_membership_idx").on(t.tenantId, t.membershipId, t.createdAt),
  uniqueIndex("card_security_idempotency_uq").on(t.tenantId, t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
  check("card_security_verification_valid", sql`${t.verificationMethod} is null or ${t.verificationMethod} in ('card_link','stored_contact','other_check')`),
]);

export const consentEvents = pgTable("consent_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  channel: varchar("channel", { length: 12 }).notNull(),
  purpose: varchar("purpose", { length: 24 }).notNull(),
  granted: boolean("granted").notNull(),
  noticeVersion: varchar("notice_version", { length: 32 }).notNull(),
  source: varchar("source", { length: 32 }).notNull(),
  // The newest event is the current choice. now() is the transaction's start, so a withdrawal that started first but
  // got the card lock after a grant would sort before it; clock_timestamp() is taken when the row is written.
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  index("consent_membership_idx").on(t.tenantId, t.membershipId, t.createdAt),
]);

export const ledgerEntries = pgTable("ledger_entries", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  locationId: uuid("location_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  delta: integer("delta").notNull(),
  kind: varchar("kind", { length: 12 }).notNull(),
  source: varchar("source", { length: 24 }).notNull().default("staff_online"),
  actorUserId: text("actor_user_id"),
  requestId: uuid("request_id").notNull(),
  idempotencyKey: varchar("idempotency_key", { length: 100 }).notNull(),
  deviceAt: timestamp("device_at", { withTimezone: true }),
  reason: varchar("reason", { length: 240 }),
  reversalOfId: uuid("reversal_of_id"),
  createdAt: createdAt(),
}, (t) => [
  unique("ledger_tenant_id_id_uq").on(t.tenantId, t.id),
  unique("ledger_idempotency_uq").on(t.tenantId, t.idempotencyKey),
  uniqueIndex("ledger_single_reversal_uq").on(t.reversalOfId).where(sql`${t.reversalOfId} is not null`),
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  foreignKey({ columns: [t.tenantId, t.reversalOfId], foreignColumns: [t.tenantId, t.id] }),
  index("ledger_member_time_idx").on(t.membershipId, t.createdAt),
  check("ledger_delta_nonzero", sql`${t.delta} <> 0`),
  check("ledger_kind_valid", sql`${t.kind} in ('award','redeem','reversal','expiry')`),
  // Awards add, redemptions and expiries subtract, and only a reversal points at the entry it undoes.
  check("ledger_kind_sign_valid", sql`(${t.kind} = 'award' and ${t.delta} > 0) or (${t.kind} in ('redeem','expiry') and ${t.delta} < 0) or ${t.kind} = 'reversal'`),
  check("ledger_expiry_source_valid", sql`(${t.kind} = 'expiry') = (${t.source} = 'expiry')`),
  check("ledger_reversal_link_valid", sql`(${t.kind} = 'reversal') = (${t.reversalOfId} is not null)`),
  check("ledger_source_valid", sql`${t.source} in ('staff_online','staff_offline','staff_correction','synthetic_seed','legacy_unclassified','referral_bonus','nfc_tap','welcome_bonus','happy_hour','winback_bonus','birthday_bonus','expiry','challenge_bonus','head_start')`),
  // No person books these: the automatic tap, the expiry job and the Startbonus at sign-up (ENG-207).
  check("ledger_nfc_actor_valid", sql`(${t.source} in ('nfc_tap','expiry','head_start') and ${t.actorUserId} is null) or (${t.source} not in ('nfc_tap','expiry','head_start') and ${t.actorUserId} is not null)`),
]);

export const secureTags = pgTable("secure_tags", {
  id: uuid("id").primaryKey().defaultRandom(),
  publicRef: varchar("public_ref", { length: 32 }).notNull().unique(),
  // Null while the tag is an unlinked plate (status 'unlinked'); a plate's binding is changed only by the operator.
  tenantId: uuid("tenant_id"),
  locationId: uuid("location_id"),
  programId: uuid("program_id"),
  /** Printed plate name (e.g. P-007); only plates have one. */
  plateLabel: varchar("plate_label", { length: 16 }).unique(),
  uid: varchar("uid", { length: 14 }).notNull(),
  keyRef: varchar("key_ref", { length: 160 }).notNull(),
  configVersion: integer("config_version").notNull(),
  lastCounter: integer("last_counter").notNull().default(0),
  status: varchar("status", { length: 12 }).notNull().default("provisioned"),
  replacesTagId: uuid("replaces_tag_id"),
  provisionedAt: timestamp("provisioned_at", { withTimezone: true }),
  activatedAt: timestamp("activated_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  foreignKey({ columns: [t.tenantId, t.programId], foreignColumns: [programs.tenantId, programs.id] }),
  // One live tag per chip. A revoked or replaced row keeps its history, and the same chip can be registered again.
  uniqueIndex("secure_tag_uid_live_uq").on(t.uid).where(sql`${t.status} in ('provisioned','active','unlinked')`),
  check("secure_tag_status_valid", sql`${t.status} in ('provisioned','active','revoked','replaced','unlinked')`),
  // Bound to a whole shop, or to none: an unlinked plate, or a plate revoked while unlinked.
  check("secure_tag_binding_valid", sql`(${t.tenantId} is not null and ${t.locationId} is not null and ${t.programId} is not null and ${t.status} <> 'unlinked') or (${t.tenantId} is null and ${t.locationId} is null and ${t.programId} is null and ${t.plateLabel} is not null and ${t.status} in ('unlinked','revoked'))`),
  check("secure_tag_plate_label_valid", sql`${t.plateLabel} ~ '^[A-Z]{1,4}-[0-9]{1,6}$'`),
  check("secure_tag_counter_valid", sql`${t.lastCounter} between 0 and 16777215`),
  check("secure_tag_version_valid", sql`${t.configVersion} > 0`),
]);

/** Append-only record of every operator link, unlink and relink of a plate (trigger in migration 0026). */
export const plateLinkEvents = pgTable("plate_link_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  tagId: uuid("tag_id").notNull().references(() => secureTags.id),
  plateLabel: varchar("plate_label", { length: 16 }).notNull(),
  action: varchar("action", { length: 8 }).notNull(),
  actorUserId: text("actor_user_id").notNull(),
  oldTenantId: uuid("old_tenant_id"),
  oldLocationId: uuid("old_location_id"),
  oldProgramId: uuid("old_program_id"),
  newTenantId: uuid("new_tenant_id"),
  newLocationId: uuid("new_location_id"),
  newProgramId: uuid("new_program_id"),
  createdAt: createdAt(),
}, (t) => [
  index("plate_link_events_tag_time_idx").on(t.tagId, t.createdAt),
  check("plate_link_action_valid", sql`(${t.action} = 'link' and ${t.oldProgramId} is null and ${t.newProgramId} is not null) or (${t.action} = 'relink' and ${t.oldProgramId} is not null and ${t.newProgramId} is not null) or (${t.action} = 'unlink' and ${t.oldProgramId} is not null and ${t.newProgramId} is null) or (${t.action} = 'revoke' and ${t.oldProgramId} is null and ${t.newProgramId} is null)`),
]);

/** Append-only record of every cancellation step of a programme: who, when, the end date before and after (trigger in migration 0032). */
export const programmeCancellationEvents = pgTable("programme_cancellation_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  programId: uuid("program_id").notNull(),
  action: varchar("action", { length: 8 }).notNull(),
  actorUserId: text("actor_user_id").notNull(),
  oldEndDate: date("old_end_date"),
  newEndDate: date("new_end_date"),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ name: "programme_cancellation_events_program_fk", columns: [t.tenantId, t.programId], foreignColumns: [programs.tenantId, programs.id] }),
  index("programme_cancellation_events_program_idx").on(t.programId, t.createdAt),
  check("programme_cancellation_action_valid", sql`${t.action} in ('request','withdraw','schedule','confirm','end')`),
]);

/** One activation code per plate, printed on the card in the plate's box (ENG-048). Only a salted scrypt hash is kept; a reissue replaces the row. */
export const plateActivationCodes = pgTable("plate_activation_codes", {
  tagId: uuid("tag_id").primaryKey().references(() => secureTags.id),
  codeHash: varchar("code_hash", { length: 160 }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  issuedByUserId: text("issued_by_user_id").notNull(),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  /** Last time the plate saw more than 50 activation tries in an hour across all accounts: a warning for the operator, never a lock. */
  alertedAt: timestamp("alerted_at", { withTimezone: true }),
});

/** Wrong codes per account and plate: five lock that account out of that plate only, until the operator unlocks the plate. */
export const plateActivationFailures = pgTable("plate_activation_failures", {
  tagId: uuid("tag_id").notNull().references(() => secureTags.id),
  userId: text("user_id").notNull(),
  failedAttempts: integer("failed_attempts").notNull(),
  lockedAt: timestamp("locked_at", { withTimezone: true }),
}, (t) => [
  primaryKey({ columns: [t.tagId, t.userId] }),
  check("plate_activation_attempts_valid", sql`${t.failedAttempts} between 1 and 5`),
]);

export const tapRequests = pgTable("tap_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  tagId: uuid("tag_id").notNull().references(() => secureTags.id),
  counter: integer("counter").notNull(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  locationId: uuid("location_id").notNull(),
  programId: uuid("program_id").notNull(),
  membershipId: uuid("membership_id"),
  status: varchar("status", { length: 20 }).notNull(),
  ledgerEntryId: uuid("ledger_entry_id"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
}, (t) => [
  unique("tap_request_counter_uq").on(t.tagId, t.counter),
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  foreignKey({ columns: [t.tenantId, t.programId], foreignColumns: [programs.tenantId, programs.id] }),
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  check("tap_request_counter_valid", sql`${t.counter} between 1 and 16777215`),
  check("tap_request_status_valid", sql`${t.status} in ('awarded','cooldown','pending_staff','confirmed','expired','cancelled')`),
]);

/**
 * Web Push subscriptions of staff devices, used only to wake a cashier phone when an NFC tap waits for confirmation.
 * One row per browser endpoint. Bound to the login session that created it: signing out (or the session expiring and
 * being deleted) removes the row through the foreign key added in migration 0021 (the auth tables live outside this
 * schema, in drizzle/auth.sql). Every send re-checks that the user still has an active role at the location.
 */
export const staffPushSubscriptions = pgTable("staff_push_subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  locationId: uuid("location_id").notNull(),
  userId: text("user_id").notNull(),
  sessionId: text("session_id").notNull(),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: varchar("p256dh", { length: 100 }).notNull(),
  auth: varchar("auth", { length: 40 }).notNull(),
  locale: varchar("locale", { length: 2 }).notNull().default("de"),
  failureCount: integer("failure_count").notNull().default(0),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  index("staff_push_location_idx").on(t.tenantId, t.locationId),
  check("staff_push_locale_valid", sql`${t.locale} in ('de','fr')`),
  check("staff_push_endpoint_https", sql`${t.endpoint} like 'https://%'`),
]);

// A lease is issued only while the cashier and card are online. It is scoped
// to one staff member, browser device, location and membership.
export const offlineAwardLeases = pgTable("offline_award_leases", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  locationId: uuid("location_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  actorUserId: text("actor_user_id").notNull(),
  deviceHash: varchar("device_hash", { length: 64 }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  index("offline_lease_actor_expiry_idx").on(t.actorUserId, t.expiresAt),
]);

export const offlineAwardEvents = pgTable("offline_award_events", {
  id: uuid("id").primaryKey(),
  leaseId: uuid("lease_id").notNull().references(() => offlineAwardLeases.id),
  tenantId: uuid("tenant_id").notNull(),
  locationId: uuid("location_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  actorUserId: text("actor_user_id").notNull(),
  awardPayload: jsonb("award_payload").notNull().$type<{ quantity: number } | { purchaseAmountMinor: number; ruleVersionId: string }>(),
  eventAt: timestamp("event_at", { withTimezone: true }).notNull(),
  status: varchar("status", { length: 12 }).notNull(),
  reason: varchar("reason", { length: 48 }),
  ledgerEntryId: uuid("ledger_entry_id"),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  foreignKey({ columns: [t.tenantId, t.ledgerEntryId], foreignColumns: [ledgerEntries.tenantId, ledgerEntries.id] }),
  index("offline_event_lease_idx").on(t.leaseId, t.processedAt),
  check("offline_event_status_valid", sql`${t.status} in ('accepted','rejected')`),
]);

export const purchaseAwards = pgTable("purchase_awards", {
  ledgerEntryId: uuid("ledger_entry_id").primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  ruleVersionId: uuid("rule_version_id").notNull(),
  amountMinor: integer("amount_minor").notNull(),
  currency: varchar("currency", { length: 3 }).notNull(),
  appliedRate: integer("applied_rate").notNull(),
  pointsAwarded: integer("points_awarded").notNull(),
  rounding: varchar("rounding", { length: 8 }).notNull().default("floor"),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.ledgerEntryId], foreignColumns: [ledgerEntries.tenantId, ledgerEntries.id] }),
  foreignKey({ columns: [t.tenantId, t.ruleVersionId], foreignColumns: [programRuleVersions.tenantId, programRuleVersions.id] }),
  check("purchase_amount_positive", sql`${t.amountMinor} between 1 and 10000000`),
  check("purchase_rate_positive", sql`${t.appliedRate} between 1 and 1000`),
  check("purchase_points_positive", sql`${t.pointsAwarded} > 0`),
  check("purchase_currency_valid", sql`${t.currency} in ('EUR','MAD')`),
  check("purchase_rounding_valid", sql`${t.rounding} = 'floor'`),
]);

export const redemptions = pgTable("redemptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  ledgerEntryId: uuid("ledger_entry_id").notNull(),
  rewardVersionId: uuid("reward_version_id").notNull(),
  rewardTitle: varchar("reward_title", { length: 180 }).notNull(),
  cost: integer("cost").notNull(),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  foreignKey({ columns: [t.tenantId, t.ledgerEntryId], foreignColumns: [ledgerEntries.tenantId, ledgerEntries.id] }),
  foreignKey({ columns: [t.tenantId, t.rewardVersionId], foreignColumns: [rewardVersions.tenantId, rewardVersions.id] }),
  uniqueIndex("redemptions_ledger_uq").on(t.ledgerEntryId),
  check("redemption_cost_positive", sql`${t.cost} > 0`),
]);

export const outboxJobs = pgTable("outbox_jobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  kind: varchar("kind", { length: 32 }).notNull(),
  payload: jsonb("payload").$type<Record<string, string>>().notNull(),
  status: varchar("status", { length: 12 }).notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  claimToken: uuid("claim_token"),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  lastError: varchar("last_error", { length: 300 }),
  createdAt: createdAt(),
}, (t) => [
  index("outbox_due_idx").on(t.status, t.nextAttemptAt),
  // Coalescing lookup for lib/wallet/enqueue: at most one not-yet-claimed wallet refresh per card.
  uniqueIndex("outbox_wallet_pending_member_idx").on(t.tenantId, sql`(${t.payload} ->> 'membershipId')`).where(sql`${t.kind} = 'wallet.refresh' and ${t.status} = 'pending' and ${t.payload} ->> 'coalescingVersion' = '1'`),
  foreignKey({ columns: [t.tenantId], foreignColumns: [tenants.id] }),
]);

/** ENG-123: one row per shop and free month (Legal: one reminder per business), written in the same statement that queues the mail. */
export const freeMonthReminders = pgTable("free_month_reminders", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  freeUntil: timestamp("free_until", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.freeUntil] })]);

/** One row per shop and reported Berlin ISO week (its Monday), written in the same statement that queues the mails. */
export const weeklyOwnerReports = pgTable("weekly_owner_reports", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  weekStart: date("week_start").notNull(),
  createdAt: createdAt(),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.weekStart] }),
  check("weekly_owner_report_monday", sql`extract(isodow from ${t.weekStart}) = 1`),
]);

export const emailDeliveries = pgTable("email_deliveries", {
  jobId: uuid("job_id").primaryKey().references(() => outboxJobs.id),
  provider: varchar("provider", { length: 16 }).notNull(),
  recipientHash: varchar("recipient_hash", { length: 64 }).notNull(),
  providerMessageId: varchar("provider_message_id", { length: 255 }),
  status: varchar("status", { length: 24 }).notNull(),
  retryAt: timestamp("retry_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("email_deliveries_message_idx").on(t.providerMessageId)]);

export const emailProviderEvents = pgTable("email_provider_events", {
  id: varchar("id", { length: 128 }).primaryKey(),
  signatureTokenHash: varchar("signature_token_hash", { length: 64 }).notNull().unique(),
  jobId: uuid("job_id").references(() => outboxJobs.id),
  event: varchar("event", { length: 32 }).notNull(),
  createdAt: createdAt(),
});

/**
 * Global, for every shop and every kind of mail: an address the provider reported as permanently failing or that complained.
 * Also "unsubscribed" rows from before ENG-170 that no shop's delivery explains: those block marketing only. Survives a shop's
 * erasure; deleted 24 months after the last event (ENG-170, Legal).
 */
export const emailSuppressions = pgTable("email_suppressions", {
  recipientHash: varchar("recipient_hash", { length: 64 }).primaryKey(),
  reason: varchar("reason", { length: 32 }).notNull(),
  createdAt: createdAt(),
  lastEventAt: timestamp("last_event_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One shop's promotional unsubscribe, reported by the provider: blocks that shop's marketing only, never another shop's or recovery mail. */
export const emailUnsubscribes = pgTable("email_unsubscribes", {
  tenantId: uuid("tenant_id").notNull(),
  recipientHash: varchar("recipient_hash", { length: 64 }).notNull(),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.recipientHash] })]);

export const campaigns = pgTable("campaigns", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  programId: uuid("program_id").notNull(),
  createdByUserId: text("created_by_user_id").notNull(),
  title: varchar("title", { length: 180 }).notNull(),
  subject: varchar("subject", { length: 120 }).notNull(),
  body: text("body").notNull(),
  audienceDefinition: jsonb("audience_definition").$type<Record<string, unknown>>().notNull(),
  status: varchar("status", { length: 16 }).notNull().default("draft"),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
  scheduleRevision: integer("schedule_revision").notNull().default(0),
  audienceAsOf: timestamp("audience_as_of", { withTimezone: true }),
  audienceCount: integer("audience_count").notNull().default(0),
  queuedCount: integer("queued_count").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique("campaigns_tenant_id_id_uq").on(t.tenantId, t.id),
  foreignKey({ columns: [t.tenantId, t.programId], foreignColumns: [programs.tenantId, programs.id] }),
  index("campaigns_tenant_created_idx").on(t.tenantId, t.createdAt),
  check("campaign_status_valid", sql`${t.status} in ('draft','scheduled','paused','dispatching','complete','blocked','cancelled')`),
  check("campaign_schedule_revision_nonnegative", sql`${t.scheduleRevision} >= 0`),
  check("campaign_counts_nonnegative", sql`${t.audienceCount} >= 0 and ${t.queuedCount} >= 0 and ${t.queuedCount} <= ${t.audienceCount}`),
]);

export const campaignRecipients = pgTable("campaign_recipients", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  campaignId: uuid("campaign_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  status: varchar("status", { length: 12 }).notNull().default("queued"),
  suppressReason: varchar("suppress_reason", { length: 120 }),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  unique("campaign_recipients_tenant_id_id_uq").on(t.tenantId, t.id),
  unique("campaign_recipient_member_uq").on(t.campaignId, t.membershipId),
  foreignKey({ columns: [t.tenantId, t.campaignId], foreignColumns: [campaigns.tenantId, campaigns.id] }),
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  check("campaign_recipient_status_valid", sql`${t.status} in ('queued','complete','suppressed','failed')`),
]);

export const campaignAttempts = pgTable("campaign_attempts", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  recipientId: uuid("recipient_id").notNull(),
  outboxJobId: uuid("outbox_job_id").notNull().references(() => outboxJobs.id),
  attempt: integer("attempt").notNull(),
  status: varchar("status", { length: 12 }).notNull(),
  reason: varchar("reason", { length: 120 }),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.recipientId], foreignColumns: [campaignRecipients.tenantId, campaignRecipients.id] }),
  unique("campaign_attempt_once_uq").on(t.outboxJobId, t.attempt),
  check("campaign_attempt_positive", sql`${t.attempt} > 0`),
  check("campaign_attempt_status_valid", sql`${t.status} in ('complete','suppressed','retry','failed','blocked')`),
]);

export const campaignDailyUsage = pgTable("campaign_daily_usage", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  day: date("day").notNull(),
  queued: integer("queued").notNull().default(0),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.day] }),
  check("campaign_daily_queued_valid", sql`${t.queued} between 0 and 100`),
]);

export const automationRules = pgTable("automation_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  programId: uuid("program_id").notNull(),
  createdByUserId: text("created_by_user_id").notNull(),
  triggerKind: varchar("trigger_kind", { length: 20 }).notNull(),
  enabled: boolean("enabled").notNull().default(false),
  channel: varchar("channel", { length: 8 }).notNull().default("email"),
  subject: varchar("subject", { length: 120 }).notNull(),
  body: text("body").notNull(),
  inactivityDays: integer("inactivity_days"),
  cooldownDays: integer("cooldown_days").notNull().default(7),
  dailyCap: integer("daily_cap").notNull().default(20),
  revision: integer("revision").notNull().default(1),
  nextScanAt: timestamp("next_scan_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique("automation_rules_tenant_id_id_uq").on(t.tenantId, t.id),
  unique("automation_rules_program_trigger_uq").on(t.programId, t.triggerKind),
  foreignKey({ columns: [t.tenantId, t.programId], foreignColumns: [programs.tenantId, programs.id] }),
  check("automation_rule_trigger_valid", sql`${t.triggerKind} in ('first_checkout','inactive','reward_ready')`),
  check("automation_rule_channel_valid", sql`${t.channel} = 'email'`),
  check("automation_rule_cooldown_valid", sql`${t.cooldownDays} between 7 and 365`),
  check("automation_rule_daily_cap_valid", sql`${t.dailyCap} between 1 and 20`),
  check("automation_rule_inactivity_valid", sql`(${t.triggerKind} in ('first_checkout','reward_ready') and ${t.inactivityDays} is null) or (${t.triggerKind} = 'inactive' and ${t.inactivityDays} is not null and ${t.inactivityDays} between 7 and 365)`),
]);

export const automationRuns = pgTable("automation_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  ruleId: uuid("rule_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  ruleRevision: integer("rule_revision").notNull(),
  triggerKey: varchar("trigger_key", { length: 40 }).notNull(),
  sourceEntryId: uuid("source_entry_id"),
  status: varchar("status", { length: 12 }).notNull().default("queued"),
  reason: varchar("reason", { length: 120 }),
  attempts: integer("attempts").notNull().default(0),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  unique("automation_runs_tenant_id_id_uq").on(t.tenantId, t.id),
  unique("automation_run_once_uq").on(t.ruleId, t.membershipId, t.triggerKey),
  foreignKey({ columns: [t.tenantId, t.ruleId], foreignColumns: [automationRules.tenantId, automationRules.id] }),
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  foreignKey({ columns: [t.tenantId, t.sourceEntryId], foreignColumns: [ledgerEntries.tenantId, ledgerEntries.id] }),
  index("automation_run_member_time_idx").on(t.tenantId, t.membershipId, t.createdAt),
  check("automation_run_status_valid", sql`${t.status} in ('queued','complete','suppressed','failed')`),
  check("automation_run_attempts_valid", sql`${t.attempts} >= 0`),
]);

/**
 * One Wallet pass (Apple) or object (Google) issued for one card CREDENTIAL GENERATION. A display copy only: the
 * membership row and ledger stay authoritative. A staff reissue or a closure revokes every row of the card; a pass added
 * afterwards is a new row with a new Apple serial / Google object, so an old pass can never receive the new QR code.
 * credentialHash = sha256(scan code at issuance); a row whose hash no longer matches the card is treated as revoked.
 * Apple serial = id. status: pending | downloaded | registered | created | revocation_pending | revoked.
 */
export const walletPasses = pgTable("wallet_passes", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  provider: varchar("provider", { length: 8 }).notNull(),
  providerObjectId: varchar("provider_object_id", { length: 240 }).notNull(),
  status: varchar("status", { length: 24 }).notNull().default("pending"),
  credentialHash: varchar("credential_hash", { length: 64 }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokeReason: varchar("revoke_reason", { length: 16 }),
  syncedAt: timestamp("synced_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("wallet_pass_active_member_provider_uq").on(t.membershipId, t.provider).where(sql`${t.revokedAt} is null`),
  unique("wallet_pass_provider_object_uq").on(t.provider, t.providerObjectId),
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  index("wallet_pass_member_idx").on(t.tenantId, t.membershipId),
  check("wallet_pass_provider_valid", sql`${t.provider} in ('apple','google')`),
  check("wallet_pass_revoke_valid", sql`(${t.revokedAt} is null and ${t.revokeReason} is null) or (${t.revokedAt} is not null and ${t.revokeReason} is not null and ${t.revokeReason} in ('reissued','closed','superseded'))`),
]);

export const appleDevices = pgTable("apple_devices", {
  deviceLibraryIdentifier: varchar("device_library_identifier", { length: 200 }).primaryKey(),
  pushToken: varchar("push_token", { length: 300 }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const referralSettings = pgTable("referral_settings", {
  programId: uuid("program_id").primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  referrerBonus: integer("referrer_bonus").notNull().default(0),
  referredBonus: integer("referred_bonus").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.programId], foreignColumns: [programs.tenantId, programs.id] }),
  check("referral_settings_bonus_valid", sql`${t.referrerBonus} between 0 and 1000 and ${t.referredBonus} between 0 and 1000 and (not ${t.enabled} or ${t.referrerBonus} + ${t.referredBonus} > 0)`),
]);

export const referralCodes = pgTable("referral_codes", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  programId: uuid("program_id").notNull(),
  membershipId: uuid("membership_id").notNull().unique(),
  code: varchar("code", { length: 40 }).notNull().unique(),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.programId], foreignColumns: [programs.tenantId, programs.id] }),
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
]);

export const referrals = pgTable("referrals", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  programId: uuid("program_id").notNull(),
  referrerMembershipId: uuid("referrer_membership_id").notNull(),
  referredMembershipId: uuid("referred_membership_id").notNull().unique(),
  codeId: uuid("code_id").notNull().references(() => referralCodes.id),
  referrerBonus: integer("referrer_bonus").notNull(),
  referredBonus: integer("referred_bonus").notNull(),
  status: varchar("status", { length: 12 }).notNull().default("pending"),
  qualifyingEntryId: uuid("qualifying_entry_id"),
  referrerBonusEntryId: uuid("referrer_bonus_entry_id"),
  referredBonusEntryId: uuid("referred_bonus_entry_id"),
  reviewReason: varchar("review_reason", { length: 64 }),
  reviewNote: varchar("review_note", { length: 240 }),
  reviewedByUserId: text("reviewed_by_user_id"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  qualifiedAt: timestamp("qualified_at", { withTimezone: true }),
  reversedAt: timestamp("reversed_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.programId], foreignColumns: [programs.tenantId, programs.id] }),
  foreignKey({ columns: [t.tenantId, t.referrerMembershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  foreignKey({ columns: [t.tenantId, t.referredMembershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  foreignKey({ columns: [t.tenantId, t.qualifyingEntryId], foreignColumns: [ledgerEntries.tenantId, ledgerEntries.id] }),
  foreignKey({ columns: [t.tenantId, t.referrerBonusEntryId], foreignColumns: [ledgerEntries.tenantId, ledgerEntries.id] }),
  foreignKey({ columns: [t.tenantId, t.referredBonusEntryId], foreignColumns: [ledgerEntries.tenantId, ledgerEntries.id] }),
  index("referrals_program_status_idx").on(t.programId, t.status, t.createdAt),
  check("referral_members_differ", sql`${t.referrerMembershipId} <> ${t.referredMembershipId}`),
  check("referral_bonus_snapshot_valid", sql`${t.referrerBonus} between 0 and 1000 and ${t.referredBonus} between 0 and 1000 and ${t.referrerBonus} + ${t.referredBonus} > 0`),
  check("referral_status_valid", sql`${t.status} in ('pending','qualified','review','rejected','reversed')`),
]);

export const appleRegistrations = pgTable("apple_registrations", {
  deviceLibraryIdentifier: varchar("device_library_identifier", { length: 200 }).notNull().references(() => appleDevices.deviceLibraryIdentifier),
  tenantId: uuid("tenant_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  passTypeIdentifier: varchar("pass_type_identifier", { length: 200 }).notNull(),
  serialNumber: varchar("serial_number", { length: 200 }).notNull(),
  createdAt: createdAt(),
}, (t) => [
  primaryKey({ columns: [t.deviceLibraryIdentifier, t.passTypeIdentifier, t.serialNumber] }),
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  index("apple_registration_member_idx").on(t.membershipId),
]);

export const subscriptions = pgTable("subscriptions", {
  tenantId: uuid("tenant_id").primaryKey().references(() => tenants.id),
  status: varchar("status", { length: 24 }).notNull().default("manual_pending"),
  currency: varchar("currency", { length: 3 }).notNull(),
  priceMinor: integer("price_minor").notNull(),
  activeLocationCount: integer("active_location_count").notNull().default(1),
  provider: varchar("provider", { length: 24 }),
  currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  graceUntil: timestamp("grace_until", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  // Stripe (ENG-055). planCode is the operator's choice (null: not chosen yet, checkout refused).
  planCode: varchar("plan_code", { length: 16 }),
  providerCustomerId: varchar("provider_customer_id", { length: 64 }).unique(),
  providerSubscriptionId: varchar("provider_subscription_id", { length: 64 }).unique(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  // ENG-123: the first paid moment (Stripe's first billing date) when billing started with the free month; null otherwise.
  freeUntil: timestamp("free_until", { withTimezone: true }),
  // ENG-125: the moment Stripe was told to end the subscription because the operator confirmed the shop's end (#84); null while none is set.
  billingEndsAt: timestamp("billing_ends_at", { withTimezone: true }),
}, (t) => [
  check("subscription_status_valid", sql`${t.status} in ('manual_pending','pending_checkout','active_fixture','grace_fixture','suspended_fixture','cancelled','active','past_due','suspended')`),
  check("subscription_price_positive", sql`${t.priceMinor} > 0 and ${t.activeLocationCount} > 0`),
  check("subscription_plan_valid", sql`${t.planCode} is null or ${t.planCode} in ('founding','list')`),
]);

export const billingLocationPlans = pgTable("billing_location_plans", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  locationId: uuid("location_id").notNull(),
  planCode: varchar("plan_code", { length: 32 }).notNull().default("local_standard"),
  currency: varchar("currency", { length: 3 }).notNull(),
  priceMinor: integer("price_minor").notNull(),
  memberLimit: integer("member_limit").notNull().default(10000),
  createdAt: createdAt(),
  // Start guarantee (ENG-055), decided once per location and recorded BEFORE any Stripe call: the outcome, the month-2 invoice
  // to credit, and the Stripe invoice item or credit note once issued (null while the credit is still owed).
  guaranteeDecidedAt: timestamp("guarantee_decided_at", { withTimezone: true }),
  guaranteeCustomers: integer("guarantee_customers"),
  guaranteeOutcome: varchar("guarantee_outcome", { length: 12 }),
  guaranteeInvoiceId: varchar("guarantee_invoice_id", { length: 64 }),
  guaranteeCreditRef: varchar("guarantee_credit_ref", { length: 64 }),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.locationId] }),
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  check("billing_plan_values_valid", sql`${t.priceMinor} > 0 and ${t.memberLimit} > 0 and ${t.planCode} = 'local_standard'`),
  check("billing_plan_guarantee_valid", sql`${t.guaranteeOutcome} is null or (${t.guaranteeOutcome} in ('credit','reached','ineligible','late') and (${t.guaranteeOutcome} = 'credit') = (${t.guaranteeInvoiceId} is not null))`),
]);

export const billingHandoffs = pgTable("billing_handoffs", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  provider: varchar("provider", { length: 24 }).notNull(),
  status: varchar("status", { length: 16 }).notNull().default("pending"),
  currency: varchar("currency", { length: 3 }).notNull(),
  amountMinor: integer("amount_minor").notNull(),
  createdAt: createdAt(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  // Stripe Checkout Session id; null for the local fixture.
  providerRef: varchar("provider_ref", { length: 120 }).unique(),
}, (t) => [
  index("billing_handoff_tenant_idx").on(t.tenantId, t.createdAt),
  check("billing_handoff_values_valid", sql`${t.provider} in ('local_fixture','stripe') and ${t.status} in ('pending','complete','expired') and ${t.amountMinor} > 0`),
]);

export const billingInvoices = pgTable("billing_invoices", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  handoffId: uuid("handoff_id").notNull().references(() => billingHandoffs.id),
  providerInvoiceId: varchar("provider_invoice_id", { length: 120 }).notNull().unique(),
  status: varchar("status", { length: 24 }).notNull(),
  currency: varchar("currency", { length: 3 }).notNull(),
  amountMinor: integer("amount_minor").notNull(),
  taxMinor: integer("tax_minor"),
  periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
}, (t) => [
  index("billing_invoice_tenant_idx").on(t.tenantId, t.createdAt),
  check("billing_invoice_values_valid", sql`${t.status} = 'fixture_paid' and ${t.amountMinor} > 0 and ${t.taxMinor} is null`),
]);

export const billingWebhookEvents = pgTable("billing_webhook_events", {
  eventId: varchar("event_id", { length: 120 }).primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  eventType: varchar("event_type", { length: 32 }).notNull(),
  payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
  processedAt: createdAt(),
});

export const demoRequests = pgTable("demo_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 120 }).notNull(),
  business: varchar("business", { length: 180 }).notNull(),
  city: varchar("city", { length: 120 }).notNull(),
  email: varchar("email", { length: 320 }).notNull(),
  createdAt: createdAt(),
});

export const rateLimits = pgTable("rate_limits", {
  keyHash: varchar("key_hash", { length: 64 }).primaryKey(),
  hits: integer("hits").notNull(),
  resetAt: timestamp("reset_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("rate_limits_reset_idx").on(t.resetAt),
  check("rate_limits_hits_positive", sql`${t.hits} > 0`),
]);

/**
 * The customer's optional birthday (ENG-049): day and month only, no year. Its own table so no membership read can carry it
 * to the shop; deleting the row deletes the birthday. Basis Art. 6 (1) (b) (Legal, 22 Oct): entering it is the choice.
 */
export const cardBirthdays = pgTable("card_birthdays", {
  membershipId: uuid("membership_id").primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  day: integer("day").notNull(),
  month: integer("month").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  check("card_birthday_valid", sql`${t.month} between 1 and 12 and ${t.day} between 1 and (case when ${t.month} = 2 then 29 when ${t.month} in (4,6,9,11) then 30 else 31 end)`),
]);

/**
 * Wallet-message consent log (ENG-043), one row per grant: append-only. The only permitted change is setting withdrawn_at
 * once (trigger in 0031); a new grant after a withdrawal is a new row. At most one open grant per card.
 */
export const walletMessageConsents = pgTable("wallet_message_consents", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  textVersion: varchar("text_version", { length: 40 }).notNull(),
  channel: varchar("channel", { length: 8 }).notNull().default("wallet"),
  givenAt: timestamp("given_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  uniqueIndex("wallet_message_consent_open_uq").on(t.membershipId).where(sql`${t.withdrawnAt} is null`),
  index("wallet_message_consent_member_idx").on(t.tenantId, t.membershipId),
  check("wallet_message_consent_channel_valid", sql`${t.channel} = 'wallet'`),
]);

/**
 * Device events of a PassFast pass (webhook, ENG-043): only the event type, our pass row and the provider's timestamp.
 * No device id, no payload. An unregistration makes the pass unreachable for messages and counts as a removal in the report.
 */
export const walletPassEvents = pgTable("wallet_pass_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  passId: uuid("pass_id").notNull().references(() => walletPasses.id),
  tenantId: uuid("tenant_id").notNull(),
  event: varchar("event", { length: 24 }).notNull(),
  eventAt: timestamp("event_at", { withTimezone: true }).notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique("wallet_pass_event_once_uq").on(t.passId, t.event, t.eventAt),
  index("wallet_pass_event_pass_idx").on(t.passId, t.eventAt),
  check("wallet_pass_event_valid", sql`${t.event} in ('device.registered','device.unregistered')`),
]);

/** The owner's one-time confirmation of Legal's guidance, per text version. */
export const walletMessageOwnerConfirmations = pgTable("wallet_message_owner_confirmations", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id),
  version: varchar("version", { length: 40 }).notNull(),
  confirmedByUserId: text("confirmed_by_user_id").notNull(),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.version] })]);

/** Audit row of one owner message (kind 'owner'), or of one automatic batch ('winback', ENG-044) that shares the recipient table and its caps. */
export const walletMessages = pgTable("wallet_messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  programId: uuid("program_id").notNull(),
  kind: varchar("kind", { length: 8 }).notNull().default("owner"),
  sentByUserId: text("sent_by_user_id"),
  text: varchar("text", { length: 560 }).notNull(),
  confirmVersion: varchar("confirm_version", { length: 40 }),
  status: varchar("status", { length: 8 }).notNull().default("queued"),
  audienceCount: integer("audience_count").notNull().default(0),
  sentCount: integer("sent_count").notNull().default(0),
  failedCount: integer("failed_count").notNull().default(0),
  skippedCount: integer("skipped_count").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  stoppedAt: timestamp("stopped_at", { withTimezone: true }),
}, (t) => [
  unique("wallet_messages_tenant_id_id_uq").on(t.tenantId, t.id),
  foreignKey({ columns: [t.tenantId, t.programId], foreignColumns: [programs.tenantId, programs.id] }),
  index("wallet_messages_program_idx").on(t.tenantId, t.programId, t.createdAt),
  check("wallet_message_kind_valid", sql`${t.kind} in ('owner','winback','almost','birthday','expiry')`),
  check("wallet_message_status_valid", sql`${t.status} in ('queued','sending','complete','stopped')`),
]);

/** One row per (message, pass): the status of each delivery. Also the per-customer weekly counter (queued and sent rows count). */
export const walletMessageRecipients = pgTable("wallet_message_recipients", {
  messageId: uuid("message_id").notNull(),
  passId: uuid("pass_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  status: varchar("status", { length: 8 }).notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  retryAt: timestamp("retry_at", { withTimezone: true }).notNull().defaultNow(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  reason: varchar("reason", { length: 40 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, (t) => [
  primaryKey({ columns: [t.messageId, t.passId] }),
  foreignKey({ columns: [t.tenantId, t.messageId], foreignColumns: [walletMessages.tenantId, walletMessages.id] }),
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  index("wallet_message_recipient_member_idx").on(t.tenantId, t.membershipId, t.createdAt),
  index("wallet_message_recipient_due_idx").on(t.messageId, t.status, t.retryAt),
  check("wallet_message_recipient_status_valid", sql`${t.status} in ('queued','sending','sent','failed','skipped')`),
]);

/**
 * Apple Wallet (PassFast) template per location (ENG-046), set by the operator on /operator. Wins over the env binding of
 * the same scope; PASSFAST_TENANT_TEMPLATES stays the read-only fallback. One template per location, no template shared.
 */
/**
 * One Google Wallet class per tenant, location and programme (ENG-175), made by the worker. Only an `approved` class issues
 * passes. GOOGLE_WALLET_LOCATION_CLASSES stays the read-only fallback for a scope without a row.
 */
export const walletGoogleClasses = pgTable("wallet_google_classes", {
  tenantId: uuid("tenant_id").notNull(),
  locationId: uuid("location_id").notNull(),
  programId: uuid("program_id").notNull(),
  classId: varchar("class_id", { length: 230 }).notNull().unique(),
  status: varchar("status", { length: 16 }).notNull().default("pending"),
  /** Hash of the class fields last sent: an unchanged, approved class costs no Google call. */
  syncedHash: varchar("synced_hash", { length: 64 }),
  /** The failed step only, never a provider response. */
  lastError: varchar("last_error", { length: 60 }),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.locationId, t.programId] }),
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  foreignKey({ columns: [t.tenantId, t.programId], foreignColumns: [programs.tenantId, programs.id] }),
  check("wallet_google_classes_status_check", sql`${t.status} IN ('pending', 'under_review', 'approved', 'rejected')`),
]);

export const walletTemplateBindings = pgTable("wallet_template_bindings", {
  tenantId: uuid("tenant_id").notNull(),
  locationId: uuid("location_id").notNull(),
  templateId: uuid("template_id").notNull(),
  createdByUserId: text("created_by_user_id").notNull(),
  createdAt: createdAt(),
  changedByUserId: text("changed_by_user_id").notNull(),
  changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.locationId] }),
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  unique("wallet_template_bindings_template_uq").on(t.templateId),
]);

/** Append-only history of every template binding change (trigger in the migration; fixed lane slot 0035). `import` = copied from PASSFAST_TENANT_TEMPLATES. */
export const walletTemplateBindingEvents = pgTable("wallet_template_binding_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  locationId: uuid("location_id").notNull(),
  action: varchar("action", { length: 8 }).notNull(),
  oldTemplateId: uuid("old_template_id"),
  newTemplateId: uuid("new_template_id").notNull(),
  actorUserId: text("actor_user_id").notNull(),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  index("wallet_template_binding_events_scope_idx").on(t.tenantId, t.locationId, t.createdAt),
  check("wallet_template_binding_action_valid", sql`(${t.action} in ('set','import') and ${t.oldTemplateId} is null) or (${t.action} = 'change' and ${t.oldTemplateId} is not null)`),
]);

// ---- Loynara Termin (booking, docs/booking-schema-api.md) ----------------------------------------------------------------
// Drizzle has no range type; values are written with tstzrange(...) and read through lower()/upper().
const tstzrange = customType<{ data: string }>({ dataType: () => "tstzrange" });
export type WorkingDay = { weekday: number; start: string; end: string; breaks: { start: string; end: string }[] };

export const bookingSettings = pgTable("booking_settings", {
  tenantId: uuid("tenant_id").notNull(),
  locationId: uuid("location_id").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  shopType: varchar("shop_type", { length: 12 }).notNull().default("barber"),
  goalText: varchar("goal_text", { length: 140 }).notNull().default(""),
  leadTimeMin: integer("lead_time_min").notNull().default(120),
  maxDaysAhead: integer("max_days_ahead").notNull().default(42),
  cancelDeadlineHours: integer("cancel_deadline_hours").notNull().default(24),
  maxReschedulesPerMonth: integer("max_reschedules_per_month").notNull().default(2),
  autoConfirm: boolean("auto_confirm").notNull().default(true),
  noShowBlockAfter: integer("no_show_block_after").notNull().default(3),
  maxOpenPerCard: integer("max_open_per_card").notNull().default(2),
  termsText: varchar("terms_text", { length: 600 }).notNull().default(""),
  // The shop's own opening hours (the wizard's default for staff who follow them); null until set. Availability reads staff hours.
  openingHours: jsonb("opening_hours").$type<WorkingDay[]>(),
  setupDoneAt: timestamp("setup_done_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.locationId] }),
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  check("booking_settings_valid", sql`${t.shopType} in ('nagelstudio','barber','kosmetik') and ${t.leadTimeMin} between 0 and 1440 and ${t.maxDaysAhead} between 1 and 180 and ${t.cancelDeadlineHours} between 0 and 168 and ${t.maxReschedulesPerMonth} between 0 and 10 and ${t.noShowBlockAfter} between 0 and 10 and ${t.maxOpenPerCard} between 1 and 2`),
]);

export const bookingServices = pgTable("booking_services", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  locationId: uuid("location_id").notNull(),
  name: varchar("name", { length: 80 }).notNull(),
  durationMin: integer("duration_min").notNull(),
  bufferMin: integer("buffer_min").notNull().default(0),
  priceMinor: integer("price_minor").notNull(),
  priceFrom: boolean("price_from").notNull().default(false),
  rebookAfterDays: integer("rebook_after_days").notNull().default(0),
  sort: integer("sort").notNull().default(0),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  unique("booking_services_tenant_id_id_uq").on(t.tenantId, t.id),
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  check("booking_service_valid", sql`${t.durationMin} between 5 and 480 and ${t.durationMin} % 5 = 0 and ${t.bufferMin} between 0 and 60 and ${t.priceMinor} between 0 and 100000 and ${t.rebookAfterDays} between 0 and 365`),
]);

export const bookingStaff = pgTable("booking_staff", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  locationId: uuid("location_id").notNull(),
  name: varchar("name", { length: 60 }).notNull(),
  userId: text("user_id"),
  workingHours: jsonb("working_hours").$type<WorkingDay[]>().notNull().default(sql`'[]'::jsonb`),
  sort: integer("sort").notNull().default(0),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  unique("booking_staff_tenant_id_id_uq").on(t.tenantId, t.id),
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
]);

export const bookingStaffServices = pgTable("booking_staff_services", {
  tenantId: uuid("tenant_id").notNull(),
  staffId: uuid("staff_id").notNull(),
  serviceId: uuid("service_id").notNull(),
}, (t) => [
  primaryKey({ columns: [t.staffId, t.serviceId] }),
  foreignKey({ columns: [t.tenantId, t.staffId], foreignColumns: [bookingStaff.tenantId, bookingStaff.id] }),
  foreignKey({ columns: [t.tenantId, t.serviceId], foreignColumns: [bookingServices.tenantId, bookingServices.id] }),
]);

export const bookingBlocks = pgTable("booking_blocks", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  locationId: uuid("location_id").notNull(),
  staffId: uuid("staff_id"),
  during: tstzrange("during").notNull(),
  reason: varchar("reason", { length: 80 }).notNull().default(""),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  foreignKey({ columns: [t.tenantId, t.staffId], foreignColumns: [bookingStaff.tenantId, bookingStaff.id] }),
  check("booking_block_bounded", sql`lower_inc(${t.during}) and not upper_inc(${t.during}) and not lower_inf(${t.during}) and not upper_inf(${t.during})`),
]);

/** Two EXCLUDE constraints (no overlap per staff member and per card) and the gist indexes live in 0042 only: Drizzle cannot express them. */
export const bookingAppointments = pgTable("booking_appointments", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  locationId: uuid("location_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  serviceId: uuid("service_id").notNull(),
  staffId: uuid("staff_id").notNull(),
  during: tstzrange("during").notNull(),
  durationMin: integer("duration_min").notNull(),
  priceMinor: integer("price_minor").notNull(),
  status: varchar("status", { length: 24 }).notNull().default("requested"),
  customerName: varchar("customer_name", { length: 60 }).notNull(),
  customerPhone: varchar("customer_phone", { length: 30 }),
  idempotencyKey: varchar("idempotency_key", { length: 100 }).notNull(),
  rescheduleCount: integer("reschedule_count").notNull().default(0),
  // One instant per customer reschedule: the monthly limit counts these, in the shop's calendar month.
  rescheduledAt: timestamp("rescheduled_at", { withTimezone: true }).array().notNull().default(sql`'{}'`),
  lateCancel: boolean("late_cancel").notNull().default(false),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancelReason: varchar("cancel_reason", { length: 80 }),
  doneLedgerEntryId: uuid("done_ledger_entry_id"),
  rebookSentAt: timestamp("rebook_sent_at", { withTimezone: true }),
  rebookSourceId: uuid("rebook_source_id"),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique("booking_appointments_tenant_id_id_uq").on(t.tenantId, t.id),
  unique("booking_appointments_idempotency_uq").on(t.tenantId, t.idempotencyKey),
  foreignKey({ columns: [t.tenantId, t.locationId], foreignColumns: [locations.tenantId, locations.id] }),
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  foreignKey({ columns: [t.tenantId, t.serviceId], foreignColumns: [bookingServices.tenantId, bookingServices.id] }),
  foreignKey({ columns: [t.tenantId, t.staffId], foreignColumns: [bookingStaff.tenantId, bookingStaff.id] }),
  foreignKey({ columns: [t.tenantId, t.doneLedgerEntryId], foreignColumns: [ledgerEntries.tenantId, ledgerEntries.id] }),
  index("booking_appointments_member_idx").on(t.tenantId, t.membershipId, t.createdAt),
  uniqueIndex("booking_appointments_done_entry_uq").on(t.tenantId, t.doneLedgerEntryId).where(sql`${t.doneLedgerEntryId} is not null`),
  check("booking_appointment_status_valid", sql`${t.status} in ('requested','confirmed','done','no_show','cancelled_by_customer','cancelled_by_shop')`),
  check("booking_appointment_bounded", sql`lower_inc(${t.during}) and not upper_inc(${t.during}) and not lower_inf(${t.during}) and not upper_inf(${t.during})`),
  check("booking_appointment_done_entry", sql`(${t.status} = 'done') or ${t.doneLedgerEntryId} is null`),
  check("booking_appointment_cancel_valid", sql`(${t.status} like 'cancelled_%') = (${t.cancelledAt} is not null)`),
]);

export const bookingBlockedCustomers = pgTable("booking_blocked_customers", {
  tenantId: uuid("tenant_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  blockedAt: timestamp("blocked_at", { withTimezone: true }).notNull().defaultNow(),
  blockedByUserId: text("blocked_by_user_id"),
  reason: varchar("reason", { length: 80 }).notNull().default(""),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.membershipId] }),
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
]);

export const bookingPushSubscriptions = pgTable("booking_push_subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: varchar("p256dh", { length: 100 }).notNull(),
  auth: varchar("auth", { length: 40 }).notNull(),
  failureCount: integer("failure_count").notNull().default(0),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  index("booking_push_member_idx").on(t.tenantId, t.membershipId),
  check("booking_push_endpoint_https", sql`${t.endpoint} like 'https://%'`),
]);

export const bookingPushLog = pgTable("booking_push_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull(),
  membershipId: uuid("membership_id").notNull(),
  appointmentId: uuid("appointment_id"),
  kind: varchar("kind", { length: 16 }).notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.membershipId], foreignColumns: [memberships.tenantId, memberships.id] }),
  unique("booking_push_log_appointment_kind_uq").on(t.appointmentId, t.kind),
  index("booking_push_log_member_idx").on(t.tenantId, t.membershipId, t.sentAt),
  check("booking_push_kind_valid", sql`${t.kind} in ('reminder_24h','reminder_2h','rebook','shop_cancel','moved','confirmed')`),
]);
/**
 * ENG-166 (DS-05): the erasure record, one row per erased shop, kept 6 years with the contract (Legal, 1 Nov). It is
 * Loynara's own record, not the shop's data: legal name, end date, export end, the contract facts copied in before the
 * erasure (who confirmed the end, when; Legal: copy first), rows deleted per table, the provider clean-up, and the owner's
 * name and business email for the text-form confirmation (AVV § 8 (2)). It is also the tombstone list a restore re-applies.
 * Append-only, except that the confirmation's sending is stamped once.
 */
export const shopErasures = pgTable("shop_erasures", {
  id: uuid("id").primaryKey().defaultRandom(),
  erasedTenantId: uuid("erased_tenant_id").notNull().unique(),
  legalName: varchar("legal_name", { length: 180 }).notNull(),
  endDate: date("end_date").notNull(),
  exportUntil: date("export_until").notNull(),
  actorUserId: text("actor_user_id").notNull(),
  contract: jsonb("contract").$type<Record<string, unknown>>().notNull(),
  rowCounts: jsonb("row_counts").$type<Record<string, number>>().notNull(),
  external: jsonb("external").$type<Record<string, unknown>>().notNull(),
  confirmationName: varchar("confirmation_name", { length: 200 }),
  confirmationEmail: varchar("confirmation_email", { length: 320 }),
  erasedAt: timestamp("erased_at", { withTimezone: true }).notNull().defaultNow(),
  /** Set with the erasure, only after the provider clean-up and the database both succeeded: the confirmation may go out. */
  confirmationSendableAt: timestamp("confirmation_sendable_at", { withTimezone: true }).notNull(),
  confirmationSentAt: timestamp("confirmation_sent_at", { withTimezone: true }),
});

/**
 * ENG-277: an owner's acceptance of the terms and the AVV at open sign-up (/register), one row per acceptance (Legal,
 * 20 Nov). Loynara's contract record: it survives the shop's erasure (ERASURE_KEEP), so no foreign keys. No IP, no
 * browser. Append-only: the only permitted change is setting tenant_id once, when the owner's shop is created (trigger).
 */
export const ownerAcceptances = pgTable("owner_acceptances", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id").notNull(),
  tenantId: uuid("tenant_id"),
  path: varchar("path", { length: 16 }).notNull().default("register"),
  termsVersion: varchar("terms_version", { length: 40 }).notNull(),
  avvVersion: varchar("avv_version", { length: 40 }).notNull(),
  privacyVersion: varchar("privacy_version", { length: 40 }).notNull(),
  textVersion: varchar("text_version", { length: 40 }).notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, (t) => [
  index("owner_acceptances_user_idx").on(t.userId),
  // ENG-339: 'booking' is a later AVV Fassung accepted in the app by the Inhaberkonto, always for its business.
  check("owner_acceptances_path_valid", sql`${t.path} = 'register' or (${t.path} = 'booking' and ${t.tenantId} is not null)`),
]);

/**
 * Finding 10 of the 22 Nov web audit: an owner's or staff member's passkeys, Better Auth's passkey plugin table, so its
 * names are the plugin's own (camelCase, quoted). Optional next to the password. Deleting the user (account removal,
 * shop erasure) removes them through the foreign key added by hand in the migration (the auth tables live in
 * drizzle/auth.sql, outside this schema).
 */
export const passkeys = pgTable("passkey", {
  id: text("id").primaryKey(),
  name: text("name"),
  publicKey: text("publicKey").notNull(),
  userId: text("userId").notNull(),
  credentialID: text("credentialID").notNull().unique(),
  counter: integer("counter").notNull(),
  deviceType: text("deviceType").notNull(),
  backedUp: boolean("backedUp").notNull(),
  transports: text("transports"),
  createdAt: timestamp("createdAt", { withTimezone: true }),
  aaguid: text("aaguid"),
}, (t) => [index("passkey_userId_idx").on(t.userId)]);

/**
 * Demo environment only (demo prospects design, 1 Dec 2026): the saved inputs of „Demo starten“ for a shop on the
 * operator's visit list. A prospect is never a tenant; selecting one runs createDemo with these values. Name and city
 * are the operator's own input, never Google's. The creator foreign key is added by hand in the migration (the auth
 * tables live in drizzle/auth.sql). Deleted after 90 days by the worker.
 */
export const demoProspects = pgTable("demo_prospects", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 180 }).notNull(),
  city: varchar("city", { length: 120 }).notNull(),
  templateId: varchar("template_id", { length: 20 }).notNull().default("other"),
  templateSource: varchar("template_source", { length: 10 }).notNull().default("default"),
  logoData: text("logo_data"),
  logoSource: varchar("logo_source", { length: 10 }),
  brandColor: varchar("brand_color", { length: 7 }),
  colorSource: varchar("color_source", { length: 10 }),
  rewardTitle: varchar("reward_title", { length: 180 }),
  rewardCost: integer("reward_cost"),
  visitOn: date("visit_on"),
  fetchStatus: varchar("fetch_status", { length: 12 }).notNull().default("pending"),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Scope change 1 Dec 2026: shops loaded from OpenStreetMap (ODbL, attribution under the list). source 'osm' means
  // name, address and website still follow the map; 'manual' means the operator's values win.
  website: text("website"),
  address: text("address"),
  osmId: text("osm_id"),
  source: varchar("source", { length: 10 }).notNull().default("manual"),
}, (t) => [uniqueIndex("demo_prospects_name_city_uq").on(sql`lower(${t.name})`, sql`lower(${t.city})`), uniqueIndex("demo_prospects_osm_id_uq").on(t.osmId)]);

/** „Kassel laden“: one row per city, the queued or last OpenStreetMap import (the demo worker runs it). */
export const demoProspectImports = pgTable("demo_prospect_imports", {
  city: varchar("city", { length: 120 }).primaryKey(),
  status: varchar("status", { length: 10 }).notNull(), // 'queued' | 'running' | 'done' | 'failed'
  requestedBy: text("requested_by").notNull(),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  loadedAt: timestamp("loaded_at", { withTimezone: true }),
  loadedCount: integer("loaded_count"),
  lastError: varchar("last_error", { length: 200 }),
});

