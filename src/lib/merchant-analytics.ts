import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { pool } from "@/db";
import type { PoolClient } from "pg";
import { DomainError, lastConfirmedStamp } from "./loyalty";
import { retentionScope, uuidPattern } from "./retention";
import type { DiaryDay, LocationDays } from "./overview-day";
import { WINBACK_WINDOW_DAYS } from "./wallet-message-rules";
import { visitSources } from "./demo-environment";
import { experienceFlag } from "./experience-flags";

export type AnalyticsWindowDays = 30 | 90;
/** W is 7 only for the weekly owner report's exact calendar week. */
export type MerchantAnalytics<W extends number = AnalyticsWindowDays> = {
  windowDays: W;
  from: string;
  asOf: string;
  /** Days and weeks are Berlin calendar days: the window is today and the days before it, the bars Monday weeks. */
  timezone: "Europe/Berlin";
  currentActiveCards: number;
  newCards: number;
  qualifyingCheckouts: number;
  participatingCards: number;
  repeatCards: number;
  /** Cards with a counted award whose previous counted award was at least 21 days earlier. */
  wonBack: number;
  issued: { stampUnits: number; pointUnits: number; awardActions: number };
  rewards: { redemptions: number; topTitles: Array<{ title: string; count: number }> };
  referrals: { attributed: number; qualified: number; reversed: number };
  campaignAttempts: { total: number; complete: number; suppressed: number; retry: number; failed: number; blocked: number };
  locationActivity: Array<{ locationId: string; name: string; awardActions: number; stampUnits: number; pointUnits: number }>;
  staffActivity: Array<{ userId: string; name: string; awardActions: number; stampUnits: number; pointUnits: number }>;
  series: Array<{ from: string; to: string; newCards: number; checkouts: number }>;
  countingRule: string;
  limits: { availableWindowsDays: [30, 90]; bucketDays: 7; topRewardTitles: 5 };
  /** Termin figures of the selected location; null while booking is off there, absent when no location was asked for. */
  booking?: BookingFigures | null;
};

/** By appointment start: today is the location's local day, the 30 days are today and the 29 local days before. */
export type BookingFigures = {
  locationName: string;
  appointmentsToday: number;
  done30: number;
  noShow30: number;
  /** done + no-show + late cancels: the appointments a no-show could have hit. */
  total30: number;
  /** Created in the 30 days from a rebook reminder (rebook_source_id). */
  rebooked30: number;
  /** Sum of the booked list prices of done appointments, an estimate, never cashed money. */
  listPriceMinor30: number;
  /** Purchase amounts the cashier typed for the uncorrected stamps of done appointments. */
  confirmedMinor30: number;
  upcoming7: number;
};

type MembershipCounts = { currentActiveCards: number; newCards: number };
type CheckoutCounts = { qualifyingCheckouts: number; participatingCards: number; repeatCards: number; stampUnits: number; pointUnits: number; awardActions: number };
type RedemptionCounts = { redemptions: number };
type TopTitle = { title: string; count: number };
type AttemptCounts = { status: string; count: number };
type ReferralCounts = { attributed: number; qualified: number; reversed: number };
type BucketCount = { bucket: number; count: number };

const BERLIN = "Europe/Berlin";
// Bars are Monday weeks in Berlin, the same on 30 and 90 Tage; bucket 0 is the week holding `from` ($2).
const firstMonday = (from: string) => `date_trunc('week', ${from}::timestamptz AT TIME ZONE '${BERLIN}')`;
const WEEK_BUCKET = (column: string) => `((((${column}) AT TIME ZONE '${BERLIN}')::date - ${firstMonday("$2")}::date) / 7)::int`;

// A checkout is one distinct server-accepted staff-award request on one card. All entries for a
// request must be reversed to stop that checkout counting; partial corrections
// continue to count the accepted checkout. Seed/referral credits never count, except the
// demo environment's sample visits (demo-environment visitSources).
const checkoutCte = () => `
  WITH accepted_awards AS (
    SELECT e.membership_id, e.request_id, e.created_at, e.delta, e.actor_user_id, e.location_id, p.type, e.source
    FROM ledger_entries e
    JOIN memberships m ON m.tenant_id = e.tenant_id AND m.id = e.membership_id
    JOIN programs p ON p.tenant_id = m.tenant_id AND p.id = m.program_id
    WHERE e.tenant_id = $1 AND e.created_at >= $2 AND e.created_at < $3
      AND e.kind = 'award' AND e.source in (${visitSources()})
      AND NOT EXISTS (
        SELECT 1 FROM ledger_entries undo
        WHERE undo.tenant_id = e.tenant_id AND undo.reversal_of_id = e.id
          AND undo.created_at < $3
      )
  )`;

/** Ergebnisse waits for real data (founder 24 Oct, Product 7 Nov): the whole business 14 days in and 20 confirmed bookings. */
export const RESULTS_GATE = { days: 14, bookings: 20 } as const;
/** `opensOn`: the Berlin day the 14 days are over (null before the first booking); `bookings`: confirmed now, over all time. */
export type ResultsGate = { open: boolean; bookings: number; needed: number; days: number; opensOn: string | null };

export async function getMerchantAnalytics(
  actorUserId: string,
  options: { windowDays: AnalyticsWindowDays; asOf?: Date; booking?: { locationId: string | null } },
  snapshot?: PoolClient,
): Promise<MerchantAnalytics & { gate: ResultsGate }> {
  if (options.windowDays !== 30 && options.windowDays !== 90) {
    throw new DomainError("INVALID_WINDOW", "Choose a 30 or 90 day window");
  }
  return inSnapshot(snapshot, async client => {
    // Ledger timestamps are assigned by PostgreSQL. Use its clock for live
    // reports so a freshly committed redemption cannot fall just after a host
    // clock that is slightly behind the database.
    const asOf = options.asOf ?? (await client.query<{ as_of: Date }>("SELECT now() AS as_of")).rows[0].as_of;
    if (!Number.isFinite(asOf.getTime())) throw new DomainError("INVALID_WINDOW", "Invalid report time");
    const [owner] = (await client.query<{ tenantId: string }>(
      `SELECT tenant_id AS "tenantId" FROM staff_roles WHERE user_id = $1 AND role = 'owner' AND active = true LIMIT 1`,
      [actorUserId],
    )).rows;
    if (!owner) throw new DomainError("FORBIDDEN", "Das darf nur die Inhaberin oder der Inhaber.");
    // „30 Tage“ is today and the 29 days before it, from Berlin midnight; 30 × 24 h would reach into a 31st day.
    const [{ from }] = (await client.query<{ from: Date }>(
      `SELECT (((($1::timestamptz AT TIME ZONE '${BERLIN}')::date - $2::int)::timestamp) AT TIME ZONE '${BERLIN}') AS "from"`,
      [asOf, options.windowDays - 1],
    )).rows;
    const report = { ...await readAnalytics(client, owner.tenantId, from, asOf, options.windowDays), gate: await resultsGate(client, owner.tenantId, asOf) };
    // The owner's selected location, else the oldest one, as in the rest of the owner area.
    const locationId = options.booking?.locationId && uuidPattern.test(options.booking.locationId) ? options.booking.locationId : null;
    return options.booking ? { ...report, booking: await bookingFigures(client, owner.tenantId, locationId, asOf) } : report;
  });
}

