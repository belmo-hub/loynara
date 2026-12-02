import path from "node:path";
import { passFastStatus } from "../src/lib/wallet/passfast";
import { googleLocationClasses } from "../src/lib/wallet/google-direct";
import { APPLE_CREDENTIAL_VALUES, type AppleCredentialValue, inspectAppleCredentialValue } from "./apple-wallet-credential";
import { GOOGLE_SERVICE_ACCOUNT_VALUE, inspectGoogleServiceAccountValue } from "./google-wallet-credential";
import { DERIVED_KEY_PROVIDER, parseMaster } from "../src/lib/nfc-keys";
import { stripeConfigIssues } from "../src/lib/stripe-config";
import { erasureDelayDays } from "../src/lib/programme-end-date";
import { demoConfigIssues } from "../src/lib/demo-environment";
import { EXPERIENCE_FLAGS } from "../src/lib/experience-flags";
import { hasOpenMarks } from "../src/lib/owner-contract";
const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parsedUrl(value?: string): URL | null {
  if (!value) return null;
  try { return new URL(value); } catch { return null; }
}

/**
 * `demo`: the demo environment (demo-mode design v3, DEMO_ENVIRONMENT set and not "false") runs the production image
 * without the production marker. It gets these same rules, minus the few that name production itself (its identity and
 * approved origin, the database name rule, the billing fixture refusals), plus its own refusals (demoConfigIssues).
 */
