import { execFile } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { productionConfigIssues } from "./config-check";
import { hasOpenMarks } from "../src/lib/owner-contract";
import { GOOGLE_SERVICE_ACCOUNT_VALUE } from "./google-wallet-credential";
import { appleFixture } from "../src/lib/wallet/test-support";

// A freshly generated stand-in for a production Google service-account key file, never a Google-issued key.
const googleKeyJson = (identity: Record<string, string> = {}) => JSON.stringify({
  type: "service_account", project_id: "loynara-wallet", private_key_id: "0123456789abcdef0123456789abcdef01234567",
  private_key: generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } }).privateKey,
  client_email: "wallet-issuer@loynara-wallet.iam.gserviceaccount.com", ...identity,
});
const deliveredGoogleKey = (identity?: Record<string, string>) => Buffer.from(googleKeyJson(identity)).toString("base64");

// Synthetic placeholders shaped like Stripe identifiers; none is a real credential. Open sign-up needs live billing (no free month).
const LIVE_BILLING: Record<string, string> = { LIVE_BILLING_ENABLED: "true", STRIPE_SECRET_KEY: `sk_live_${"x".repeat(24)}`, STRIPE_WEBHOOK_SECRET: `whsec_${"y".repeat(32)}`, STRIPE_PRICE_LIST: "price_list00000001", STRIPE_PRICE_TERMIN: "price_termin000001", BILLING_PRODUCTION_APPROVED: "true", BILLING_VAT_MODE: "kleinunternehmer" };

