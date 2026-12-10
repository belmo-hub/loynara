import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";
import { Pool } from "pg";
import { rateKey } from "./nfc-support";

// A-M4 (audit 5 Dec): a failed or suspended payment shows on Übersicht and Abrechnung, in the same words (decisions 39,
// 43a/b). Live billing is off on every test stack, so the reads are answered with a live state: /api/me's paymentOpen for
// Übersicht, the billing read for Abrechnung.
const access = JSON.parse(readFileSync(resolve("var/demo-access.json"), "utf8")) as { ownerEmail: string; ownerPassword: string };
const FAILED = "Die letzte Zahlung ist fehlgeschlagen. Bitte prüfe deine Zahlungsdaten.";
const RUNS = "Dein Programm läuft normal weiter. Bevor wir wegen offener Beiträge etwas sperren, sagen wir dir das 14 Tage vorher.";

// Its own pool: an earlier spec in the same worker ends the shared one from ../src/db.
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
test.afterAll(async () => { await pool.end(); });

test.describe.configure({ mode: "serial" });
// The owner job's earlier specs open Abrechnung and Mehr as this owner, all from one peer on a test stack: start on fresh
// billing read budgets, the owner's and the peer's.
test.beforeAll(async () => {
  const { rows: [owner] } = await pool.query<{ id: string }>('select id from "user" where email = $1', [access.ownerEmail]);
  await pool.query("DELETE FROM rate_limits WHERE key_hash = ANY($1::text[])", [[rateKey("merchant_billing_read_user", owner.id), rateKey("merchant_billing_read_peer", "untrusted-peer")]]);
});
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "ignoreErrors" }); });

const signIn = async (page: Page, baseURL: string) =>
  expect((await page.request.post("/api/auth/sign-in/email", { data: { email: access.ownerEmail, password: access.ownerPassword }, headers: { Origin: new URL(baseURL).origin } })).ok()).toBe(true);
/** The real answer with a patch on top; a refused read fails the test instead of being dressed up as a 200. */
const patched = (patch: (body: Record<string, unknown>) => Record<string, unknown>) => async (route: Route) => {
  const response = await route.fetch();
  expect(response.ok(), `${route.request().url()} answered ${response.status()}`).toBe(true);
  await route.fulfill({ json: patch(await response.json()) });
};
// A programme end 30 days ahead, as ending-programme.spec.ts: a fixed date would be in the past from 2027 on.
const END = new Date(Date.now() + 30 * 86_400_000);
const endIso = END.toISOString().slice(0, 10), endShown = `${END.getUTCDate()}.${END.getUTCMonth() + 1}.${END.getUTCFullYear()}`;
const billingAs = (status: string, extra: Record<string, unknown> = {}) => patched(real => ({ ...real, liveBilling: true, status, currentPeriodEnd: endIso, paymentAccount: true, ...extra }));

for (const status of ["past_due", "suspended", "active"] as const) test(`${status}: Übersicht and Abrechnung`, async ({ page, baseURL }) => {
  await signIn(page, baseURL!);
  await page.route("**/api/me", patched(me => ({ ...me, paymentOpen: status !== "active" })));
  await page.route("**/api/merchant/billing", billingAs(status));
  await page.goto("/merchant");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const notice = page.locator(".ow-dash-notice .ow-notice");
  if (status === "active") {
    await expect(page.getByText(FAILED)).toHaveCount(0);
    // Abrechnung has drawn the live state before the absence is counted.
    await page.goto("/merchant/billing");
    await expect(page.getByText("Abo aktiv", { exact: true })).toBeVisible();
    await expect(page.getByText(FAILED)).toHaveCount(0);
  } else {
    await expect(notice).toContainText(FAILED);
    await expect(notice).toContainText(RUNS);
    await notice.getByRole("link", { name: "Zur Abrechnung" }).click();
    await expect(page).toHaveURL(/\/merchant\/billing$/);
    await expect(page.locator("[role=alert]").filter({ hasText: FAILED })).toContainText(RUNS);
    await expect(page.getByText("Zahlung offen", { exact: true })).toBeVisible();
  }
});

// Design 43b: the programme's end wins over an open payment; the two never stack. Only the owner sees it.
for (const [name, me] of [["ending", { cancellationEndDate: endIso, cancellationConfirmed: true }], ["manager", { role: "manager" }]] as const) test(`past_due, ${name}: no payment notice on Übersicht`, async ({ page, baseURL }) => {
  await signIn(page, baseURL!);
  await page.route("**/api/me", patched(real => ({ ...real, paymentOpen: true, ...me })));
  await page.goto("/merchant");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  if (name === "ending") await expect(page.locator(".ow-dash-notice")).toContainText(endShown);
  await expect(page.getByText(FAILED)).toHaveCount(0);
});

// Design (#444, round 3): Übersicht spends none of Abrechnung's billing read budget, however often it is opened.
test("Abrechnung still loads after 31 visits to Übersicht, which reads no billing", async ({ page, baseURL }) => {
  test.setTimeout(180_000); // 31 page loads take 60–90 s on CI's dev server
  await signIn(page, baseURL!);
  let billingReads = 0;
  page.on("request", request => { if (request.url().endsWith("/api/merchant/billing")) billingReads += 1; });
  for (let visit = 0; visit < 31; visit += 1) {
    await page.goto("/merchant");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  }
  expect(billingReads).toBe(0);
  const read = page.waitForResponse(response => response.url().endsWith("/api/merchant/billing"));
  await page.goto("/merchant/billing");
  expect((await read).ok()).toBe(true);
  await expect(page.locator("#ow-main h1")).toBeVisible();
});

// A-L12: a cancelled subscription that was to be paid before go-live does not offer the notice period.
test("cancelled with checkoutFirst: no notice-period line on Abrechnung", async ({ page, baseURL }) => {
  await signIn(page, baseURL!);
  await page.route("**/api/merchant/billing", billingAs("cancelled", { checkoutFirst: true }));
  await page.goto("/merchant/billing");
  await expect(page.getByText("Abo beendet", { exact: true })).toBeVisible();
  await expect(page.getByText(/Kündigen kannst du/)).toHaveCount(0);
});