export function productionConfigIssues(env: NodeJS.ProcessEnv, { demo = env.DEMO_ENVIRONMENT !== undefined && env.DEMO_ENVIRONMENT !== "false", contractOpen = hasOpenMarks() } = {}): string[] {
  const issues: string[] = demo ? demoConfigIssues(env) : [];
  const database = parsedUrl(env.DATABASE_URL);
  const databaseIdentity = database ? `${database.hostname}/${database.pathname}/${database.username}` : "";
  // Mirror of production's rule, whatever NODE_ENV says (the worker may run without it): the demo database names itself,
  // so a copied production DATABASE_URL cannot start a demo.
  if (demo && env.DATABASE_URL && (!database || !/demo/i.test(databaseIdentity) || /preview|device[-_]?test/i.test(databaseIdentity))) issues.push("The demo database must name itself demo (host, database or user), never production, preview or device test");
  if (env.NODE_ENV !== "production") return issues;
  const auth = parsedUrl(env.BETTER_AUTH_URL);
  const base = parsedUrl(env.PUBLIC_BASE_URL);
  // The demo has no approved production origin: its own, the one origin both URLs share, takes that place.
  const approved = demo ? (base && auth?.origin === base.origin ? parsedUrl(base.origin) : null) : parsedUrl(env.PRODUCTION_APPROVED_ORIGIN);
  // pg-connection-string gives these parameters priority over the URL fields.
  const databaseOverride = database && (["host", "port", "user", "password"].some(name => database.searchParams.has(name)) || Boolean(database.hash));

  if (!database || !["postgres:", "postgresql:"].includes(database.protocol) || localHosts.has(database.hostname) || database.password === "looplocal_local_only" || databaseOverride
    || (!demo && /preview|device[-_]?test|demo/i.test(databaseIdentity))) {
    issues.push("Production database must use a remote PostgreSQL target and unique credentials");
  }
  if (!auth || !base || auth.protocol !== "https:" || base.protocol !== "https:" || localHosts.has(auth.hostname) || localHosts.has(base.hostname)) {
    issues.push("Production application URLs must use HTTPS and nonlocal hosts");
  }
  if (demo) {
    if (!approved || auth?.href !== `${approved.origin}/` || base?.href !== `${approved.origin}/`) issues.push("The demo's auth and base URL must be the same HTTPS origin");
  } else {
    if (env.PRODUCTION_ENVIRONMENT !== "loynara-production") {
      issues.push("Production environment identity is missing or incorrect");
    }
    if (!approved || approved.protocol !== "https:" || approved.origin !== env.PRODUCTION_APPROVED_ORIGIN
      || approved.hostname.startsWith("preview.") || approved.hostname.endsWith(".pages.dev")
      || auth?.origin !== approved.origin || base?.origin !== approved.origin
      || auth?.href !== `${approved.origin}/` || base?.href !== `${approved.origin}/`) {
      issues.push("Production origin must be the exact approved HTTPS app origin, never preview");
    }
  }
  if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32 || env.BETTER_AUTH_SECRET.startsWith("replace-")) {
    issues.push("Production auth secret is missing, short, or a placeholder");
  }
  // Open sign-up is allowed in production (founder decision, 18 Nov 2026); the value must be unambiguous. Absent means off.
  const registration = env.PUBLIC_REGISTRATION_ENABLED;
  if (registration !== undefined && registration !== "true" && registration !== "false") issues.push("PUBLIC_REGISTRATION_ENABLED must be exactly true or false when set");
  // ENG-277 (Reviewer F-1): open sign-up makes the contract, so never on an AVV that still has open fill-ins.
  if (registration === "true" && contractOpen) issues.push("PUBLIC_REGISTRATION_ENABLED=true requires the AVV page without open fill-ins ([[…]])");
  // Founder, 2 Dec (no free month): a new shop pays at checkout before its programme starts, which only live billing can do.
  if (!demo && registration === "true" && env.LIVE_BILLING_ENABLED !== "true") issues.push("PUBLIC_REGISTRATION_ENABLED=true requires LIVE_BILLING_ENABLED=true: a new shop pays at checkout before its programme starts");
  // Invite-gated staff sign-up (approved for the pilot) is a narrow exception, not a form of registration: an account may be
  // created only for the exact invited address with the invitation's secret token while it is pending, unexpired, unrevoked
  // and unused (src/lib/auth.ts + invite-signup.ts; no other setting can relax that). It is meant only for closed
  // registration, so it requires public registration to be explicitly off, and the flag itself must be unambiguous.
  const invite = env.STAFF_INVITE_SIGNUP_ENABLED;
  if (invite !== undefined && invite !== "true" && invite !== "false") {
    issues.push("STAFF_INVITE_SIGNUP_ENABLED must be exactly true or false when set");
  } else if (invite === "true" && registration !== undefined && registration !== "false") {
    issues.push("Invite-gated staff sign-up requires PUBLIC_REGISTRATION_ENABLED to be exactly false (or unset)");
  }
  const poolMax = Number(env.PG_POOL_MAX);
  // At least 2: email delivery looks up suppressions on a second connection while its transaction holds the first.
  if (!Number.isSafeInteger(poolMax) || poolMax < 2 || poolMax > 10) issues.push("Production PostgreSQL pool limit must be an integer from 2 to 10 per pool");
  if (env.SMTP_HOST !== "disabled") issues.push("Local Mailpit/SMTP transport must be disabled in production");
  if (env.TRUST_PROXY_CLIENT_IP !== undefined && env.TRUST_PROXY_CLIENT_IP !== "false") issues.push("Generic proxy client-IP trust is forbidden; use the reviewed ingress policy");
  if (env.TRUSTED_INGRESS !== "cloudflare_tunnel") issues.push("Production requires TRUSTED_INGRESS=cloudflare_tunnel and a private origin with no public bypass");
  if (!demo && env.BILLING_FIXTURE_SECRET) issues.push("Billing fixture secret is forbidden in production");
  if ([env.MAILGUN_EU_API_KEY, env.MAILGUN_EU_WEBHOOK_SIGNING_KEY, env.PROMOTIONAL_UNSUBSCRIBE_SECRET]
    .some(value => value && /replace|placeholder|example|test-secret/i.test(value))) {
    issues.push("Placeholder provider credentials are forbidden in production");
  }
  const externalEmailRequested = env.EXTERNAL_EMAIL_ENABLED === "true" || env.TRANSACTIONAL_EXTERNAL_EMAIL_ENABLED === "true" || env.PROMOTIONAL_EXTERNAL_EMAIL_ENABLED === "true";
  // Suppressions and unsubscribes are keyed by an HMAC of the address under their own key (ENG-170), never the login secret.
  const suppressionKey = env.SUPPRESSION_HASH_SECRET ?? "";
  if ((externalEmailRequested || suppressionKey) && (suppressionKey.length < 32 || /replace|placeholder|example|changeme|test-secret/i.test(suppressionKey) || new Set(suppressionKey).size < 12)) {
    issues.push("External email requires SUPPRESSION_HASH_SECRET with at least 32 random characters");
  }
  if (suppressionKey && [env.BETTER_AUTH_SECRET, env.SUPPRESSION_LEGACY_HASH_SECRET, env.NFC_VERIFY_MASTER_KEY, env.PROMOTIONAL_UNSUBSCRIBE_SECRET, env.MAILGUN_EU_WEBHOOK_SIGNING_KEY, env.APPLE_WALLET_AUTH_SECRET].includes(suppressionKey)) {
    issues.push("SUPPRESSION_HASH_SECRET must not be reused as another secret");
  }
  // The pre-ENG-170 login secret, kept only to match old rows after BETTER_AUTH_SECRET is rotated. Optional; set, it must be real.
  const legacyKey = env.SUPPRESSION_LEGACY_HASH_SECRET;
  if (legacyKey !== undefined && (legacyKey.length < 32 || /replace|placeholder|example|changeme|test-secret/i.test(legacyKey))) {
    issues.push("SUPPRESSION_LEGACY_HASH_SECRET, when set, must be the former login secret (at least 32 characters)");
  }
  if (externalEmailRequested && (env.MAILGUN_SEND_APPROVED !== "true"
    || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(env.MAILGUN_EU_DOMAIN ?? "")
    || !/^[^\s@]+@[^\s@]+$/.test(env.MAILGUN_FROM_EMAIL ?? "")
    || !env.MAILGUN_FROM_EMAIL?.toLowerCase().endsWith(`@${env.MAILGUN_EU_DOMAIN?.toLowerCase()}`)
    || !env.MAILGUN_EU_API_KEY || !env.MAILGUN_EU_WEBHOOK_SIGNING_KEY
    || !base || base.pathname !== "/" || base.search || base.hash || base.username || base.password)) {
    issues.push("External email requires approved Mailgun EU sender, domain, API key and webhook signing key");
  }
  if (env.PROMOTIONAL_EXTERNAL_EMAIL_ENABLED === "true") {
    const monthly = Number(env.PROMOTIONAL_MONTHLY_LOCATION_LIMIT);
    const frequency = Number(env.PROMOTIONAL_CUSTOMER_COOLDOWN_HOURS);
    const unsubscribe = parsedUrl(env.PROMOTIONAL_UNSUBSCRIBE_ORIGIN);
    if (env.MAILGUN_PROMOTIONAL_SEND_APPROVED !== "true" || !env.PROMOTIONAL_MONTHLY_LOCATION_LIMIT || !env.PROMOTIONAL_CUSTOMER_COOLDOWN_HOURS || (env.PROMOTIONAL_UNSUBSCRIBE_SECRET?.length ?? 0) < 32
      || !unsubscribe || unsubscribe.protocol !== "https:" || localHosts.has(unsubscribe.hostname) || unsubscribe.origin === base?.origin || unsubscribe.pathname !== "/" || unsubscribe.search || unsubscribe.hash || unsubscribe.username || unsubscribe.password
      || !Number.isSafeInteger(monthly) || monthly < 1 || monthly > 100_000 || !Number.isSafeInteger(frequency) || frequency < 1 || frequency > 24 * 365) {
      issues.push("Promotional email requires separate approval, public unsubscribe origin and configured location/customer safety limits");
    }
  }
  // NFC. Enabled only with the derived verification-key provider; development keys and the administrative master never reach production.
  if (env.TAP_SYNTHETIC_KEY_FILE) issues.push("Synthetic NFC development keys are forbidden in production");
  if (env.NFC_ADMIN_MASTER_KEY) issues.push("The NFC administrative master key must stay on the operator machine and is forbidden in the production environment");
  if (env.NFC_ENABLED === "true") {
    let masterValid = env.NFC_KEY_PROVIDER === DERIVED_KEY_PROVIDER;
    try { parseMaster(env.NFC_VERIFY_MASTER_KEY); } catch { masterValid = false; }
    if (!masterValid) issues.push("NFC requires NFC_KEY_PROVIDER=derived_v1 and a valid 64-hex NFC_VERIFY_MASTER_KEY");
    if (env.NFC_VERIFY_MASTER_KEY && [env.BETTER_AUTH_SECRET, env.BILLING_FIXTURE_SECRET, env.PROMOTIONAL_UNSUBSCRIBE_SECRET].some(value => value === env.NFC_VERIFY_MASTER_KEY)) issues.push("The NFC verification master key must not be reused as another secret");
  } else if (env.NFC_ENABLED !== undefined && env.NFC_ENABLED !== "false") {
    issues.push("NFC_ENABLED must be exactly true or false");
  } else if (env.NFC_VERIFY_MASTER_KEY || env.NFC_KEY_PROVIDER) {
    issues.push("NFC key settings are present while NFC is not enabled");
  }
  issues.push(...stripeConfigIssues(env, true));
  // ENG-167: owner emails (the cancellation's text-form confirmation) carry the operator's name and address. The cancellation
  // page is withheld on production (pilot-surfaces), but the operator enters e-mailed cancellations, so the email lane decides.
  if (externalEmailRequested && !(env.OPERATOR_NAME?.trim() && env.OPERATOR_ADDRESS?.trim())) issues.push("OPERATOR_NAME and OPERATOR_ADDRESS (the operator's name and postal address for owner emails) must both be set");
  if (erasureDelayDays(env) === null) issues.push("SHOP_ERASURE_DELAY_DAYS must be a whole number of days from 7 to 3650");
  if (!demo && env.BILLING_FIXTURE_MODE === "true") issues.push("Local billing fixture is forbidden in production");
  if (env.DEMO_SEED_ALLOWED === "true" || env.DEMO_MODE === "true") issues.push("Demo seed/settings are forbidden in production");
  if (!demo && env.DEMO_PROSPECTS_ENABLED !== undefined && env.DEMO_PROSPECTS_ENABLED !== "false") issues.push("DEMO_PROSPECTS_ENABLED is allowed only in the demo environment");
  if (env.LOOPLOCAL_PREVIEW_SEED === "true") issues.push("Preview seeding is forbidden in production");
  if (env.LOOPLOCAL_DEVICE_TEST_SEED === "true") issues.push("Device-test seeding is forbidden in production");
  issues.push(...walletConfigIssues(env, approved));
  for (const name of EXPERIENCE_FLAGS) if (env[name] !== undefined && env[name] !== "true" && env[name] !== "false") issues.push(`${name} must be exactly true or false`);
  // The Startbonus at sign-up is promised and shown on the new first page only: never that switch without this one.
  if (env.HEAD_START_ENABLED === "true" && env.FIRST_TAP_HOOK_ENABLED !== "true") issues.push("HEAD_START_ENABLED requires FIRST_TAP_HOOK_ENABLED=true");
  return issues;
}

