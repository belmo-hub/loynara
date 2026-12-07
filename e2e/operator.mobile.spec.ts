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

// A-H1 (audit 5 Dec): the „Termin + Treue“ box asks first, naming the location and the price; „Abbrechen“ changes nothing.
// Design r1: the dialog stays open and busy until the answer, and focus then returns to the box.
for (const before of [false, true]) test(`the booking box asks before it switches a shop's booking and price (${before ? "off" : "on"})`, async ({ page, browserName }) => {
  const email = process.env.OPERATOR_E2E_EMAIL, password = process.env.OPERATOR_E2E_PASSWORD;
  test.skip(!email || !password, "needs an operator account on a server that lists it");
  const origin = new URL(test.info().project.use.baseURL!).origin;
  expect((await page.request.post("/api/auth/sign-in/email", { data: { email, password }, headers: { Origin: origin } })).ok()).toBe(true);
  await page.goto("/operator");
  const box = page.getByRole("checkbox", { name: /^Termin \+ Treue/, checked: before }).first();
  test.skip(!(await box.count()), `no location with Termin + Treue ${before ? "on" : "off"} on this server`);
  let switched = 0;
  // The answer is held and never reaches the server: the shop's real switch stays as it is.
  await page.route("**/api/operator/booking", async route => { switched += 1; await new Promise(done => setTimeout(done, 800)); await route.fulfill({ json: { stripeSynced: true } }); });
  await box.click();
  const dialog = page.getByRole(before ? "alertdialog" : "dialog", { name: /^Termin \+ Treue für .+ (aus|ein)schalten\?$/ });
  await expect(dialog).toContainText(before ? "zahlt für diesen Standort dann 49 € statt 69 € im Monat." : "zahlt für diesen Standort dann 69 € statt 49 € im Monat.");
  await expect(dialog.locator("p").first()).toHaveText(before ? "Nur am letzten Tag des Abrechnungsmonats ausschalten. Bis dahin steht dem Geschäft Termin + Treue zu (Vertragsbedingungen § 3 Abs. 5)."
    : "Nur einschalten, wenn das Geschäft per E-Mail um diesen Standort gebeten hat. Ohne Online-Anmeldung zusätzlich nur mit unterschriebener Vereinbarung (Stand 02.12.2026 oder später) im Vertragsregister.");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(box).toBeChecked({ checked: before });
  expect(switched).toBe(0);

  await box.click();
  const confirm = dialog.getByRole("button", { name: before ? "Ausschalten" : "Einschalten" });
  await confirm.click();
  // Busy while the answer is on its way: still open; neither Escape nor a tap on the backdrop closes it.
  await expect(confirm).toHaveAttribute("aria-busy", "true");
  await page.keyboard.press("Escape");
  await page.mouse.click(5, 5);
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCount(0);
  expect(switched).toBe(1);
  // Safari never focuses a checkbox on a tap, so there is no focus to give back (house-wide, Design r1).
  if (browserName !== "webkit") await expect(box).toBeFocused();
});

// Design r1 (adapted from the Reviewer's probe): a failed switch keeps the dialog open with the error inside and the button
// ready again; the AVV refusal closes it and reports on the shop's row, with where the owner accepts.
test("the booking dialog keeps a failure inside and reports the AVV refusal on the row", async ({ page }) => {
  const email = process.env.OPERATOR_E2E_EMAIL, password = process.env.OPERATOR_E2E_PASSWORD;
  test.skip(!email || !password, "needs an operator account on a server that lists it");
  const origin = new URL(test.info().project.use.baseURL!).origin;
  expect((await page.request.post("/api/auth/sign-in/email", { data: { email, password }, headers: { Origin: origin } })).ok()).toBe(true);
  await page.goto("/operator");
  const box = page.getByRole("checkbox", { name: /^Termin \+ Treue/, checked: false }).first();
  test.skip(!(await box.count()), "no location with Termin + Treue off on this server");
  await page.route("**/api/operator/booking", route => route.fulfill({ status: 500, json: { error: "Interner Fehler", code: "INTERNAL" } }));
  await box.click();
  const dialog = page.getByRole("dialog", { name: /^Termin \+ Treue für .+ einschalten\?$/ });
  const confirm = dialog.getByRole("button", { name: "Einschalten" });
  await confirm.click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(confirm).toBeEnabled();
  await page.unrouteAll();
  await page.route("**/api/operator/booking", route => route.fulfill({ status: 409, json: { error: "AVV fehlt", code: "AVV_NOT_ACCEPTED" } }));
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("alert").filter({ hasText: "Das Inhaberkonto nimmt sie unter Einstellungen › Geschäft › Verträge an." })).toBeVisible();
  await expect(box).not.toBeChecked();
});

