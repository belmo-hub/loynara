import { isProductionDeployment } from "./pilot-policy";

/**
 * Stripe billing configuration (ENG-055). Kept free of database imports so the production gate (scripts/config-check.ts)
 * can use it. The price lives in Stripe; the env names it. The amount here is what the owner sees and what checkout
 * verifies the Stripe price against, so a wrong price ID is refused, never charged. One plan for every shop (founder, 23 Nov
 * 2026); a location with „Termin + Treue“ is charged the termin price instead (ENG-382, Vertragsbedingungen § 3 (1)). The
 * database CHECK still allows the retired second plan code, which nothing writes any more.
 */
export const PLANS = {
  list: { priceMinor: 4900, priceEnv: "STRIPE_PRICE_LIST", label: "Listenpreis" },
  termin: { priceMinor: 6900, priceEnv: "STRIPE_PRICE_TERMIN", label: "Termin + Treue" },
} as const;
/** The plan a subscription stores; „termin“ is a per-location price, never a plan code. */
export type PlanCode = "list";
export type PriceKey = keyof typeof PLANS;
/** BILLING_VAT_MODE "kleinunternehmer": the footer of every Stripe invoice and the owner page's tax line. Absent: no VAT wording at all (D-021). */
export const VAT_NOTE = "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.";
/** BILLING_VAT_MODE "standard": prices are net, Stripe adds the 19 % tax rate named by STRIPE_TAX_RATE_ID. */
export const VAT_STANDARD_NOTE = "Zuzüglich 19 % Umsatzsteuer.";
/** The start guarantee's credit line on the month-2 invoice, one per qualifying location. */
export const GUARANTEE_LINE = "Monat 2 kostenlos – Startgarantie";
export const isPlanCode = (value: unknown): value is PlanCode => value === "list";

/**
 * What the owner page shows and Stripe charges (Finance, 24 Oct; Vertragsbedingungen § 3 (1)): one unit per location, the
 * list price, or the termin price for each of `terminLocations` locations with „Termin + Treue“. `lines` are the Stripe
 * items, list first. Null only for a non-euro shop, which checkout refuses.
 */
export function planCharge(sub: { activeLocationCount: number; currency: string }, terminLocations = 0) {
  if (sub.currency !== "EUR") return null;
  const termin = Math.min(terminLocations, sub.activeLocationCount);
  const lines = ([["list", sub.activeLocationCount - termin], ["termin", termin]] as const)
    .filter(([, quantity]) => quantity > 0).map(([key, quantity]) => ({ key, unitMinor: PLANS[key].priceMinor, quantity }));
  return { planCode: "list" as const, unitMinor: PLANS.list.priceMinor, quantity: sub.activeLocationCount, lines,
    totalMinor: lines.reduce((sum, line) => sum + line.unitMinor * line.quantity, 0) };
}

/**
 * Whether the owner may open a Stripe checkout: a first checkout still open, a restart after a cancellation, or a restart
 * whose checkout expired (Stripe's incomplete_expired puts it back to manual_pending but keeps the subscription ID). A new
 * shop on the Fassung without the free month (`checkoutFirst`, founder 2 Dec: B) checks out before its go-live; a shop on an
 * older Fassung has no subscription ID yet and starts at go-live with its free month (startBilling), as checkout has no trial.
 */
export const checkoutOpen = (sub: { status: string; providerSubscriptionId: string | null }, checkoutFirst = false) =>
  sub.status === "pending_checkout" || sub.status === "cancelled" || (sub.status === "manual_pending" && (sub.providerSubscriptionId !== null || checkoutFirst));

type Env = Record<string, string | undefined>;
const price = /^price_[A-Za-z0-9]{8,}$/;
const formats: Record<string, RegExp> = {
  STRIPE_SECRET_KEY: /^(sk|rk)_(live|test)_[A-Za-z0-9]{16,}$/,
  STRIPE_WEBHOOK_SECRET: /^whsec_[A-Za-z0-9+/=]{16,}$/,
  STRIPE_PRICE_LIST: price,
  STRIPE_PRICE_TERMIN: price,
};
const OPTIONAL_SETTINGS = ["BILLING_PRODUCTION_APPROVED", "BILLING_VAT_MODE", "STRIPE_TAX_RATE_ID", "START_GUARANTEE_MIN_CUSTOMERS", "START_GUARANTEE_CONTRACT_CUTOFF"];
const isoDay = /^\d{4}-\d{2}-\d{2}$/;

const exactFlag = (env: Env, name: string) => env[name] === undefined || env[name] === "true" || env[name] === "false";
const intIn = (value: string | undefined, min: number, max: number) => value === undefined || (/^\d+$/.test(value) && Number(value) >= min && Number(value) <= max);

/**
 * Billing is one group: LIVE_BILLING_ENABLED=true needs every Stripe setting, absent or "false" needs none. A live-mode key
 * belongs to real production only, and real production only takes a live-mode key and the founder's BILLING_PRODUCTION_APPROVED.
 * Messages name settings, never values.
 */