async function bookingFigures(client: PoolClient, tenantId: string, locationId: string | null, asOf: Date): Promise<BookingFigures | null> {
  const [row] = (await client.query<BookingFigures & { listPriceMinor30: string; confirmedMinor30: string }>(`
    WITH loc AS (
      SELECT l.id, l.name,
        ((($3::timestamptz AT TIME ZONE l.timezone)::date)::timestamp AT TIME ZONE l.timezone) AS today_from,
        (((($3::timestamptz AT TIME ZONE l.timezone)::date + 1)::timestamp) AT TIME ZONE l.timezone) AS today_to,
        (((($3::timestamptz AT TIME ZONE l.timezone)::date - ${SPEND_RECENT_DAYS - 1})::timestamp) AT TIME ZONE l.timezone) AS recent_from
      FROM locations l JOIN booking_settings s ON s.tenant_id = l.tenant_id AND s.location_id = l.id AND s.enabled
      WHERE l.tenant_id = $1 AND l.id = coalesce($2::uuid, (SELECT id FROM locations WHERE tenant_id = $1 ORDER BY created_at, id LIMIT 1))
    ), a AS (
      SELECT a.*, lower(a.during) AS start FROM booking_appointments a WHERE a.tenant_id = $1 AND a.location_id = (SELECT id FROM loc)
    )
    SELECT loc.name AS "locationName",
      count(*) FILTER (WHERE a.status IN ('requested','confirmed','done') AND a.start >= loc.today_from AND a.start < loc.today_to)::int AS "appointmentsToday",
      count(*) FILTER (WHERE a.status = 'done' AND a.start >= loc.recent_from AND a.start < $3)::int AS "done30",
      count(*) FILTER (WHERE a.status = 'no_show' AND a.start >= loc.recent_from AND a.start < $3)::int AS "noShow30",
      count(*) FILTER (WHERE (a.status IN ('done','no_show') OR (a.status = 'cancelled_by_customer' AND a.late_cancel)) AND a.start >= loc.recent_from AND a.start < $3)::int AS "total30",
      count(*) FILTER (WHERE a.rebook_source_id IS NOT NULL AND a.status NOT LIKE 'cancelled_%' AND a.created_at >= loc.recent_from AND a.created_at < $3)::int AS "rebooked30",
      coalesce(sum(a.price_minor) FILTER (WHERE a.status = 'done' AND a.start >= loc.recent_from AND a.start < $3), 0)::bigint::text AS "listPriceMinor30",
      coalesce(sum(pa.amount_minor) FILTER (WHERE a.status = 'done' AND a.start >= loc.recent_from AND a.start < $3 AND NOT EXISTS (
        SELECT 1 FROM ledger_entries undo WHERE undo.tenant_id = a.tenant_id AND undo.reversal_of_id = a.done_ledger_entry_id AND undo.created_at < $3
      )), 0)::bigint::text AS "confirmedMinor30",
      count(*) FILTER (WHERE a.status IN ('requested','confirmed') AND a.start >= $3 AND a.start < $3::timestamptz + interval '7 days')::int AS "upcoming7"
    FROM loc LEFT JOIN a ON true
      LEFT JOIN purchase_awards pa ON pa.tenant_id = a.tenant_id AND pa.ledger_entry_id = a.done_ledger_entry_id
    GROUP BY loc.id, loc.name, loc.today_from, loc.today_to, loc.recent_from
  `, [tenantId, locationId, asOf])).rows;
  return row ? { ...row, listPriceMinor30: Number(row.listPriceMinor30), confirmedMinor30: Number(row.confirmedMinor30) } : null;
}

/**
 * Product's ENG-087 rule (Design, 3 Dec): the days count from the business's first confirmed booking (Berlin day), the
 * bookings across all locations with the house counting rule. One-way: open once 20 bookings stood at any moment from
 * the 14th day on, so a later correction does not close it again. Derived from the append-only ledger, nothing stored.
 * shortcut: re-counts at every booking since day 14 (quadratic per shop), fine at pilot size; store the opening time if it gets slow.
 */
async function resultsGate(client: PoolClient, tenantId: string, asOf: Date): Promise<ResultsGate> {
  const [row] = (await client.query<{ bookings: number; opensOn: string | null; open: boolean }>(`
    WITH awards AS (
      SELECT e.membership_id, e.request_id, e.created_at,
        (SELECT min(undo.created_at) FROM ledger_entries undo WHERE undo.tenant_id = e.tenant_id AND undo.reversal_of_id = e.id) AS undone_at
      FROM ledger_entries e
      WHERE e.tenant_id = $1 AND e.kind = 'award' AND e.source in (${visitSources()}) AND e.created_at < $2
    ), start AS (
      SELECT (min(created_at) AT TIME ZONE '${BERLIN}')::date AS day FROM awards
    ), moments AS (
      SELECT ((day + ${RESULTS_GATE.days})::timestamp AT TIME ZONE '${BERLIN}') AS t FROM start
      UNION ALL SELECT a.created_at FROM awards a, start WHERE a.created_at >= ((start.day + ${RESULTS_GATE.days})::timestamp AT TIME ZONE '${BERLIN}')
    )
    SELECT
      (SELECT count(*) FROM (SELECT DISTINCT membership_id, request_id FROM awards WHERE undone_at IS NULL OR undone_at >= $2) r)::int AS bookings,
      (SELECT (day + ${RESULTS_GATE.days})::text FROM start) AS "opensOn",
      EXISTS (SELECT 1 FROM moments m WHERE m.t < $2 AND (SELECT count(*) FROM (SELECT DISTINCT membership_id, request_id FROM awards
        WHERE created_at <= m.t AND (undone_at IS NULL OR undone_at > m.t)) r) >= ${RESULTS_GATE.bookings}) AS open
  `, [tenantId, asOf])).rows;
  return { open: row.open, bookings: row.bookings, needed: RESULTS_GATE.bookings, days: RESULTS_GATE.days, opensOn: row.opensOn };
}