// Credential material that belongs to a fixture, preview or device test, never to production.
const nonProductionPath = /(^|[/\\._-])(public|fixtures?|preview|device[-_]?test|demo|synthetic|self[-_]?signed|test)([/\\._-]|$)/i;
const placeholder = /replace|placeholder|example|changeme|test-secret/i;

/**
 * Wallet fails closed. Each provider is off unless it is exactly "true", and then it needs a separate production
 * approval, complete credentials outside preview/test locations, and HTTPS endpoints on the approved origin. Messages
 * name settings only, never values.
 */
function walletConfigIssues(env: NodeJS.ProcessEnv, approved: URL | null): string[] {
  const issues: string[] = [];
  for (const name of ["PASSFAST_ENABLED", "APPLE_WALLET_ENABLED", "GOOGLE_WALLET_ENABLED", "GOOGLE_WALLET_ASSET_ENABLED", "WALLET_MESSAGES_ENABLED", "GOOGLE_WALLET_SERVICE_MESSAGES_ENABLED", "GOOGLE_WALLET_MARKETING_MESSAGES_ENABLED"]) {
    if (env[name] !== undefined && env[name] !== "true" && env[name] !== "false") issues.push(`${name} must be exactly true or false`);
  }
  if (["DEVICE_TEST_APPROVED_WALLET_PROVIDER", "DEVICE_TEST_APPROVED_GOOGLE_LOGO_URL", "DEVICE_TEST_APPROVED_GOOGLE_ISSUER_ID"].some(name => env[name])) {
    issues.push("Device-test Wallet approvals are forbidden in production");
  }
  const apple = env.APPLE_WALLET_ENABLED === "true";
  const google = env.GOOGLE_WALLET_ENABLED === "true";
  const passfast = env.PASSFAST_ENABLED === "true";
  // Owner messages (ENG-043): absent keeps them hidden and changes nothing. On, they need an Apple pass that can carry them:
  // native Apple Wallet (ENG-127, removals come from the pass web service) or PassFast with its event webhook secret,
  // or no removal would ever be recorded and the removal report would silently read 0.
  if (env.WALLET_MESSAGES_ENABLED === "true") {
    if (!passfast && !apple) issues.push("WALLET_MESSAGES_ENABLED requires Apple Wallet (APPLE_WALLET_ENABLED=true or PASSFAST_ENABLED=true)");
    const hook = env.PASSFAST_WEBHOOK_SECRET ?? "";
    if (passfast && (hook.length < 16 || placeholder.test(hook))) issues.push("WALLET_MESSAGES_ENABLED requires PASSFAST_WEBHOOK_SECRET with at least 16 characters");
  }
  if (passfast && !passFastStatus(env).ready) issues.push("PassFast enabled without complete approved configuration");
  if ((passfast || apple || google) && env.WALLET_PRODUCTION_APPROVED !== "true") issues.push("Wallet requires a separate production approval (WALLET_PRODUCTION_APPROVED=true)");
  if (!passfast && !apple && !google && env.WALLET_PRODUCTION_APPROVED === "true") issues.push("WALLET_PRODUCTION_APPROVED is set while no Wallet provider is enabled");
  const credentialPath = (name: string) => {
    const value = env[name];
    if (!value || !path.isAbsolute(value) || nonProductionPath.test(value)) issues.push(`${name} must be an absolute path outside public, preview, fixture and device-test locations`);
  };
  if (apple) {
    for (const name of ["APPLE_SIGNING_CERT_PATH", "APPLE_SIGNING_KEY_PATH", "APPLE_WWDR_CERT_PATH"]) credentialPath(name);
    if (!/^pass(\.[A-Za-z0-9-]+){2,}$/.test(env.APPLE_PASS_TYPE_ID ?? "") || /\.(local|test|example|invalid)(\.|$)/i.test(env.APPLE_PASS_TYPE_ID ?? "")) issues.push("APPLE_PASS_TYPE_ID must be a registered reverse-DNS Pass Type ID");
    if (!/^[A-Z0-9]{10}$/.test(env.APPLE_TEAM_ID ?? "")) issues.push("APPLE_TEAM_ID must be a 10-character Apple team identifier");
    const secret = env.APPLE_WALLET_AUTH_SECRET ?? "";
    if (secret.length < 32 || placeholder.test(secret) || new Set(secret).size < 12) issues.push("APPLE_WALLET_AUTH_SECRET must be at least 32 random characters");
    if (secret && [env.BETTER_AUTH_SECRET, env.NFC_VERIFY_MASTER_KEY, env.PROMOTIONAL_UNSUBSCRIBE_SECRET, env.MAILGUN_EU_WEBHOOK_SIGNING_KEY].includes(secret)) issues.push("APPLE_WALLET_AUTH_SECRET must not be reused as another secret");
    // Apple devices call this URL directly; it must be the approved app origin, not a preview or tunnel host.
    if (!approved || env.APPLE_WALLET_WEB_SERVICE_URL !== `${approved.origin}/api/apple`) issues.push("APPLE_WALLET_WEB_SERVICE_URL must be exactly the approved HTTPS origin followed by /api/apple");
  }
  if (google) {
    if (env.GOOGLE_WALLET_PROVIDER !== "GOOGLE_DIRECT") issues.push("Google Wallet requires explicit GOOGLE_DIRECT provider selection");
    try { googleLocationClasses(env); } catch { issues.push("Google Direct requires a valid owned issuer; GOOGLE_WALLET_LOCATION_CLASSES, when set, must be valid"); }
    credentialPath("GOOGLE_WALLET_SERVICE_ACCOUNT_FILE");
    if (!/^\d{10,25}$/.test(env.GOOGLE_WALLET_ISSUER_ID ?? "")) issues.push("GOOGLE_WALLET_ISSUER_ID must be the numeric Google Wallet issuer ID");
    if (env.GOOGLE_WALLET_PUBLISHING_STATUS !== "published") issues.push("Google Wallet publishing must be approved (GOOGLE_WALLET_PUBLISHING_STATUS=published); Demo Mode is not production");
    const logo = parsedUrl(env.GOOGLE_WALLET_PROGRAM_LOGO_URL);
    if (!logo || logo.protocol !== "https:" || localHosts.has(logo.hostname) || logo.username || logo.password || /preview|device[-_]?test|example|\.invalid$/i.test(logo.hostname)) issues.push("GOOGLE_WALLET_PROGRAM_LOGO_URL must be a public HTTPS image URL");
  }
  // The key delivered as a value (Railway mounts no files) belongs to the Google group above and is checked before startup
  // writes it to GOOGLE_WALLET_SERVICE_ACCOUNT_FILE. Absent or empty: no rule applies.
  const deliveredKey = env[GOOGLE_SERVICE_ACCOUNT_VALUE];
  if (deliveredKey) {
    if (!google) issues.push(`${GOOGLE_SERVICE_ACCOUNT_VALUE} is set while Google Wallet is not enabled`);
    const { issue } = inspectGoogleServiceAccountValue(deliveredKey);
    if (issue) issues.push(issue);
  }
  // Same for the Apple certificate, key and WWDR intermediate: each belongs to the Apple group and is written to its *_PATH.
  for (const name of Object.keys(APPLE_CREDENTIAL_VALUES) as AppleCredentialValue[]) {
    const value = env[name];
    if (!value) continue;
    if (!apple) issues.push(`${name} is set while Apple Wallet is not enabled`);
    const { issue } = inspectAppleCredentialValue(name, value);
    if (issue) issues.push(issue);
  }
  for (const name of ["GOOGLE_WALLET_SERVICE_MESSAGES_ENABLED", "GOOGLE_WALLET_MARKETING_MESSAGES_ENABLED"]) if (env[name] === "true" && !google) issues.push(`${name} requires Google Wallet (GOOGLE_WALLET_ENABLED=true)`);
  // Owner messages to Google ride on the owner-message surface: without it the flag would be set and do nothing.
  if (env.GOOGLE_WALLET_MARKETING_MESSAGES_ENABLED === "true" && env.WALLET_MESSAGES_ENABLED !== "true") issues.push("GOOGLE_WALLET_MARKETING_MESSAGES_ENABLED requires WALLET_MESSAGES_ENABLED=true");
  if (env.GOOGLE_WALLET_ASSET_ENABLED === "true") {
    const origin = parsedUrl(env.GOOGLE_WALLET_ASSET_ORIGIN);
    if (!google || !origin || origin.protocol !== "https:" || origin.origin !== env.GOOGLE_WALLET_ASSET_ORIGIN || localHosts.has(origin.hostname) || /preview|device[-_]?test/i.test(origin.hostname)) {
      issues.push("Google Wallet merchant logos require Google Wallet and an exact public HTTPS GOOGLE_WALLET_ASSET_ORIGIN");
    }
  }
  return issues;
}
