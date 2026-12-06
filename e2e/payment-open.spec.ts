import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

// A-M4 (audit 5 Dec): a failed or suspended payment shows on Übersicht and Abrechnung, in the same words (decisions 39,
// 43a/b). Live billing is off on every test stack, so the billing read is answered with a live state.
const access = JSON.parse(readFileSync(resolve("var/demo-access.json"), "utf8")) as { ownerEmail: string; ownerPassword: string };
const FAILED = "Die letzte Zahlung ist fehlgeschlagen. Bitte prüfe deine Zahlungsdaten.";
const RUNS = "Dein Programm läuft normal weiter. Bevor wir wegen offener Beiträge etwas sperren, sagen wir dir das 14 Tage vorher.";

test.describe.configure({ mode: "serial" });
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "ignoreErrors" }); });

for (const status of ["past_due", "suspended", "active"] as const) test(`${status}: Übersicht and Abrechnung`, async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  expect((await page.request.post("/api/auth/sign-in/email", { data: { email: access.ownerEmail, password: access.ownerPassword }, headers: { Origin: origin } })).ok()).toBe(true);
  await page.route("**/api/merchant/billing", async route => {
    const real = await (await route.fetch()).json();
    await route.fulfill({ json: { ...real, liveBilling: true, status, currentPeriodEnd: "2026-12-31", paymentAccount: true } });
  });
  const read = page.waitForResponse(response => response.url().endsWith("/api/merchant/billing"));
  await page.goto("/merchant");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const notice = page.locator(".ow-dash-notice .ow-notice");
  if (status === "active") {
    await read;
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

// Design 43b: the programme's end wins over an open payment; the two never stack. Only the owner reads billing.
for (const [name, me] of [["ending", { cancellationEndDate: "2026-12-31", cancellationConfirmed: true }], ["manager", { role: "manager" }]] as const) test(`past_due, ${name}: no payment notice on Übersicht`, async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  expect((await page.request.post("/api/auth/sign-in/email", { data: { email: access.ownerEmail, password: access.ownerPassword }, headers: { Origin: origin } })).ok()).toBe(true);
  let billingReads = 0;
  await page.route("**/api/me", async route => { await route.fulfill({ json: { ...await (await route.fetch()).json(), ...me } }); });
  await page.route("**/api/merchant/billing", async route => {
    billingReads += 1;
    await route.fulfill({ json: { ...await (await route.fetch()).json(), liveBilling: true, status: "past_due", currentPeriodEnd: "2026-12-31", paymentAccount: true } });
  });
  await page.goto("/merchant");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  if (name === "ending") await expect(page.locator(".ow-dash-notice")).toContainText("31.12.2026");
  await expect(page.getByText(FAILED)).toHaveCount(0);
  expect(billingReads).toBe(0);
});

// A-L12: a cancelled subscription that was to be paid before go-live does not offer the notice period.
test("cancelled with checkoutFirst: no notice-period line on Abrechnung", async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  expect((await page.request.post("/api/auth/sign-in/email", { data: { email: access.ownerEmail, password: access.ownerPassword }, headers: { Origin: origin } })).ok()).toBe(true);
  await page.route("**/api/merchant/billing", async route => {
    await route.fulfill({ json: { ...await (await route.fetch()).json(), liveBilling: true, status: "cancelled", checkoutFirst: true, currentPeriodEnd: "2026-12-31", paymentAccount: true } });
  });
  const read = page.waitForResponse(response => response.url().endsWith("/api/merchant/billing"));
  await page.goto("/merchant/billing");
  await read;
  await expect(page.getByText("Abo beendet", { exact: true })).toBeVisible();
  await expect(page.getByText(/Kündigen kannst du/)).toHaveCount(0);
});