/** The same figures for an exact [from, to) window, e.g. a Berlin calendar week. Callers check access themselves. */
export function getTenantWindowAnalytics(tenantId: string, from: Date, to: Date) {
  return inSnapshot(undefined, client => readAnalytics(client, tenantId, from, to, 7));
}

async function inSnapshot<T>(snapshot: PoolClient | undefined, read: (client: PoolClient) => Promise<T>): Promise<T> {
  if (snapshot) return read(snapshot);
  const client = await pool.connect();
  let discardClient = false;
  try {
    // Related aggregates and their labels describe the same committed state.
    // Read-only MVCC neither locks award writers nor calls providers.
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout = '5s'");
    const result = await read(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { discardClient = true; }
    throw error;
  } finally {
    client.release(discardClient);
  }
}

async function readAnalytics<W extends number>(client: PoolClient, tenantId: string, from: Date, asOf: Date, windowDays: W): Promise<MerchantAnalytics<W>> {
    const params = [tenantId, from, asOf];
    const [members, checkout, redemption, titles, attempts, referralCounts, membershipBuckets, checkoutBuckets, staffActivity, locationActivity, wonBack, weeks] = await Promise.all([
      client.query<MembershipCounts>(`
        SELECT
          count(*) FILTER (WHERE created_at < $3 AND (closed_at IS NULL OR closed_at >= $3))::int AS "currentActiveCards",
          count(*) FILTER (WHERE created_at >= $2 AND created_at < $3)::int AS "newCards"
        FROM memberships WHERE tenant_id = $1
      `, params),
      client.query<CheckoutCounts>(`${checkoutCte()}, per_card AS (
        SELECT membership_id, count(DISTINCT request_id)::int AS checkouts
        FROM accepted_awards GROUP BY membership_id
      )
      SELECT
        (SELECT count(*) FROM (SELECT DISTINCT membership_id, request_id FROM accepted_awards) requests)::int AS "qualifyingCheckouts",
        (SELECT count(*) FROM per_card)::int AS "participatingCards",
        (SELECT count(*) FROM per_card WHERE checkouts >= 2)::int AS "repeatCards",
        coalesce((SELECT sum(delta) FROM accepted_awards WHERE type = 'stamp'), 0)::int AS "stampUnits",
        coalesce((SELECT sum(delta) FROM accepted_awards WHERE type = 'points'), 0)::int AS "pointUnits",
        (SELECT count(*) FROM accepted_awards)::int AS "awardActions"
      `, params),
      client.query<RedemptionCounts>(`
        SELECT count(*)::int AS redemptions FROM ledger_entries e
        WHERE e.tenant_id = $1 AND e.kind = 'redeem' AND e.created_at >= $2 AND e.created_at < $3
          AND NOT EXISTS (
            SELECT 1 FROM ledger_entries undo WHERE undo.tenant_id = e.tenant_id
              AND undo.reversal_of_id = e.id AND undo.created_at < $3
          )
      `, params),
      client.query<TopTitle>(`
        SELECT r.reward_title AS title, count(*)::int AS count
        FROM ledger_entries e
        JOIN redemptions r ON r.tenant_id = e.tenant_id AND r.ledger_entry_id = e.id
        WHERE e.tenant_id = $1 AND e.kind = 'redeem' AND e.created_at >= $2 AND e.created_at < $3
          AND NOT EXISTS (
            SELECT 1 FROM ledger_entries undo WHERE undo.tenant_id = e.tenant_id
              AND undo.reversal_of_id = e.id AND undo.created_at < $3
          )
        GROUP BY r.reward_title ORDER BY count DESC, r.reward_title LIMIT 5
      `, params),
      client.query<AttemptCounts>(`
        SELECT status, count(*)::int AS count FROM campaign_attempts
        WHERE tenant_id = $1 AND created_at >= $2 AND created_at < $3
        GROUP BY status
      `, params),
      client.query<ReferralCounts>(`
        SELECT
          count(*) FILTER (WHERE created_at >= $2 AND created_at < $3)::int AS attributed,
          count(*) FILTER (WHERE qualified_at >= $2 AND qualified_at < $3)::int AS qualified,
          count(*) FILTER (WHERE reversed_at >= $2 AND reversed_at < $3)::int AS reversed
        FROM referrals WHERE tenant_id = $1
      `, params),
      client.query<BucketCount>(`
        SELECT ${WEEK_BUCKET("created_at")} AS bucket,
          count(*)::int AS count
        FROM memberships WHERE tenant_id = $1 AND created_at >= $2 AND created_at < $3
        GROUP BY bucket
      `, params),
      client.query<BucketCount>(`${checkoutCte()}, checkout_first AS (
        SELECT membership_id, request_id, min(created_at) AS first_at
        FROM accepted_awards GROUP BY membership_id, request_id
      )
        SELECT ${WEEK_BUCKET("first_at")} AS bucket,
          count(*)::int AS count
        FROM checkout_first GROUP BY bucket
      `, params),
      client.query<MerchantAnalytics["staffActivity"][number]>(`${checkoutCte()}
        SELECT a.actor_user_id AS "userId", u.name,
          count(*)::int AS "awardActions",
          coalesce(sum(a.delta) FILTER (WHERE a.type = 'stamp'), 0)::int AS "stampUnits",
          coalesce(sum(a.delta) FILTER (WHERE a.type = 'points'), 0)::int AS "pointUnits"
        FROM accepted_awards a JOIN "user" u ON u.id = a.actor_user_id
        -- The demo's sample visits count in the totals, never as a person's bookings.
        WHERE a.source <> 'synthetic_seed'
        GROUP BY a.actor_user_id, u.name ORDER BY u.name, a.actor_user_id
      `, params),
      client.query<MerchantAnalytics["locationActivity"][number]>(`${checkoutCte()}, activity AS (
        SELECT location_id, count(*)::int AS award_actions,
          coalesce(sum(delta) FILTER (WHERE type = 'stamp'), 0)::int AS stamp_units,
          coalesce(sum(delta) FILTER (WHERE type = 'points'), 0)::int AS point_units
        FROM accepted_awards GROUP BY location_id
      )
        SELECT l.id AS "locationId", l.name,
          coalesce(a.award_actions, 0)::int AS "awardActions",
          coalesce(a.stamp_units, 0)::int AS "stampUnits",
          coalesce(a.point_units, 0)::int AS "pointUnits"
        FROM locations l LEFT JOIN activity a ON a.location_id = l.id
        WHERE l.tenant_id = $1 ORDER BY l.name, l.id
      `, params),
      // Won back: a counted award in the window whose card's previous counted award was 21 days (504 hours) or more
      // earlier. Hours, not days, so the gap does not depend on the session time zone or a DST change.
      client.query<{ wonBack: number }>(`${checkoutCte()}
        SELECT count(DISTINCT a.membership_id)::int AS "wonBack"
        FROM accepted_awards a
        CROSS JOIN LATERAL (
          SELECT max(e.created_at) AS previous_at FROM ledger_entries e
          WHERE e.tenant_id = $1 AND e.membership_id = a.membership_id AND e.created_at < a.created_at
            AND e.kind = 'award' AND e.source in (${visitSources()})
            AND NOT EXISTS (
              SELECT 1 FROM ledger_entries undo
              WHERE undo.tenant_id = e.tenant_id AND undo.reversal_of_id = e.id AND undo.created_at < $3
            )
        ) previous
        WHERE previous.previous_at <= a.created_at - interval '504 hours'
      `, params),
      // Each week cut to the window; only the first and the last can be short.
      client.query<{ from: Date; to: Date }>(`
        SELECT greatest(start, $1::timestamptz) AS "from", least(next, $2::timestamptz) AS "to" FROM (
          SELECT (${firstMonday("$1")} + k * interval '7 days') AT TIME ZONE '${BERLIN}' AS start,
            (${firstMonday("$1")} + (k + 1) * interval '7 days') AT TIME ZONE '${BERLIN}' AS next
          FROM generate_series(0, $3::int) k
        ) week WHERE start < $2 ORDER BY start
      `, [from, asOf, Math.ceil(windowDays / 7) + 1]),
    ]);

    const perBucketCards = new Map(membershipBuckets.rows.map(row => [row.bucket, row.count]));
    const perBucketCheckouts = new Map(checkoutBuckets.rows.map(row => [row.bucket, row.count]));
    const series = weeks.rows.map((week, index) => ({
      from: week.from.toISOString(),
      to: week.to.toISOString(),
      newCards: perBucketCards.get(index) ?? 0,
      checkouts: perBucketCheckouts.get(index) ?? 0,
    }));
    const attemptCount = { total: 0, complete: 0, suppressed: 0, retry: 0, failed: 0, blocked: 0 };
    for (const row of attempts.rows) {
      if (row.status in attemptCount && row.status !== "total") {
        attemptCount[row.status as Exclude<keyof typeof attemptCount, "total">] = row.count;
        attemptCount.total += row.count;
      }
    }

    return {
      windowDays, from: from.toISOString(), asOf: asOf.toISOString(), timezone: BERLIN,
      currentActiveCards: members.rows[0].currentActiveCards,
      newCards: members.rows[0].newCards,
      qualifyingCheckouts: checkout.rows[0].qualifyingCheckouts,
      participatingCards: checkout.rows[0].participatingCards,
      repeatCards: checkout.rows[0].repeatCards,
      wonBack: wonBack.rows[0].wonBack,
      issued: {
        stampUnits: checkout.rows[0].stampUnits,
        pointUnits: checkout.rows[0].pointUnits,
        awardActions: checkout.rows[0].awardActions,
      },
      rewards: { redemptions: redemption.rows[0].redemptions, topTitles: titles.rows },
      referrals: referralCounts.rows[0],
      campaignAttempts: attemptCount,
      series,
      staffActivity: staffActivity.rows,
      locationActivity: locationActivity.rows,
      countingRule: "Eine Buchung zählt, wenn dein Team sie bestätigt hat und sie nicht vollständig korrigiert wurde. Offline gemachte Buchungen zählen erst, wenn sie übertragen sind. Wiederkehrend heißt: mindestens zwei solche Buchungen im gewählten Zeitraum. Zurückgewonnen heißt: eine Buchung mindestens 21 Tage nach der vorherigen derselben Karte. Stempel und Punkte zählen getrennt. Bei Empfehlungen zählt jeder Schritt (Anmeldung, Bonus, Korrektur) an seinem eigenen Tag.",
      limits: { availableWindowsDays: [30, 90], bucketDays: 7, topRewardTitles: 5 },
    };
}

export type SpendFigures = {
  /** Counted visits: distinct staff-award requests per card, as in the checkout rule above. */
  visits: number;
  /** Confirmed purchase amounts plus, for visits without one, the programme's average; integer minor units. */
  spentMinor: number;
  realMinor: number;
  estimatedMinor: number;
  /** Visits without a purchase amount whose programme has no average entered: counted, not priced. */
  unpricedVisits: number;
  averagePerVisitMinor: number | null;
  /** Spend of cards that joined inside the window; null for the since-start figure. */
  newCardMinor: number | null;
  returningCardMinor: number | null;
};
/**
 * ENG-095: customers back with the win-back bonus or new on a referral, last 30 local days (rules: Product, 27 Oct). Each
 * card counts once, in the line of its earliest trigger, so the lines add up to `customers`; every trigger booking counts
 * in `bookings` and `revenue`. Revenue is the till amount of those bookings only, for points programmes; stamp
 * programmes get null. Null for the whole block until the location has had a brought customer in the last 90 local days.
 */
export type BroughtCustomers = {
  customers: number;
  winback: number;
  referral: number;
  bookings: number;
  revenue: { amountMinor: number; pricedBookings: number } | null;
};
export type MerchantSpend = {
  asOf: string;
  currency: string;
  overall: { recent: SpendFigures; total: SpendFigures };
  locations: Array<{ locationId: string; name: string; recentFrom: string; recent: SpendFigures; total: SpendFigures; brought: BroughtCustomers | null }>;
};
type SpendRow = { locationId: string; name: string; recentFrom: Date; period: "recent" | "total"; visits: number; pricedVisits: number; estimatedVisits: number; realMinor: string; estimatedMinor: string; newCardMinor: string };
type BroughtRow = { locationId: string; gate: number; points: boolean } & Omit<BroughtCustomers, "revenue"> & { pricedBookings: number; amountMinor: string };
type SpendSums = { visits: number; priced: number; estimated: number; real: bigint; estimatedMinor: bigint; newCard: bigint | null };

export const SPEND_RECENT_DAYS = 30;
const BROUGHT_GATE_DAYS = 90;
const ZERO = BigInt(0), TWO = BigInt(2);

/**
 * "Spent by your Loynara customers" for the last 30 local calendar days (today and the 29 before, in each location's
 * time zone, so a DST change moves no visit across the edge) and since the start. Real amounts come from the purchase
 * row of each counted, uncorrected award; a reversal removes its entry's amount, so a corrected-and-rebooked purchase
 * counts the rebooked amount. Bonus sources never count. Visits without a purchase row are estimated with the
 * programme's average (null = counted but unpriced).
 */
export async function getMerchantSpend(actorUserId: string, options: { asOf?: Date } = {}): Promise<MerchantSpend> {
  return inSnapshot(undefined, async client => {
    const asOf = options.asOf ?? (await client.query<{ as_of: Date }>("SELECT now() AS as_of")).rows[0].as_of;
    if (!Number.isFinite(asOf.getTime())) throw new DomainError("INVALID_WINDOW", "Invalid report time");
    const [owner] = (await client.query<{ tenantId: string; currency: string }>(
      `SELECT r.tenant_id AS "tenantId", t.currency FROM staff_roles r JOIN tenants t ON t.id = r.tenant_id
       WHERE r.user_id = $1 AND r.role = 'owner' AND r.active = true LIMIT 1`,
      [actorUserId],
    )).rows;
    if (!owner) throw new DomainError("FORBIDDEN", "Das darf nur die Inhaberin oder der Inhaber.");
    const { rows } = await client.query<SpendRow>(`
      WITH loc AS (
        SELECT l.id, l.name,
          (((($2::timestamptz AT TIME ZONE l.timezone)::date - ${SPEND_RECENT_DAYS - 1})::timestamp) AT TIME ZONE l.timezone) AS recent_from
        FROM locations l WHERE l.tenant_id = $1
      ), counted AS (
        SELECT e.location_id, e.membership_id, e.request_id, e.created_at, m.created_at AS card_created_at,
          pa.amount_minor, p.average_visit_spend_minor AS average
        FROM ledger_entries e
        JOIN memberships m ON m.tenant_id = e.tenant_id AND m.id = e.membership_id
        JOIN programs p ON p.tenant_id = m.tenant_id AND p.id = m.program_id
        LEFT JOIN purchase_awards pa ON pa.tenant_id = e.tenant_id AND pa.ledger_entry_id = e.id
        WHERE e.tenant_id = $1 AND e.created_at < $2
          AND e.kind = 'award' AND e.source in (${visitSources()})
          AND NOT EXISTS (
            SELECT 1 FROM ledger_entries undo
            WHERE undo.tenant_id = e.tenant_id AND undo.reversal_of_id = e.id AND undo.created_at < $2
          )
      ), visits AS (
        SELECT location_id, min(created_at) AS at, min(card_created_at) AS card_created_at,
          sum(amount_minor)::bigint AS real_minor, max(average) AS average
        FROM counted GROUP BY location_id, membership_id, request_id
      )
      SELECT l.id AS "locationId", l.name, l.recent_from AS "recentFrom", w.period,
        count(v.at)::int AS visits,
        count(v.real_minor)::int AS "pricedVisits",
        count(v.average) FILTER (WHERE v.real_minor IS NULL)::int AS "estimatedVisits",
        coalesce(sum(v.real_minor), 0)::bigint::text AS "realMinor",
        coalesce(sum(v.average) FILTER (WHERE v.real_minor IS NULL), 0)::bigint::text AS "estimatedMinor",
        coalesce(sum(coalesce(v.real_minor, v.average)) FILTER (WHERE v.card_created_at >= l.recent_from), 0)::bigint::text AS "newCardMinor"
      FROM loc l
      CROSS JOIN (VALUES ('recent'), ('total')) w(period)
      LEFT JOIN visits v ON v.location_id = l.id AND (w.period = 'total' OR v.at >= l.recent_from)
      GROUP BY l.id, l.name, l.recent_from, w.period
      ORDER BY l.name, l.id, w.period
    `, [owner.tenantId, asOf]);

    const brought = await broughtCustomers(client, owner.tenantId, asOf);

    const sums = (list: SpendRow[], period: SpendRow["period"]): SpendSums => list.filter(row => row.period === period).reduce<SpendSums>((sum, row) => ({
      visits: sum.visits + row.visits, priced: sum.priced + row.pricedVisits, estimated: sum.estimated + row.estimatedVisits,
      real: sum.real + BigInt(row.realMinor), estimatedMinor: sum.estimatedMinor + BigInt(row.estimatedMinor),
      newCard: period === "recent" ? (sum.newCard ?? ZERO) + BigInt(row.newCardMinor) : null,
    }), { visits: 0, priced: 0, estimated: 0, real: ZERO, estimatedMinor: ZERO, newCard: null });
    const ids = [...new Set(rows.map(row => row.locationId))];
    return {
      asOf: asOf.toISOString(),
      currency: owner.currency,
      overall: { recent: spendFigures(sums(rows, "recent")), total: spendFigures(sums(rows, "total")) },
      locations: ids.map(id => {
        const own = rows.filter(row => row.locationId === id);
        const b = brought.get(id);
        return {
          locationId: id, name: own[0].name, recentFrom: own[0].recentFrom.toISOString(), recent: spendFigures(sums(own, "recent")), total: spendFigures(sums(own, "total")),
          brought: b && b.gate > 0 ? { customers: b.customers, winback: b.winback, referral: b.referral, bookings: b.bookings, revenue: b.points ? { amountMinor: Number(b.amountMinor), pricedBookings: b.pricedBookings } : null } : null,
        };
      }),
    };
  });
}

/**
 * The ENG-095 triggers per location. A win-back trigger is a booking (card + request) that carries an uncorrected
 * `winback_bonus` and a confirmed staff award; a referral trigger is the referred card's qualifying booking while the
 * referral stands (a correction or the referral review sets it to reversed). The referrer never counts, and neither do
 * the other bonus sources or bookings after a message. Same local-day window and correction rule as the spend above.
 */
async function broughtCustomers(client: PoolClient, tenantId: string, asOf: Date): Promise<Map<string, BroughtRow>> {
  const { rows } = await client.query<BroughtRow>(`
    WITH loc AS (
      SELECT l.id,
        (((($2::timestamptz AT TIME ZONE l.timezone)::date - ${SPEND_RECENT_DAYS - 1})::timestamp) AT TIME ZONE l.timezone) AS recent_from,
        (((($2::timestamptz AT TIME ZONE l.timezone)::date - ${BROUGHT_GATE_DAYS - 1})::timestamp) AT TIME ZONE l.timezone) AS gate_from,
        EXISTS (SELECT 1 FROM programs p WHERE p.tenant_id = l.tenant_id AND p.location_id = l.id AND p.status = 'active' AND p.type = 'points') AS points
      FROM locations l WHERE l.tenant_id = $1
    ), trig AS (
      SELECT e.location_id, e.membership_id, e.request_id, e.created_at AS at, 'winback' AS line
      FROM ledger_entries e
      WHERE e.tenant_id = $1 AND e.created_at >= (SELECT min(gate_from) FROM loc) AND e.created_at < $2
        AND e.kind = 'award' AND e.source = 'winback_bonus' AND ${NOT_REVERSED("$2")}
      UNION ALL
      SELECT e.location_id, e.membership_id, e.request_id, e.created_at, 'referral'
      FROM referrals r JOIN ledger_entries e ON e.tenant_id = r.tenant_id AND e.id = r.qualifying_entry_id
      WHERE r.tenant_id = $1 AND r.status = 'qualified' AND e.created_at >= (SELECT min(gate_from) FROM loc) AND e.created_at < $2
        AND ${STAFF_AWARD()} AND ${NOT_REVERSED("$2")}
    ), visit AS (
      -- The booking's confirmed staff awards: none left means the trigger is gone; their till amounts are its revenue.
      SELECT t.location_id, t.membership_id, t.request_id, min(t.at) AS at, (array_agg(t.line ORDER BY t.at, t.line))[1] AS line, s.amount
      FROM trig t JOIN loc l ON l.id = t.location_id
      CROSS JOIN LATERAL (
        SELECT count(*) AS awards, sum(pa.amount_minor)::bigint AS amount
        FROM ledger_entries e LEFT JOIN purchase_awards pa ON pa.tenant_id = e.tenant_id AND pa.ledger_entry_id = e.id
        WHERE e.tenant_id = $1 AND e.membership_id = t.membership_id AND e.request_id = t.request_id AND e.created_at < $2
          AND ${STAFF_AWARD()} AND ${NOT_REVERSED("$2")}
      ) s
      WHERE t.at >= l.gate_from AND s.awards > 0
      GROUP BY t.location_id, t.membership_id, t.request_id, s.amount
    ), recent AS (
      SELECT v.* FROM visit v JOIN loc l ON l.id = v.location_id WHERE v.at >= l.recent_from
    ), card AS (
      SELECT location_id, membership_id, (array_agg(line ORDER BY at, line))[1] AS line FROM recent GROUP BY location_id, membership_id
    )
    SELECT l.id AS "locationId", l.points,
      (SELECT count(*) FROM visit v WHERE v.location_id = l.id)::int AS gate,
      (SELECT count(*) FROM card c WHERE c.location_id = l.id)::int AS customers,
      (SELECT count(*) FROM card c WHERE c.location_id = l.id AND c.line = 'winback')::int AS winback,
      (SELECT count(*) FROM card c WHERE c.location_id = l.id AND c.line = 'referral')::int AS referral,
      (SELECT count(*) FROM recent r WHERE r.location_id = l.id)::int AS bookings,
      (SELECT count(r.amount) FROM recent r WHERE r.location_id = l.id)::int AS "pricedBookings",
      (SELECT coalesce(sum(r.amount), 0) FROM recent r WHERE r.location_id = l.id)::bigint::text AS "amountMinor"
    FROM loc l
  `, [tenantId, asOf]);
  return new Map(rows.map(row => [row.locationId, row]));
}

function spendFigures(sum: SpendSums): SpendFigures {
  const spent = sum.real + sum.estimatedMinor;
  const pricedVisits = BigInt(sum.priced + sum.estimated);
  return {
    visits: sum.visits,
    spentMinor: Number(spent),
    realMinor: Number(sum.real),
    estimatedMinor: Number(sum.estimatedMinor),
    unpricedVisits: sum.visits - sum.priced - sum.estimated,
    // Integer half-up rounding over priced visits only, so unpriced visits do not pull the average down.
    averagePerVisitMinor: pricedVisits === ZERO ? null : Number((TWO * spent + pricedVisits) / (TWO * pricedVisits)),
    newCardMinor: sum.newCard === null ? null : Number(sum.newCard),
    returningCardMinor: sum.newCard === null ? null : Number(spent - sum.newCard),
  };
}

/** Redemptions and welcome-back bonuses count when not reversed by the window's end, like checkouts. */
type LocationCounts = { newCards: number; qualifyingCheckouts: number; repeatCards: number; redemptions: number; winbacks: number };
export type LocationAnalytics = LocationDays & {
  locationId: string;
  windowDays: 30;
  from: string;
  asOf: string;
  /** The three Übersicht numbers for this location: cards of its programmes that joined, and checkouts booked at its till. */
  current: LocationCounts;
  /** The 30 days before, only once the location's programme has run a full previous period (60 days); else null. */
  previous: LocationCounts | null;
  /**
   * Whether the win-back bonus is on (switched on, with a bonus) and how many cards are inside its window, wherever the
   * location runs a programme; else null. Counts only, for every reader of this read: the bonus has run without Wallet
   * messages since ENG-089 (ENG-112).
   */
  winback: { enabled: boolean; inWindow: number } | null;
  /** The weekly line, present only while OWNER_WEEKLY_LINE_ENABLED is on: Monday (the location's time zone) to now. */
  week?: { from: string; bookings: number; returning: number; newCards: number };
};

const LOCATION_WINDOW_DAYS = 30;

/**
 * The Übersicht's 30-day figures for one location, for owners (any location of their business) and managers (their own
 * location only), with the same counting rule and rolling window as getMerchantAnalytics. Cashiers get FORBIDDEN.
 */
export async function getLocationAnalytics(actorUserId: string, options: { locationId: string; asOf?: Date }): Promise<LocationAnalytics> {
  if (!uuidPattern.test(options.locationId)) throw new DomainError("NOT_FOUND", "Diesen Standort haben wir nicht gefunden. Bitte lade die Seite neu.");
  return inSnapshot(undefined, async client => {
    const asOf = options.asOf ?? (await client.query<{ as_of: Date }>("SELECT now() AS as_of")).rows[0].as_of;
    if (!Number.isFinite(asOf.getTime())) throw new DomainError("INVALID_WINDOW", "Invalid report time");
    const scope = await retentionScope(actorUserId, options.locationId, client);
    const locationId = scope.locationId!;
    const from = new Date(asOf.getTime() - LOCATION_WINDOW_DAYS * 86_400_000);
    const before = new Date(from.getTime() - LOCATION_WINDOW_DAYS * 86_400_000);
    const [program] = (await client.query<{ id: string; fullPeriod: boolean; winbackOn: boolean; winbackDays: number; effectiveAt: Date }>(`
      SELECT id, effective_at <= $3 AS "fullPeriod", winback_enabled AND winback_bonus > 0 AS "winbackOn",
        winback_days AS "winbackDays", effective_at AS "effectiveAt"
      FROM programs WHERE tenant_id = $1 AND location_id = $2 AND status = 'active'
    `, [scope.tenantId, locationId, before])).rows;
    // "On" as at the counter: switched on without a bonus gives nothing, so it never reads as „bekommen den Bonus“.
    const winback = program
      ? { enabled: program.winbackOn, inWindow: program.winbackOn ? await cardsInWinbackWindow(client, scope.tenantId, program.id, asOf) : 0 }
      : null;
    return {
      locationId, windowDays: LOCATION_WINDOW_DAYS, from: from.toISOString(), asOf: asOf.toISOString(),
      current: await locationCounts(client, scope.tenantId, locationId, from, asOf),
      previous: program?.fullPeriod ? await locationCounts(client, scope.tenantId, locationId, before, from) : null,
      winback,
      ...await locationDays(client, scope.tenantId, locationId, asOf, program?.effectiveAt ?? null),
      winbackSetting: program ? { enabled: program.winbackOn, days: program.winbackDays } : null,
      ...(experienceFlag("OWNER_WEEKLY_LINE_ENABLED") ? { week: await locationWeek(client, scope.tenantId, locationId, asOf) } : {}),
    };
  });
}

const STAFF_AWARD = () => `e.kind = 'award' AND e.source IN (${visitSources()})`;
const NOT_REVERSED = (until: string) => `NOT EXISTS (SELECT 1 FROM ledger_entries u WHERE u.tenant_id = e.tenant_id AND u.reversal_of_id = e.id AND u.created_at < ${until})`;
const DIARY_DAYS = 10;
const DIARY_ENTRIES = 50;

/**
 * ENG-085: bookings per local day at one till for the board's strip and headline, the first and last booking, and the
 * diary. Local days come from the location's time zone in PostgreSQL, so a clock change never moves a day boundary.
 * Counts and stamp/point amounts only (amounts a manager already sees in /api/me and the card timeline): no euros, no
 * card ids, no times below the day.
 */
async function locationDays(client: PoolClient, tenantId: string, locationId: string, asOf: Date, effectiveAt: Date | null): Promise<Omit<LocationDays, "winbackSetting">> {
  const [bounds] = (await client.query<{ timezone: string; today: string; stripFrom: Date; todayFrom: Date; diaryFrom: Date; lastFrom: Date; startedOn: string | null }>(`
    SELECT l.timezone, ($3::timestamptz AT TIME ZONE l.timezone)::date::text AS today,
      ((($3::timestamptz AT TIME ZONE l.timezone)::date - 90)::timestamp AT TIME ZONE l.timezone) AS "lastFrom",
      ($4::timestamptz AT TIME ZONE l.timezone)::date::text AS "startedOn",
      ((($3::timestamptz AT TIME ZONE l.timezone)::date - 15)::timestamp AT TIME ZONE l.timezone) AS "stripFrom",
      (($3::timestamptz AT TIME ZONE l.timezone)::date::timestamp AT TIME ZONE l.timezone) AS "todayFrom",
      ((($3::timestamptz AT TIME ZONE l.timezone)::date - 29)::timestamp AT TIME ZONE l.timezone) AS "diaryFrom"
    FROM locations l WHERE l.tenant_id = $1 AND l.id = $2
  `, [tenantId, locationId, asOf, effectiveAt])).rows;
  const where = `e.tenant_id = $1 AND e.location_id = $2`;
  const [perDay, edges, diary] = await Promise.all([
    client.query<{ date: string; bookings: number }>(`
      SELECT (e.created_at AT TIME ZONE $3)::date::text AS date, count(DISTINCT (e.membership_id, e.request_id))::int AS bookings
      FROM ledger_entries e
      WHERE ${where} AND ${STAFF_AWARD()} AND e.created_at >= $4 AND e.created_at < $5 AND ${NOT_REVERSED("$6")}
      GROUP BY 1
    `, [tenantId, locationId, bounds.timezone, bounds.stripFrom, bounds.todayFrom, asOf]),
    // Bounded to 90 local days (no index on location and time yet, ENG-088); beyond that the board says „vor über 90 Tagen“.
    client.query<{ last: string | null }>(`
      SELECT (e.created_at AT TIME ZONE $3)::date::text AS last FROM ledger_entries e
      WHERE ${where} AND ${STAFF_AWARD()} AND e.created_at >= $5 AND e.created_at < $4 AND ${NOT_REVERSED("$4")}
      ORDER BY e.created_at DESC LIMIT 1
    `, [tenantId, locationId, bounds.timezone, asOf, bounds.lastFrom]),
    // Staff awards, redemptions, and the corrections of either, each its own entry (never netted).
    client.query<{ date: string; bookings: number; units: number; entries: number; list: Array<{ kind: string; delta: number }> }>(`
      WITH ev AS (
        SELECT (e.created_at AT TIME ZONE $3)::date AS day, e.created_at, e.id, e.kind, e.delta, e.membership_id, e.request_id,
          (e.kind = 'award' AND ${NOT_REVERSED("$5")}) AS counted
        FROM ledger_entries e
        WHERE ${where} AND e.created_at >= $4 AND e.created_at < $5
          AND ((${STAFF_AWARD()}) OR e.kind = 'redeem' OR (e.kind = 'reversal' AND EXISTS (
            SELECT 1 FROM ledger_entries o WHERE o.tenant_id = e.tenant_id AND o.id = e.reversal_of_id
              AND (o.kind = 'redeem' OR (o.kind = 'award' AND o.source IN (${visitSources()}))))))
      ), days AS (
        SELECT day, count(DISTINCT (membership_id, request_id)) FILTER (WHERE counted)::int AS bookings,
          coalesce(sum(delta) FILTER (WHERE counted), 0)::int AS units, count(*)::int AS entries
        FROM ev GROUP BY day ORDER BY day DESC LIMIT ${DIARY_DAYS}
      ), ranked AS (
        SELECT ev.day, ev.kind, ev.delta, row_number() OVER (PARTITION BY ev.day ORDER BY ev.created_at, ev.id) AS n FROM ev JOIN days USING (day)
      )
      SELECT d.day::text AS date, d.bookings, d.units, d.entries,
        coalesce((SELECT json_agg(json_build_object('kind', r.kind, 'delta', r.delta) ORDER BY r.n) FROM ranked r WHERE r.day = d.day AND r.n <= ${DIARY_ENTRIES}), '[]') AS list
      FROM days d ORDER BY d.day DESC
    `, [tenantId, locationId, bounds.timezone, bounds.diaryFrom, asOf]),
  ]);
  const counted = new Map(perDay.rows.map(row => [row.date, row.bookings]));
  const todayNoon = new Date(`${bounds.today}T12:00:00Z`).getTime();
  const days = Array.from({ length: 15 }, (_, index) => new Date(todayNoon - (15 - index) * 86_400_000).toISOString().slice(0, 10))
    .map(date => ({ date, bookings: counted.get(date) ?? 0 }));
  const kindOf = (kind: string): DiaryDay["entries"][number]["kind"] => kind === "award" ? "award" : kind === "redeem" ? "redemption" : "correction";
  return {
    timezone: bounds.timezone,
    today: bounds.today,
    days,
    lastBookingOn: edges.rows[0]?.last ?? null,
    programStartedOn: bounds.startedOn,
    // The „bester Tag“ rule compares yesterday with the 14 days before: the programme must have run that whole stretch.
    fullTwoWeeks: effectiveAt !== null && effectiveAt.getTime() <= bounds.stripFrom.getTime(),
    diary: diary.rows.map(row => ({
      date: row.date, bookings: row.bookings, units: row.units, more: row.entries - row.list.length,
      // A correction keeps its sign: an undone award takes units off the card (−), an undone redemption gives them back (+).
      entries: row.list.map(entry => ({ kind: kindOf(entry.kind), amount: entry.kind === "redeem" ? 0 : entry.delta })),
    })),
  };
}

async function locationCounts(client: PoolClient, tenantId: string, locationId: string, from: Date, to: Date): Promise<LocationCounts> {
  // Checkouts by the till they were booked at (as "Aktivität je Standort"); new cards by their programme's location.
  return (await client.query<LocationCounts>(`${checkoutCte()}, here AS (
      SELECT membership_id, request_id FROM accepted_awards WHERE location_id = $4
    ), per_card AS (
      SELECT membership_id, count(DISTINCT request_id) AS checkouts FROM here GROUP BY membership_id
    )
    SELECT
      (SELECT count(*) FROM memberships m JOIN programs p ON p.tenant_id = m.tenant_id AND p.id = m.program_id
        WHERE m.tenant_id = $1 AND p.location_id = $4 AND m.created_at >= $2 AND m.created_at < $3)::int AS "newCards",
      (SELECT count(*) FROM (SELECT DISTINCT membership_id, request_id FROM here) requests)::int AS "qualifyingCheckouts",
      (SELECT count(*) FROM per_card WHERE checkouts >= 2)::int AS "repeatCards",
      (SELECT count(*) FROM ledger_entries e WHERE e.tenant_id = $1 AND e.location_id = $4 AND e.kind = 'redeem'
        AND e.created_at >= $2 AND e.created_at < $3 AND ${NOT_REVERSED("$3")})::int AS "redemptions",
      (SELECT count(*) FROM ledger_entries e WHERE e.tenant_id = $1 AND e.location_id = $4 AND e.kind = 'award' AND e.source = 'winback_bonus'
        AND e.created_at >= $2 AND e.created_at < $3 AND ${NOT_REVERSED("$3")})::int AS "winbacks"
  `, [tenantId, from, to, locationId])).rows[0];
}

/**
 * The weekly line's numbers: the same counting rule as the 30 days, from Monday in the location's time zone, plus the
 * bookings whose card had an earlier counted booking (anywhere in the business).
 */
async function locationWeek(client: PoolClient, tenantId: string, locationId: string, asOf: Date): Promise<NonNullable<LocationAnalytics["week"]>> {
  const [bounds] = (await client.query<{ from: Date; monday: string }>(`
    SELECT (date_trunc('week', $3::timestamptz AT TIME ZONE l.timezone) AT TIME ZONE l.timezone) AS "from",
      date_trunc('week', $3::timestamptz AT TIME ZONE l.timezone)::date::text AS monday
    FROM locations l WHERE l.tenant_id = $1 AND l.id = $2
  `, [tenantId, locationId, asOf])).rows;
  const counts = await locationCounts(client, tenantId, locationId, bounds.from, asOf);
  const [{ returning }] = (await client.query<{ returning: number }>(`
    SELECT count(DISTINCT (e.membership_id, e.request_id))::int AS returning
    FROM ledger_entries e
    WHERE e.tenant_id = $1 AND e.location_id = $2 AND ${STAFF_AWARD()} AND e.created_at >= $3 AND e.created_at < $4 AND ${NOT_REVERSED("$4")}
      AND EXISTS (
        SELECT 1 FROM ledger_entries p
        WHERE p.tenant_id = e.tenant_id AND p.membership_id = e.membership_id AND p.kind = 'award' AND p.source IN (${visitSources()})
          AND p.request_id <> e.request_id AND p.created_at < e.created_at
          AND NOT EXISTS (SELECT 1 FROM ledger_entries u WHERE u.tenant_id = p.tenant_id AND u.reversal_of_id = p.id AND u.created_at < $4)
      )
  `, [tenantId, locationId, bounds.from, asOf])).rows;
  return { from: bounds.monday, bookings: counts.qualifyingCheckouts, returning, newCards: counts.newCards };
}

/** Open cards of the programme inside their win-back window at `at`: the same local-day rule as the bonus at the counter (winbackState). */
async function cardsInWinbackWindow(client: PoolClient, tenantId: string, programId: string, at: Date): Promise<number> {
  const result = await drizzle({ client }).execute<{ n: number }>(sql`
    SELECT count(*)::int AS n
    FROM memberships m JOIN programs p ON p.id = m.program_id AND p.tenant_id = m.tenant_id
      JOIN locations l ON l.id = p.location_id AND l.tenant_id = p.tenant_id
      CROSS JOIN LATERAL (SELECT ${lastConfirmedStamp(at)} AS last) s
    WHERE m.tenant_id = ${tenantId}::uuid AND p.id = ${programId}::uuid AND m.closed_at IS NULL AND s.last IS NOT NULL
      AND (${at}::timestamptz AT TIME ZONE l.timezone)::date - (s.last AT TIME ZONE l.timezone)::date BETWEEN p.winback_days AND p.winback_days + ${WINBACK_WINDOW_DAYS}::int`);
  return result.rows[0].n;
}
