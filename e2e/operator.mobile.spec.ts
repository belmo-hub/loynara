import { expect, test } from "@playwright/test";
import { smallTargets } from "./support/targets";

// /operator: a plain 404 for everyone but the operator, and a phone layout (375 px) with nothing sideways and
// touch targets of at least 44 px. The operator half needs a server started with PLATE_OPERATOR_USER_IDS set to that
// account's id, so it runs only when OPERATOR_E2E_EMAIL and OPERATOR_E2E_PASSWORD are given.
test.use({ viewport: { width: 375, height: 812 } });

test("a visitor who is not signed in gets the ordinary 404", async ({ page }) => {
  const res = await page.goto("/operator");
  expect(res?.status()).toBe(404);
  await expect(page.getByText("Platte scannen")).toHaveCount(0);
  expect((await page.request.post("/api/operator/plate", { data: {}, headers: { Origin: new URL(page.url()).origin } })).status()).toBe(404);
});

test("the operator page fits a 375 px phone", async ({ page }) => {
  const email = process.env.OPERATOR_E2E_EMAIL, password = process.env.OPERATOR_E2E_PASSWORD;
  test.skip(!email || !password, "needs an operator account on a server that lists it");
  const origin = new URL(test.info().project.use.baseURL!).origin;
  expect((await page.request.post("/api/auth/sign-in/email", { data: { email, password }, headers: { Origin: origin } })).ok()).toBe(true);
  const res = await page.goto("/operator");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("button", { name: "Platte scannen" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(await smallTargets(page, {})).toEqual([]);
  // ENG-071: the narrowest phone still has no sideways scroll, and a plate name stays on one line.
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => [...document.querySelectorAll("li strong")].filter(e => /^P-\d+$/.test(e.textContent ?? "")).every(e => e.getBoundingClientRect().height < 30))).toBe(true);
  await page.setViewportSize({ width: 375, height: 812 });
  const plate = page.getByRole("button", { name: /P-\d+/ }).first();
  if (await plate.count()) {
    await plate.click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  }
});

// A-H1 (audit 5 Dec): the „Termin + Treue“ box asks first, naming shop, location and price; „Abbrechen“ changes nothing.
test("the booking box asks before it switches a shop's booking and price", async ({ page }) => {
  const email = process.env.OPERATOR_E2E_EMAIL, password = process.env.OPERATOR_E2E_PASSWORD;
  test.skip(!email || !password, "needs an operator account on a server that lists it");
  const origin = new URL(test.info().project.use.baseURL!).origin;
  expect((await page.request.post("/api/auth/sign-in/email", { data: { email, password }, headers: { Origin: origin } })).ok()).toBe(true);
  await page.goto("/operator");
  const box = page.getByRole("checkbox", { name: /^Termin \+ Treue/ }).first();
  const before = await box.isChecked();
  let switched = false;
  page.on("request", request => { if (request.url().endsWith("/api/operator/booking")) switched = true; });
  await box.click();
  const dialog = page.getByRole(before ? "alertdialog" : "dialog", { name: /^Termin \+ Treue für .+ (aus|ein)schalten\?$/ });
  await expect(dialog).toContainText(before ? "zahlt dann 49 € statt 69 € im Monat." : "zahlt dann 69 € statt 49 € im Monat.");
  if (before) await expect(dialog).toContainText("Erst am letzten Tag des Abrechnungsmonats ausschalten");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(box).toBeChecked({ checked: before });
  expect(switched).toBe(false);
});