describe("production configuration gate", () => {
  const safe: NodeJS.ProcessEnv = {
    NODE_ENV: "production",
    PRODUCTION_ENVIRONMENT: "loynara-production",
    PRODUCTION_APPROVED_ORIGIN: "https://app.getloynara.com",
    DATABASE_URL: "postgresql://merchant:unique-value@db.railway.internal/loynara",
    BETTER_AUTH_URL: "https://app.getloynara.com",
    PUBLIC_BASE_URL: "https://app.getloynara.com",
    BETTER_AUTH_SECRET: "a".repeat(64),
    PUBLIC_REGISTRATION_ENABLED: "false",
    SMTP_HOST: "disabled",
    BILLING_FIXTURE_MODE: "false",
    PROMOTIONAL_EXTERNAL_EMAIL_ENABLED: "false",
    PG_POOL_MAX: "5", TRUSTED_INGRESS: "cloudflare_tunnel",
  };

  it.each([undefined, "", "local", "cloudflare", "true", " cloudflare_tunnel", "CLOUDFLARE_TUNNEL"])("rejects ambiguous production ingress mode %s", mode => {
    expect(productionConfigIssues({ ...safe, TRUSTED_INGRESS: mode })).toEqual(expect.arrayContaining([expect.stringMatching(/ingress/i)]));
  });

  it("accepts a distinct HTTPS production origin with disabled local services", () => {
    expect(productionConfigIssues(safe)).toEqual([]);
  });

  describe("invite-gated staff sign-up (approved for the pilot, default off)", () => {
    // The AVV rule (ENG-277) has its own test below; these pin the invite rules with a complete AVV.
    const invitation = (flag: string | undefined, registration: string | undefined = "false") => productionConfigIssues({ ...safe, ...LIVE_BILLING, STAFF_INVITE_SIGNUP_ENABLED: flag, PUBLIC_REGISTRATION_ENABLED: registration }, { contractOpen: false });

    // ENG-277 (Reviewer F-1): the gate reads the same fill-ins /avv renders.
    it("refuses open sign-up while the AVV has open fill-ins, and allows it once none is left", () => {
      const issue = expect.stringMatching(/requires the AVV page without open fill-ins/);
      expect(productionConfigIssues({ ...safe, ...LIVE_BILLING, PUBLIC_REGISTRATION_ENABLED: "true" }, { contractOpen: true })).toEqual([issue]);
      expect(productionConfigIssues({ ...safe, ...LIVE_BILLING, PUBLIC_REGISTRATION_ENABLED: "true" }, { contractOpen: false })).toEqual([]);
      // The default reads AVV_FILL_INS: nothing is open any more.
      expect(productionConfigIssues({ ...safe, ...LIVE_BILLING, PUBLIC_REGISTRATION_ENABLED: "true" })).toEqual([]);
    });

    // Founder, 2 Dec („No, block until paid“): a new shop pays at checkout before its programme starts, so open sign-up
    // without live billing would let shops start that can never pay (Reviewer, no-free-month review).
    it("refuses open sign-up without live billing; closed sign-up needs none", () => {
      const issue = "PUBLIC_REGISTRATION_ENABLED=true requires LIVE_BILLING_ENABLED=true: a new shop pays at checkout before its programme starts";
      for (const billing of [undefined, "false"]) expect(productionConfigIssues({ ...safe, PUBLIC_REGISTRATION_ENABLED: "true", LIVE_BILLING_ENABLED: billing }, { contractOpen: false })).toEqual([issue]);
      expect(productionConfigIssues({ ...safe, ...LIVE_BILLING, PUBLIC_REGISTRATION_ENABLED: "true" }, { contractOpen: false })).toEqual([]);
      for (const registration of ["false", undefined]) expect(productionConfigIssues({ ...safe, PUBLIC_REGISTRATION_ENABLED: registration }, { contractOpen: false })).toEqual([]);
      for (const registration of ["false", undefined]) expect(productionConfigIssues({ ...safe, PUBLIC_REGISTRATION_ENABLED: registration }, { contractOpen: true })).toEqual([]);
      expect(hasOpenMarks({ a: "Firma GmbH", b: "[[UV-01: offen]]" })).toBe(true);
      expect(hasOpenMarks({ a: "Firma GmbH", b: "SCC" })).toBe(false);
    });

    it("A: registration off, invite sign-up off or unset: passes", () => {
      expect(invitation("false")).toEqual([]);
      expect(invitation(undefined)).toEqual([]);
      expect(productionConfigIssues({ ...safe, PUBLIC_REGISTRATION_ENABLED: undefined })).toEqual([]);
    });

    it("B: registration off, invite sign-up on: passes", () => {
      expect(invitation("true")).toEqual([]);
      expect(invitation("true", undefined)).toEqual([]);
    });

    it("C: public registration on passes without invite sign-up, and fails with it", () => {
      for (const flag of [undefined, "false"]) expect(invitation(flag, "true"), String(flag)).toEqual([]);
      expect(invitation("true", "true")).toEqual([expect.stringMatching(/Invite-gated staff sign-up requires PUBLIC_REGISTRATION_ENABLED to be exactly false/)]);
    });

    it("C2: public registration must be exactly true or false", () => {
      for (const registration of ["TRUE", "1", "yes", "", " true", "on"]) expect(invitation(undefined, registration), registration).toEqual([expect.stringMatching(/PUBLIC_REGISTRATION_ENABLED must be exactly true or false/)]);
    });

    it("D: ambiguous registration or flag values fail instead of being guessed", () => {
      for (const registration of ["TRUE", "1", "yes", "", " false"]) expect(invitation("true", registration), registration).toEqual(expect.arrayContaining([expect.stringMatching(/exactly false/)]));
      for (const flag of ["TRUE", "1", "yes", "", " true", "enabled"]) expect(invitation(flag), flag).toEqual(expect.arrayContaining([expect.stringMatching(/exactly true or false/)]));
    });

    it("does not relax any other production guard when the flag is on", () => {
      const issues = productionConfigIssues({ ...safe, STAFF_INVITE_SIGNUP_ENABLED: "true", TRUSTED_INGRESS: "local", SMTP_HOST: "localhost", BETTER_AUTH_URL: "https://preview.getloynara.com", BETTER_AUTH_SECRET: "replace-me", DATABASE_URL: "postgresql://looplocal:looplocal_local_only@localhost:54329/looplocal" });
      expect(issues).toEqual(expect.arrayContaining([expect.stringMatching(/ingress/i), expect.stringMatching(/Mailpit/i), expect.stringMatching(/origin/i), expect.stringMatching(/secret/i), expect.stringMatching(/database/i)]));
    });

    it("leaves preview and development processes alone", () => {
      for (const NODE_ENV of ["development", "test", undefined]) {
        expect(productionConfigIssues({ NODE_ENV, STAFF_INVITE_SIGNUP_ENABLED: "true", PUBLIC_REGISTRATION_ENABLED: "true" } as NodeJS.ProcessEnv), String(NODE_ENV)).toEqual([]);
      }
    });
  });

  it("refuses preview, mismatched, or token-bearing public origins", () => {
    expect(productionConfigIssues({ ...safe, BETTER_AUTH_URL: "https://preview.getloynara.com" })).toEqual(expect.arrayContaining([expect.stringMatching(/origin/i)]));
    expect(productionConfigIssues({ ...safe, PUBLIC_BASE_URL: "https://app.getloynara.com/card/private" })).toEqual(expect.arrayContaining([expect.stringMatching(/origin/i)]));
    expect(productionConfigIssues({ ...safe, PRODUCTION_APPROVED_ORIGIN: "https://preview.getloynara.com", BETTER_AUTH_URL: "https://preview.getloynara.com", PUBLIC_BASE_URL: "https://preview.getloynara.com" })).toEqual(expect.arrayContaining([expect.stringMatching(/preview/i)]));
  });

  it("refuses local transports, fixture credentials, and proxy trust without an explicit policy", () => {
    const issues = productionConfigIssues({ ...safe, SMTP_HOST: "localhost", BILLING_FIXTURE_SECRET: "local-secret", TRUST_PROXY_CLIENT_IP: "true" });
    expect(issues).toEqual(expect.arrayContaining([expect.stringMatching(/mailpit|smtp/i), expect.stringMatching(/fixture/i), expect.stringMatching(/proxy/i)]));
  });

  it("refuses unapproved environment identity and placeholder provider credentials", () => {
    const issues = productionConfigIssues({ ...safe, PRODUCTION_ENVIRONMENT: "device-test", MAILGUN_EU_API_KEY: "replace-me", MAILGUN_EU_WEBHOOK_SIGNING_KEY: "placeholder" });
    expect(issues).toEqual(expect.arrayContaining([expect.stringMatching(/environment/i), expect.stringMatching(/placeholder/i)]));
  });

  it("requires a bounded database pool per process", () => {
    expect(productionConfigIssues({ ...safe, PG_POOL_MAX: "50" })).toEqual(expect.arrayContaining([expect.stringMatching(/pool/i)]));
    expect(productionConfigIssues({ ...safe, PG_POOL_MAX: "" })).toEqual(expect.arrayContaining([expect.stringMatching(/pool/i)]));
    // One connection deadlocks the worker: a delivery transaction holds it while its suppression lookup waits for another.
    expect(productionConfigIssues({ ...safe, PG_POOL_MAX: "1" })).toEqual(expect.arrayContaining([expect.stringMatching(/pool/i)]));
    expect(productionConfigIssues({ ...safe, PG_POOL_MAX: "2" })).not.toEqual(expect.arrayContaining([expect.stringMatching(/pool/i)]));
  });

  it("keys suppressions with their own SUPPRESSION_HASH_SECRET once email is on, never a reused or placeholder value (ENG-170)", () => {
    const issue = /SUPPRESSION_HASH_SECRET/;
    const key = "Zq7wXr2Lp9Kd4Ns8Vb1Mt6Hy3Gc5Fj0E";
    expect(productionConfigIssues(safe)).not.toEqual(expect.arrayContaining([expect.stringMatching(issue)])); // email off: not needed
    const email = { ...safe, EXTERNAL_EMAIL_ENABLED: "true" };
    expect(productionConfigIssues(email)).toEqual(expect.arrayContaining([expect.stringMatching(issue)]));
    for (const bad of ["short-key", "replace-with-at-least-32-random-characters", "a".repeat(40)]) {
      expect(productionConfigIssues({ ...email, SUPPRESSION_HASH_SECRET: bad }), bad).toEqual(expect.arrayContaining([expect.stringMatching(issue)]));
    }
    expect(productionConfigIssues({ ...email, SUPPRESSION_HASH_SECRET: safe.BETTER_AUTH_SECRET })).toEqual(expect.arrayContaining([expect.stringMatching(/SUPPRESSION_HASH_SECRET must not be reused/)]));
    expect(productionConfigIssues({ ...email, SUPPRESSION_HASH_SECRET: key })).not.toEqual(expect.arrayContaining([expect.stringMatching(issue)]));
    // G-1: the legacy key is optional; set, it must be a real former secret and not the new key.
    expect(productionConfigIssues({ ...email, SUPPRESSION_HASH_SECRET: key, SUPPRESSION_LEGACY_HASH_SECRET: "a-former-login-secret-of-forty-characters" })).not.toEqual(expect.arrayContaining([expect.stringMatching(/SUPPRESSION_/)]));
    expect(productionConfigIssues({ ...email, SUPPRESSION_HASH_SECRET: key, SUPPRESSION_LEGACY_HASH_SECRET: "short" })).toEqual(expect.arrayContaining([expect.stringMatching(/SUPPRESSION_LEGACY_HASH_SECRET/)]));
    expect(productionConfigIssues({ ...email, SUPPRESSION_HASH_SECRET: key, SUPPRESSION_LEGACY_HASH_SECRET: key })).toEqual(expect.arrayContaining([expect.stringMatching(/SUPPRESSION_HASH_SECRET must not be reused/)]));
  });

  it("refuses a remote database labelled preview or device-test", () => {
    const issues = productionConfigIssues({ ...safe, DATABASE_URL: "postgresql://merchant:unique-value@preview-db.railway.internal/device_test" });
    expect(issues).toEqual(expect.arrayContaining([expect.stringMatching(/database/i)]));
  });
  it("rejects local/demo settings in a production process", () => {
    const issues = productionConfigIssues({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://looplocal:password@localhost:54329/looplocal",
      BETTER_AUTH_URL: "http://localhost:3000",
      PUBLIC_BASE_URL: "http://localhost:3000",
      BETTER_AUTH_SECRET: "replace-with-at-least-32-random-characters",
      PUBLIC_REGISTRATION_ENABLED: "yes",
      EXTERNAL_EMAIL_ENABLED: "true",
      SMTP_HOST: "localhost",
      LIVE_BILLING_ENABLED: "true",
    });
    expect(issues).toEqual(expect.arrayContaining([
      expect.stringMatching(/database/i),
      expect.stringMatching(/registration/i),
      expect.stringMatching(/secret/i),
      expect.stringMatching(/email/i),
      expect.stringMatching(/billing/i),
    ]));
  });

  it("requires the operator's name and address for owner emails whenever the email lane is on (ENG-167)", () => {
    const operator = /OPERATOR_NAME and OPERATOR_ADDRESS/;
    expect(productionConfigIssues(safe).some(issue => operator.test(issue))).toBe(false);
    expect(productionConfigIssues({ ...safe, TRANSACTIONAL_EXTERNAL_EMAIL_ENABLED: "true" })).toEqual(expect.arrayContaining([expect.stringMatching(operator)]));
    expect(productionConfigIssues({ ...safe, TRANSACTIONAL_EXTERNAL_EMAIL_ENABLED: "true", OPERATOR_NAME: "Synthetische Betreiberin", OPERATOR_ADDRESS: "Musterstraße 1\n12345 Musterstadt" }).some(issue => operator.test(issue))).toBe(false);
  });

  it("does not label a local development environment as production-invalid", () => {
    expect(productionConfigIssues({ NODE_ENV: "development" })).toEqual([]);
  });

  it("refuses the preview seed switch in a real production configuration", () => {
    const issues = productionConfigIssues({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://merchant:unique-value@db.example.com/loyalty",
      BETTER_AUTH_URL: "https://app.example.com",
      PUBLIC_BASE_URL: "https://app.example.com",
      BETTER_AUTH_SECRET: "a".repeat(64),
      LOOPLOCAL_PREVIEW_SEED: "true",
    });
    expect(issues).toContain("Preview seeding is forbidden in production");
  });

  it("refuses the device-test seed switch in a real production configuration", () => {
    const issues = productionConfigIssues({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://merchant:unique-value@db.example.com/loyalty",
      BETTER_AUTH_URL: "https://app.example.com",
      PUBLIC_BASE_URL: "https://app.example.com",
      BETTER_AUTH_SECRET: "a".repeat(64),
      LOOPLOCAL_DEVICE_TEST_SEED: "true",
    });
    expect(issues).toContain("Device-test seeding is forbidden in production");
  });

  it("rejects database query parameters that override the checked production host", () => {
    const issues = productionConfigIssues({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://merchant:unique-value@db.example.com/loyalty?host=localhost&port=54329",
      BETTER_AUTH_URL: "https://app.example.com",
      PUBLIC_BASE_URL: "https://app.example.com",
      BETTER_AUTH_SECRET: "a".repeat(64),
    });
    expect(issues).toEqual(expect.arrayContaining([expect.stringMatching(/database/i)]));
  });

  it("rejects the local billing fixture even with otherwise valid production settings", () => {
    const issues = productionConfigIssues({ NODE_ENV: "production", DATABASE_URL: "postgresql://merchant:unique-value@db.example.com/loyalty", BETTER_AUTH_URL: "https://app.example.com", PUBLIC_BASE_URL: "https://app.example.com", BETTER_AUTH_SECRET: "a".repeat(64), BILLING_FIXTURE_MODE: "true" });
    expect(issues).toEqual(expect.arrayContaining([expect.stringMatching(/fixture/i)]));
  });

  describe("live billing (Stripe)", () => {
    // Synthetic placeholders shaped like Stripe identifiers; none is a real credential.
    const stripe: NodeJS.ProcessEnv = { ...safe, LIVE_BILLING_ENABLED: "true", STRIPE_SECRET_KEY: `sk_live_${"x".repeat(24)}`, STRIPE_WEBHOOK_SECRET: `whsec_${"y".repeat(32)}`, STRIPE_PRICE_LIST: "price_list00000001", STRIPE_PRICE_TERMIN: "price_termin000001", BILLING_PRODUCTION_APPROVED: "true", BILLING_VAT_MODE: "kleinunternehmer" };
    it("is accepted off (absent or false) and on with the whole group", () => {
      expect(productionConfigIssues({ ...safe, LIVE_BILLING_ENABLED: "false" })).toEqual([]);
      expect(productionConfigIssues(stripe)).toEqual([]);
    });
    it.each(["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_PRICE_LIST", "STRIPE_PRICE_TERMIN"])("refuses live billing without %s, naming the setting and never its value", name => {
      expect(productionConfigIssues({ ...stripe, [name]: undefined })).toEqual(expect.arrayContaining([`Live billing requires a valid ${name}`]));
    });
    it("needs the founder's separate production approval, exactly true", () => {
      expect(productionConfigIssues({ ...stripe, BILLING_PRODUCTION_APPROVED: undefined })).toEqual(["Live billing requires a separate production approval (BILLING_PRODUCTION_APPROVED=true)"]);
      expect(productionConfigIssues({ ...stripe, BILLING_PRODUCTION_APPROVED: "yes" })).toEqual(expect.arrayContaining(["BILLING_PRODUCTION_APPROVED must be exactly true or false", "Live billing requires a separate production approval (BILLING_PRODUCTION_APPROVED=true)"]));
      expect(productionConfigIssues({ ...safe, BILLING_PRODUCTION_APPROVED: "true" })).toEqual(["Stripe, VAT or start-guarantee settings are present while live billing is not enabled"]);
    });
    it("refuses a test-mode key, a half-set group with billing off, and an ambiguous switch", () => {
      expect(productionConfigIssues({ ...stripe, STRIPE_SECRET_KEY: `sk_test_${"x".repeat(24)}` })).toEqual(["Production billing requires a live-mode STRIPE_SECRET_KEY"]);
      expect(productionConfigIssues({ ...stripe, LIVE_BILLING_ENABLED: undefined })).toEqual(["Stripe, VAT or start-guarantee settings are present while live billing is not enabled"]);
      expect(productionConfigIssues({ ...stripe, LIVE_BILLING_ENABLED: "yes" })).toEqual(expect.arrayContaining(["LIVE_BILLING_ENABLED must be exactly true or false"]));
      expect(productionConfigIssues(stripe).join(" ")).not.toContain("x".repeat(24));
    });
    it("refuses live billing on production without an explicit VAT mode (D-021: no invoice without VAT information)", () => {
      expect(productionConfigIssues({ ...stripe, BILLING_VAT_MODE: undefined })).toEqual(["Live billing requires an explicit BILLING_VAT_MODE (kleinunternehmer or standard)"]);
    });
    it("takes Kleinunternehmer explicitly and switches to 19 % only with a tax rate", () => {
      expect(productionConfigIssues({ ...stripe, BILLING_VAT_MODE: "kleinunternehmer" })).toEqual([]);
      expect(productionConfigIssues({ ...stripe, BILLING_VAT_MODE: "standard", STRIPE_TAX_RATE_ID: "txr_synthetic0001" })).toEqual([]);
      expect(productionConfigIssues({ ...stripe, BILLING_VAT_MODE: "standard" })).toEqual(["BILLING_VAT_MODE=standard requires a valid STRIPE_TAX_RATE_ID"]);
      expect(productionConfigIssues({ ...stripe, STRIPE_TAX_RATE_ID: "txr_synthetic0001" })).toEqual(["STRIPE_TAX_RATE_ID is set while BILLING_VAT_MODE is not standard"]);
      expect(productionConfigIssues({ ...stripe, BILLING_VAT_MODE: "19" })).toEqual(["BILLING_VAT_MODE must be exactly kleinunternehmer or standard"]);
      expect(productionConfigIssues({ ...safe, BILLING_VAT_MODE: "kleinunternehmer" })).toEqual(["Stripe, VAT or start-guarantee settings are present while live billing is not enabled"]);
    });
    it("keeps the start guarantee off by default and checks its threshold and cut-off day when set", () => {
      expect(productionConfigIssues({ ...stripe, START_GUARANTEE_ENABLED: "false" })).toEqual([]);
      expect(productionConfigIssues({ ...stripe, START_GUARANTEE_ENABLED: "true", START_GUARANTEE_MIN_CUSTOMERS: "10", START_GUARANTEE_CONTRACT_CUTOFF: "2027-03-31" })).toEqual([]);
      expect(productionConfigIssues({ ...stripe, START_GUARANTEE_ENABLED: "true", START_GUARANTEE_MIN_CUSTOMERS: "0" })).toEqual(["START_GUARANTEE_MIN_CUSTOMERS must be a whole number from 1 to 10000"]);
      expect(productionConfigIssues({ ...stripe, START_GUARANTEE_ENABLED: "true", START_GUARANTEE_CONTRACT_CUTOFF: "31.03.2027" })).toEqual(["START_GUARANTEE_CONTRACT_CUTOFF must look like 2027-03-31"]);
      expect(productionConfigIssues({ ...safe, START_GUARANTEE_ENABLED: "true" })).toEqual(["Stripe, VAT or start-guarantee settings are present while live billing is not enabled"]);
    });
  });

  describe("NFC", () => {
    const master = "7f3a9c1e5b2d48a06c9e1f3b5d7a8c2e4f6b1d3a5c7e9f0b2d4a6c8e0f1b3d5a";
    const on: NodeJS.ProcessEnv = { ...safe, NFC_ENABLED: "true", NFC_KEY_PROVIDER: "derived_v1", NFC_VERIFY_MASTER_KEY: master };
    it("is accepted when off, and when on with the derived provider", () => {
      expect(productionConfigIssues({ ...safe, NFC_ENABLED: "false" })).toEqual([]);
      expect(productionConfigIssues(on)).toEqual([]);
    });
    it.each([
      ["no provider", { NFC_KEY_PROVIDER: undefined }],
      ["wrong provider", { NFC_KEY_PROVIDER: "file" }],
      ["no master", { NFC_VERIFY_MASTER_KEY: undefined }],
      ["short master", { NFC_VERIFY_MASTER_KEY: "abcd" }],
      ["placeholder master", { NFC_VERIFY_MASTER_KEY: "a".repeat(64) }],
      ["master reused as auth secret", { BETTER_AUTH_SECRET: master }],
    ])("refuses NFC with %s", (_name, override) => {
      expect(productionConfigIssues({ ...on, ...override })).toEqual(expect.arrayContaining([expect.stringMatching(/NFC|reused/)]));
    });
    it("refuses development keys and the administrative master in production", () => {
      expect(productionConfigIssues({ ...on, TAP_SYNTHETIC_KEY_FILE: "/tmp/keys.json" })).toEqual(expect.arrayContaining([expect.stringMatching(/development keys/)]));
      expect(productionConfigIssues({ ...on, NFC_ADMIN_MASTER_KEY: "b".repeat(64) })).toEqual(expect.arrayContaining([expect.stringMatching(/administrative master/)]));
    });
    it("refuses key settings while NFC is not enabled, and ambiguous flag values", () => {
      expect(productionConfigIssues({ ...safe, NFC_VERIFY_MASTER_KEY: master })).toEqual(expect.arrayContaining([expect.stringMatching(/not enabled/)]));
      expect(productionConfigIssues({ ...safe, NFC_ENABLED: "TRUE" })).toEqual(expect.arrayContaining([expect.stringMatching(/exactly true or false/)]));
    });
  });

  describe("Wallet fails closed", () => {
    const apple: NodeJS.ProcessEnv = {
      ...safe, WALLET_PRODUCTION_APPROVED: "true", APPLE_WALLET_ENABLED: "true", APPLE_PASS_TYPE_ID: "pass.com.getloynara.loyalty", APPLE_TEAM_ID: "AB12CD34EF",
      APPLE_SIGNING_CERT_PATH: "/run/secrets/apple/pass-cert.pem", APPLE_SIGNING_KEY_PATH: "/run/secrets/apple/pass-key.pem", APPLE_WWDR_CERT_PATH: "/run/secrets/apple/wwdr.pem",
      APPLE_WALLET_AUTH_SECRET: "Qm7v2Kx9pL4tR8wZ1nY6cB3hF5jD0sGa", APPLE_WALLET_WEB_SERVICE_URL: "https://app.getloynara.com/api/apple",
    };
    const google: NodeJS.ProcessEnv = {
      ...safe, WALLET_PRODUCTION_APPROVED: "true", GOOGLE_WALLET_ENABLED: "true", GOOGLE_WALLET_ISSUER_ID: "3388000000022123456",
      GOOGLE_WALLET_PROVIDER: "GOOGLE_DIRECT", GOOGLE_WALLET_LOCATION_CLASSES: JSON.stringify([{ tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", locationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", programId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", classId: "3388000000022123456.approved", issuanceEnabled: true, testAccountsApproved: false }]),
      GOOGLE_WALLET_SERVICE_ACCOUNT_FILE: "/run/secrets/google/wallet-issuer.json", GOOGLE_WALLET_PROGRAM_LOGO_URL: "https://cdn.getloynara.com/wallet/logo.png", GOOGLE_WALLET_PUBLISHING_STATUS: "published",
    };
    const refused = (env: NodeJS.ProcessEnv, pattern: RegExp) => expect(productionConfigIssues(env)).toEqual(expect.arrayContaining([expect.stringMatching(pattern)]));

    it("needs no GOOGLE_WALLET_LOCATION_CLASSES (classes live in the table), but refuses an invalid value and a managed issuer (ENG-175)", () => {
      const issue = /owned issuer/;
      expect(productionConfigIssues({ ...google, GOOGLE_WALLET_LOCATION_CLASSES: undefined })).not.toEqual(expect.arrayContaining([expect.stringMatching(issue)]));
      refused({ ...google, GOOGLE_WALLET_LOCATION_CLASSES: "not json" }, issue);
      refused({ ...google, GOOGLE_WALLET_LOCATION_CLASSES: undefined, GOOGLE_WALLET_ISSUER_ID: "3388000000023094673" }, issue);
    });

    it("accepts Wallet OFF, approved native Apple (alone or beside PassFast) and approved Direct Google", () => {
      expect(productionConfigIssues({ ...safe, APPLE_WALLET_ENABLED: "false", GOOGLE_WALLET_ENABLED: "false" })).toEqual([]);
      expect(productionConfigIssues(apple)).toEqual([]);
      expect(productionConfigIssues({ ...apple, PASSFAST_ENABLED: "true", PASSFAST_WALLET_TYPES: "apple", PASSFAST_API_KEY: "sk_live_" + "abcdef0123456789".repeat(4), PASSFAST_APP_ID: "11111111-1111-4111-8111-111111111111",
        PASSFAST_TENANT_TEMPLATES: JSON.stringify([{ tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", locationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", templateId: "22222222-2222-4222-8222-222222222222" }]) })).toEqual([]);
      expect(productionConfigIssues(google)).toEqual([]);
      expect(productionConfigIssues({ ...google, GOOGLE_WALLET_ASSET_ENABLED: "true", GOOGLE_WALLET_ASSET_ORIGIN: "https://assets.getloynara.com" })).toEqual([]);
    });

    it("owner messages: absent changes nothing; on, they need native Apple or PassFast with a 16+ character webhook secret", () => {
      expect(productionConfigIssues({ ...safe, WALLET_MESSAGES_ENABLED: "false" })).toEqual([]);
      refused({ ...safe, WALLET_MESSAGES_ENABLED: "yes" }, /WALLET_MESSAGES_ENABLED must be exactly/);
      refused({ ...safe, WALLET_MESSAGES_ENABLED: "true", PASSFAST_WEBHOOK_SECRET: "k".repeat(8) + "9".repeat(24) }, /requires Apple Wallet/);
      refused({ ...google, WALLET_MESSAGES_ENABLED: "true" }, /requires Apple Wallet/);
      // Production today (ENG-127): native Apple on, PassFast off, no webhook secret.
      expect(productionConfigIssues({ ...apple, WALLET_MESSAGES_ENABLED: "true" })).toEqual([]);
      const passfast: NodeJS.ProcessEnv = { ...safe, WALLET_PRODUCTION_APPROVED: "true", PASSFAST_ENABLED: "true", PASSFAST_WALLET_TYPES: "apple", PASSFAST_API_KEY: "sk_live_" + "abcdef0123456789".repeat(4), PASSFAST_APP_ID: "11111111-1111-4111-8111-111111111111",
        PASSFAST_TENANT_TEMPLATES: JSON.stringify([{ tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", locationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", templateId: "22222222-2222-4222-8222-222222222222" }]), WALLET_MESSAGES_ENABLED: "true" };
      for (const env of [passfast, { ...passfast, ...apple, PASSFAST_ENABLED: "true" }]) {
        for (const secret of [undefined, "", "short-secret-15"]) refused({ ...env, PASSFAST_WEBHOOK_SECRET: secret }, /PASSFAST_WEBHOOK_SECRET with at least 16/);
      }
      const ok = productionConfigIssues({ ...passfast, PASSFAST_WEBHOOK_SECRET: "synthetic-hook-0123456789" });
      expect(ok).toEqual([]);
      expect(ok.join(" ")).not.toContain("synthetic-hook-0123456789");
    });

    it("requires a separate approval and refuses a stray approval or ambiguous flags", () => {
      refused({ ...apple, WALLET_PRODUCTION_APPROVED: undefined }, /production approval/);
      refused({ ...safe, WALLET_PRODUCTION_APPROVED: "true" }, /no Wallet provider/);
      refused({ ...safe, APPLE_WALLET_ENABLED: "yes" }, /APPLE_WALLET_ENABLED must be exactly/);
      refused({ ...safe, GOOGLE_WALLET_ASSET_ENABLED: "1" }, /GOOGLE_WALLET_ASSET_ENABLED must be exactly/);
      // Google with the full valid Apple group (PassFast and owner messages with their webhook secret), as production would run it.
      const messages: NodeJS.ProcessEnv = { ...google, PASSFAST_ENABLED: "true", PASSFAST_WALLET_TYPES: "apple", PASSFAST_API_KEY: "sk_live_" + "abcdef0123456789".repeat(4), PASSFAST_APP_ID: "11111111-1111-4111-8111-111111111111",
        PASSFAST_TENANT_TEMPLATES: JSON.stringify([{ tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", locationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", templateId: "22222222-2222-4222-8222-222222222222" }]),
        WALLET_MESSAGES_ENABLED: "true", PASSFAST_WEBHOOK_SECRET: "synthetic-hook-0123456789" };
      expect(productionConfigIssues(messages)).toEqual([]);
      for (const name of ["GOOGLE_WALLET_SERVICE_MESSAGES_ENABLED", "GOOGLE_WALLET_MARKETING_MESSAGES_ENABLED"]) {
        refused({ ...google, [name]: "1" }, new RegExp(`${name} must be exactly`));
        refused({ ...safe, [name]: "true" }, new RegExp(`${name} requires Google Wallet`));
        expect(productionConfigIssues({ ...messages, [name]: "true" })).toEqual([]);
        expect(productionConfigIssues({ ...safe, [name]: "false" })).toEqual([]);
      }
      expect(productionConfigIssues({ ...google, GOOGLE_WALLET_SERVICE_MESSAGES_ENABLED: "true", GOOGLE_WALLET_MARKETING_MESSAGES_ENABLED: "false" })).toEqual([]);
      refused({ ...google, GOOGLE_WALLET_MARKETING_MESSAGES_ENABLED: "true" }, /GOOGLE_WALLET_MARKETING_MESSAGES_ENABLED requires WALLET_MESSAGES_ENABLED/);
    });

    it.each([
      ["device-test approval", { DEVICE_TEST_APPROVED_WALLET_PROVIDER: "google-demo" }, /Device-test Wallet/],
      ["fixture certificate", { APPLE_SIGNING_CERT_PATH: "/app/fixtures/cert.pem" }, /APPLE_SIGNING_CERT_PATH/],
      ["public key file", { APPLE_SIGNING_KEY_PATH: "/app/public/key.pem" }, /APPLE_SIGNING_KEY_PATH/],
      ["relative WWDR path", { APPLE_WWDR_CERT_PATH: "wwdr.pem" }, /APPLE_WWDR_CERT_PATH/],
      ["test pass type", { APPLE_PASS_TYPE_ID: "pass.local.loop" }, /Pass Type ID/],
      ["malformed team", { APPLE_TEAM_ID: "team" }, /APPLE_TEAM_ID/],
      ["short secret", { APPLE_WALLET_AUTH_SECRET: "short" }, /AUTH_SECRET must be/],
      ["placeholder secret", { APPLE_WALLET_AUTH_SECRET: "replace-me-with-a-random-value-123456" }, /AUTH_SECRET must be/],
      ["repeated-character secret", { APPLE_WALLET_AUTH_SECRET: "a".repeat(40) }, /AUTH_SECRET must be/],
      ["secret reused", { APPLE_WALLET_AUTH_SECRET: "a".repeat(64) }, /reused|AUTH_SECRET must be/],
      ["HTTP web service", { APPLE_WALLET_WEB_SERVICE_URL: "http://app.getloynara.com/api/apple" }, /WEB_SERVICE_URL/],
      ["preview web service", { APPLE_WALLET_WEB_SERVICE_URL: "https://preview.getloynara.com/api/apple" }, /WEB_SERVICE_URL/],
      ["web service with /v1", { APPLE_WALLET_WEB_SERVICE_URL: "https://app.getloynara.com/api/apple/v1" }, /WEB_SERVICE_URL/],
    ])("refuses Apple with %s", (_name, override, pattern) => refused({ ...apple, ...override }, pattern));

    it.each([
      ["Demo Mode", { GOOGLE_WALLET_PUBLISHING_STATUS: "demo" }, /Demo Mode is not production/],
      ["missing publishing status", { GOOGLE_WALLET_PUBLISHING_STATUS: undefined }, /publishing must be approved/],
      ["synthetic issuer", { GOOGLE_WALLET_ISSUER_ID: "123456" }, /ISSUER_ID/],
      ["device-test credential", { GOOGLE_WALLET_SERVICE_ACCOUNT_FILE: "/srv/device-test/google.json" }, /SERVICE_ACCOUNT_FILE/],
      ["HTTP logo", { GOOGLE_WALLET_PROGRAM_LOGO_URL: "http://cdn.getloynara.com/logo.png" }, /PROGRAM_LOGO_URL/],
      ["example logo host", { GOOGLE_WALLET_PROGRAM_LOGO_URL: "https://wallet.example.com/logo.png" }, /PROGRAM_LOGO_URL/],
      ["asset origin with path", { GOOGLE_WALLET_ASSET_ENABLED: "true", GOOGLE_WALLET_ASSET_ORIGIN: "https://assets.getloynara.com/x" }, /ASSET_ORIGIN/],
      ["local asset origin", { GOOGLE_WALLET_ASSET_ENABLED: "true", GOOGLE_WALLET_ASSET_ORIGIN: "https://localhost" }, /ASSET_ORIGIN/],
    ])("refuses Google with %s", (_name, override, pattern) => refused({ ...google, ...override }, pattern));

    describe("Google key delivered as a value", () => {
      const key = deliveredGoogleKey();

      it("accepts it with the complete approved Google group, and changes nothing when absent or empty", () => {
        expect(productionConfigIssues({ ...google, [GOOGLE_SERVICE_ACCOUNT_VALUE]: key })).toEqual([]);
        expect(productionConfigIssues({ ...google, [GOOGLE_SERVICE_ACCOUNT_VALUE]: "" })).toEqual(productionConfigIssues(google));
        expect(productionConfigIssues({ ...safe, [GOOGLE_SERVICE_ACCOUNT_VALUE]: "" })).toEqual([]);
      });

      it.each([
        ["Google Wallet off", { GOOGLE_WALLET_ENABLED: "false", WALLET_PRODUCTION_APPROVED: undefined }, /is set while Google Wallet is not enabled/],
        ["Google Wallet unset", { GOOGLE_WALLET_ENABLED: undefined, WALLET_PRODUCTION_APPROVED: undefined }, /is set while Google Wallet is not enabled/],
        ["no production approval", { WALLET_PRODUCTION_APPROVED: undefined }, /separate production approval/],
        ["Demo Mode publishing", { GOOGLE_WALLET_PUBLISHING_STATUS: "demo" }, /Demo Mode is not production/],
        ["no key file path", { GOOGLE_WALLET_SERVICE_ACCOUNT_FILE: undefined }, /SERVICE_ACCOUNT_FILE must be an absolute path/],
        ["the demo key", { [GOOGLE_SERVICE_ACCOUNT_VALUE]: deliveredGoogleKey({ project_id: "loynara-wallet-demo-20261009", client_email: "loynara-wallet-demo@loynara-wallet-demo-20261009.iam.gserviceaccount.com" }) }, /demo, test or preview service account/],
        ["placeholder text", { [GOOGLE_SERVICE_ACCOUNT_VALUE]: "replace-with-base64-service-account-json" }, /contains placeholder text/],
        ["a placeholder key", { [GOOGLE_SERVICE_ACCOUNT_VALUE]: deliveredGoogleKey({ client_email: "placeholder@loynara-wallet.iam.gserviceaccount.com" }) }, /contains placeholder text/],
        ["raw JSON", { [GOOGLE_SERVICE_ACCOUNT_VALUE]: googleKeyJson() }, /must be a base64-encoded Google service-account JSON key/],
      ])("refuses the half-set group with %s", (_name, override, pattern) => refused({ ...google, [GOOGLE_SERVICE_ACCOUNT_VALUE]: key, ...override }, pattern));

      it("never echoes the delivered value or the key in its messages", () => {
        const raw = googleKeyJson();
        const issues = [...productionConfigIssues({ ...safe, [GOOGLE_SERVICE_ACCOUNT_VALUE]: key }), ...productionConfigIssues({ ...google, [GOOGLE_SERVICE_ACCOUNT_VALUE]: raw })].join(" ");
        expect(issues).not.toContain(key.slice(0, 24));
        expect(issues).not.toMatch(/PRIVATE KEY|gserviceaccount/);
      });
    });

    describe("Apple certificate, key and WWDR delivered as values", () => {
      const fixture = appleFixture();
      afterAll(() => fixture.cleanup());
      const values = {
        APPLE_SIGNING_CERT_BASE64: readFileSync(fixture.config.certPath).toString("base64"),
        APPLE_SIGNING_KEY_BASE64: readFileSync(fixture.config.keyPath).toString("base64"),
        APPLE_WWDR_CERT_BASE64: readFileSync(fixture.config.wwdrPath).toString("base64"),
      };

      it("adds no issue to the Apple group, and changes nothing when absent or empty", () => {
        expect(productionConfigIssues({ ...apple, ...values })).toEqual(productionConfigIssues(apple));
        expect(productionConfigIssues({ ...safe, APPLE_SIGNING_KEY_BASE64: "" })).toEqual([]);
      });

      it.each(Object.keys(values))("refuses %s without Apple Wallet, with the wrong content, or with placeholder text", name => {
        refused({ ...safe, [name]: values[name as keyof typeof values] }, new RegExp(`${name} is set while Apple Wallet is not enabled`));
        const swapped = name === "APPLE_SIGNING_KEY_BASE64" ? values.APPLE_SIGNING_CERT_BASE64 : values.APPLE_SIGNING_KEY_BASE64;
        refused({ ...apple, [name]: swapped }, new RegExp(`${name} must be a base64-encoded`));
        refused({ ...apple, [name]: readFileSync(fixture.config.keyPath, "utf8") }, new RegExp(`${name} must be a base64-encoded`));
        refused({ ...apple, [name]: "replace-with-base64" }, new RegExp(`${name} contains placeholder text`));
      });

      it("requires each file path beside its value", () => {
        refused({ ...apple, ...values, APPLE_SIGNING_KEY_PATH: undefined }, /APPLE_SIGNING_KEY_PATH must be an absolute path/);
      });

      it("never echoes a delivered value or the key in its messages", () => {
        const issues = [...productionConfigIssues({ ...safe, ...values }), ...productionConfigIssues({ ...apple, APPLE_SIGNING_CERT_BASE64: values.APPLE_SIGNING_KEY_BASE64 })].join(" ");
        for (const value of Object.values(values)) expect(issues).not.toContain(value.slice(0, 24));
        expect(issues).not.toMatch(/BEGIN|PRIVATE KEY/);
      });
    });

    it("never echoes a secret value or credential path in its messages", () => {
      const issues = productionConfigIssues({ ...apple, APPLE_WALLET_AUTH_SECRET: "short-secret-value", APPLE_SIGNING_KEY_PATH: "/app/public/very-private.pem" });
      expect(issues.join(" ")).not.toContain("short-secret-value");
      expect(issues.join(" ")).not.toContain("very-private");
    });
  });
});

// The real startup gate (`npm start` runs scripts/production-guard.ts first), executed as a process from an empty directory so
// no local .env or var/ files can leak in.
describe("production startup gate as a process", () => {
  const root = path.resolve(__dirname, "..");
  const empty = mkdtempSync(path.join(tmpdir(), "loynara-guard-"));
  afterAll(() => rmSync(empty, { recursive: true, force: true }));
  const env: Record<string, string | undefined> = {
    PATH: process.env.PATH, HOME: process.env.HOME, PRODUCTION_ENVIRONMENT: "loynara-production", PRODUCTION_APPROVED_ORIGIN: "https://app.getloynara.com",
    DATABASE_URL: "postgresql://merchant:unique-value@db.railway.internal/loynara", BETTER_AUTH_URL: "https://app.getloynara.com", PUBLIC_BASE_URL: "https://app.getloynara.com",
    BETTER_AUTH_SECRET: "a".repeat(64), SMTP_HOST: "disabled", PG_POOL_MAX: "5", TRUSTED_INGRESS: "cloudflare_tunnel",
  };
  const guard = async (extra: Record<string, string | undefined>) => {
    try {
      const done = await promisify(execFile)(path.join(root, "node_modules/.bin/tsx"), ["--tsconfig", path.join(root, "tsconfig.json"), path.join(root, "scripts/production-guard.ts")], { cwd: empty, env: { ...env, ...extra } as NodeJS.ProcessEnv, timeout: 60_000 });
      return { code: 0, output: `${done.stdout}${done.stderr}` };
    } catch (error) {
      const failed = error as { code?: number; stdout?: string; stderr?: string };
      return { code: failed.code ?? 1, output: `${failed.stdout ?? ""}${failed.stderr ?? ""}` };
    }
  };

  it("starts with invite sign-up unset, off, or on while public registration is off", async () => {
    for (const extra of [{}, { PUBLIC_REGISTRATION_ENABLED: "false", STAFF_INVITE_SIGNUP_ENABLED: "false" }, { PUBLIC_REGISTRATION_ENABLED: "false", STAFF_INVITE_SIGNUP_ENABLED: "true" }]) {
      const result = await guard(extra);
      expect(result.output, JSON.stringify(extra)).toContain("Production configuration gate passed.");
      expect(result.code).toBe(0);
    }
  }, 120_000);

  it("writes a Google key delivered as a value owner-only before Next starts, and never when the gate refuses", async () => {
    const custody = mkdtempSync(path.join(tmpdir(), "loynara-guard-google-"));
    try {
      const target = path.join(custody, "google", "service-account.json");
      const json = googleKeyJson();
      const value = Buffer.from(json).toString("base64");
      const google = {
        WALLET_PRODUCTION_APPROVED: "true", GOOGLE_WALLET_ENABLED: "true", GOOGLE_WALLET_PROVIDER: "GOOGLE_DIRECT", GOOGLE_WALLET_ISSUER_ID: "3388000000022123456",
        GOOGLE_WALLET_PUBLISHING_STATUS: "published", GOOGLE_WALLET_PROGRAM_LOGO_URL: "https://cdn.getloynara.com/wallet/logo.png", GOOGLE_WALLET_SERVICE_ACCOUNT_FILE: target,
        GOOGLE_WALLET_LOCATION_CLASSES: JSON.stringify([{ tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", locationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", programId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", classId: "3388000000022123456.approved", issuanceEnabled: true, testAccountsApproved: false }]),
        [GOOGLE_SERVICE_ACCOUNT_VALUE]: value,
      };
      const refused = await guard({ ...google, WALLET_PRODUCTION_APPROVED: undefined });
      expect(refused.code).toBe(1);
      expect(refused.output).toContain("Production startup rejected:");
      expect(existsSync(path.dirname(target))).toBe(false);
      for (const attempt of ["first start", "restart"]) {
        const started = await guard(google);
        expect(started.output, attempt).toContain("Production configuration gate passed.");
        expect(started.code, attempt).toBe(0);
        expect(readFileSync(target, "utf8")).toBe(json);
        expect(statSync(target).mode & 0o777).toBe(0o600);
        expect(started.output).not.toContain(value.slice(0, 24));
        expect(started.output).not.toMatch(/PRIVATE KEY/);
      }
      expect(readdirSync(path.dirname(target))).toEqual(["service-account.json"]);
      expect(refused.output).not.toContain(value.slice(0, 24));
    } finally { rmSync(custody, { recursive: true, force: true }); }
  }, 180_000);

  // ENG-277 (Reviewer F-1): the AVV has no open fill-in left (Legal, 20 Nov), so open sign-up may start; a new open mark
  // in AVV_FILL_INS makes this test fail together with the start.
  it("starts with public registration on while invite sign-up is off or unset, now that the AVV has no open fill-ins", async () => {
    expect(hasOpenMarks()).toBe(false);
    for (const extra of [{ ...LIVE_BILLING, PUBLIC_REGISTRATION_ENABLED: "true" }, { ...LIVE_BILLING, PUBLIC_REGISTRATION_ENABLED: "true", STAFF_INVITE_SIGNUP_ENABLED: "false" }]) {
      const result = await guard(extra);
      expect(result.output, JSON.stringify(extra)).toContain("Production configuration gate passed.");
      expect(result.code).toBe(0);
    }
  }, 120_000);

  it("refuses to start with public registration alongside invite sign-up, or with an ambiguous value", async () => {
    for (const extra of [{ PUBLIC_REGISTRATION_ENABLED: "true", STAFF_INVITE_SIGNUP_ENABLED: "true" }, { PUBLIC_REGISTRATION_ENABLED: "TRUE" }, { PUBLIC_REGISTRATION_ENABLED: "1" }, { STAFF_INVITE_SIGNUP_ENABLED: "TRUE" }]) {
      const result = await guard(extra);
      expect(result.code, JSON.stringify(extra)).toBe(1);
      expect(result.output).toContain("Production startup rejected:");
    }
  }, 120_000);
});

// A configuration check cannot see code. These tripwires pin the two facts it relies on: the flag has one reader, and the
// sign-up hook can admit an account only through the invite check (exact address, secret token, pending/unexpired/unrevoked/unused).
describe("invite sign-up code invariants", () => {
  const src = path.resolve(__dirname, "..", "src");
  const files = (dir: string): string[] => readdirSync(dir).flatMap(name => { const full = path.join(dir, name); return statSync(full).isDirectory() ? files(full) : [full]; });

  it("is read only by invite-signup.ts", () => {
    const readers = files(src).filter(file => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && readFileSync(file, "utf8").includes("STAFF_INVITE_SIGNUP_ENABLED")).map(file => path.relative(src, file));
    expect(readers).toEqual(["lib/invite-signup.ts"]);
  });

  it("lets the sign-up hook return early only through the invite check", () => {
    const auth = readFileSync(path.join(src, "lib/auth.ts"), "utf8");
    const hook = auth.slice(auth.indexOf("before: createAuthMiddleware"));
    expect(hook.match(/\breturn\b/g)).toHaveLength(1);
    expect(hook).toContain('if (inviteSignUpEnabled() && await inviteAllowsSignUp(context.headers?.get("x-loynara-invite"), body?.email)) return;');
    expect(hook.indexOf("Registration is not enabled")).toBeGreaterThan(hook.indexOf("inviteAllowsSignUp"));
    expect(hook).toContain('process.env.PUBLIC_REGISTRATION_ENABLED !== "true"');
  });

  it("requires a token, the exact invited address and a live invitation", () => {
    const invite = readFileSync(path.join(src, "lib/invite-signup.ts"), "utf8");
    expect(invite).toContain('return env.STAFF_INVITE_SIGNUP_ENABLED === "true";');
    for (const required of ["accepted_at IS NULL", "revoked_at IS NULL", "expires_at > now()", "token_hash = $1", "invite.email === email.trim().toLowerCase()", "if (!token || typeof email !== \"string\") return false;"]) expect(invite, required).toContain(required);
  });
});