export function stripeConfigIssues(env: Env, production: boolean): string[] {
  const issues: string[] = [];
  for (const name of ["LIVE_BILLING_ENABLED", "BILLING_PRODUCTION_APPROVED", "START_GUARANTEE_ENABLED"]) if (!exactFlag(env, name)) issues.push(`${name} must be exactly true or false`);
  const live = env.LIVE_BILLING_ENABLED === "true";
  if (live) {
    for (const [name, format] of Object.entries(formats)) if (!format.test(env[name] ?? "")) issues.push(`Live billing requires a valid ${name}`);
    const liveKey = /^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY ?? "");
    if (production && !liveKey) issues.push("Production billing requires a live-mode STRIPE_SECRET_KEY");
    // Taking real money is a second explicit act on real production (CTO, 22 Oct), like Wallet's production approval; flags get copied between environments.
    if (production && env.BILLING_PRODUCTION_APPROVED !== "true") issues.push("Live billing requires a separate production approval (BILLING_PRODUCTION_APPROVED=true)");
    // A German invoice must state the VAT or why it is exempt: real production never charges with the silent default (CTO, D-021).
    if (production && env.BILLING_VAT_MODE === undefined) issues.push("Live billing requires an explicit BILLING_VAT_MODE (kleinunternehmer or standard)");
    if (!production && liveKey) issues.push("A live-mode STRIPE_SECRET_KEY is only allowed on real production");
  } else if ([...Object.keys(formats), ...OPTIONAL_SETTINGS].some(name => env[name]) || env.START_GUARANTEE_ENABLED === "true") {
    issues.push("Stripe, VAT or start-guarantee settings are present while live billing is not enabled");
  }
  // VAT: Kleinunternehmer (§ 19 UStG) unless the operator is VAT-registered; switching needs no code change (Head of Finance, 22 Oct).
  const vat = env.BILLING_VAT_MODE;
  if (vat !== undefined && vat !== "kleinunternehmer" && vat !== "standard") issues.push("BILLING_VAT_MODE must be exactly kleinunternehmer or standard");
  if (vat === "standard" && !/^txr_[A-Za-z0-9]{8,}$/.test(env.STRIPE_TAX_RATE_ID ?? "")) issues.push("BILLING_VAT_MODE=standard requires a valid STRIPE_TAX_RATE_ID");
  if (vat !== "standard" && env.STRIPE_TAX_RATE_ID) issues.push("STRIPE_TAX_RATE_ID is set while BILLING_VAT_MODE is not standard");
  if (!intIn(env.START_GUARANTEE_MIN_CUSTOMERS, 1, 10_000)) issues.push("START_GUARANTEE_MIN_CUSTOMERS must be a whole number from 1 to 10000");
  const cutoff = env.START_GUARANTEE_CONTRACT_CUTOFF;
  if (cutoff !== undefined && (!isoDay.test(cutoff) || Number.isNaN(Date.parse(cutoff)))) issues.push("START_GUARANTEE_CONTRACT_CUTOFF must look like 2027-03-31");
  return issues;
}

// Absent means no VAT wording anywhere (D-021: the VAT line waits on counsel); production refuses live billing in that state.
export const vatMode = (env: Env = process.env) => env.BILLING_VAT_MODE === "standard" ? "standard" as const : env.BILLING_VAT_MODE === "kleinunternehmer" ? "kleinunternehmer" as const : "none" as const;
export const vatNote = (env: Env = process.env) => ({ standard: VAT_STANDARD_NOTE, kleinunternehmer: VAT_NOTE, none: "" })[vatMode(env)];

/**
 * Off by the founder's decision D-021 (28 Oct 2026: no start guarantee): START_GUARANTEE_ENABLED stays unset; removing the
 * dormant code is ENG-124. Off unless START_GUARANTEE_ENABLED is exactly "true". A location qualifies when fewer than `minCustomers` distinct customers
 * got a team-confirmed credit in its first billing month (pilot agreement § 3 (5)); only contracts started on or before the
 * optional cut-off day (Berlin) take part. The default 20 is the founder's brief; Q-80 may change it to 10 by setting.
 */
export function guaranteeSettings(env: Env) {
  if (env.START_GUARANTEE_ENABLED !== "true") return null;
  return { minCustomers: Number(env.START_GUARANTEE_MIN_CUSTOMERS ?? 20), cutoff: env.START_GUARANTEE_CONTRACT_CUTOFF ?? null };
}

/**
 * The Stripe provider runs only with the whole group valid AND the billing surface shown; otherwise the local fixture is the
 * only provider. LIVE_BILLING_ENABLED=true is also what shows the surface on real production (lib/pilot-surfaces), so the
 * flag covers both; pilot-surfaces is not imported here because the production gate loads this file on every CLI start.
 */
export function stripeEnabled(env: Env = process.env) {
  return env.LIVE_BILLING_ENABLED === "true" && stripeConfigIssues(env, isProductionDeployment(env)).length === 0;
}

/**
 * ENG-123: the first billing date Stripe sets for a start at `at` with the anchor on that Berlin day of the month at 00:00 UTC:
 * the same date next month, or that month's last day when it is shorter (31 Jan → 28/29 Feb, then back to the 31st). The
 * free month runs until then, and the owner's last free day is the day before.
 */
export function expectedFreeUntil(at: Date) {
  const [year, month, day] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(at).split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, lastDay)));
}
