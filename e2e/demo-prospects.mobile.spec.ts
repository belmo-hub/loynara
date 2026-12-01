import { expect, test, type Page } from "@playwright/test";

// Interessenten on /operator (demo prospects, Design FIX 1 Dec): search first, compact rows, „„<Suche>“ hinzufügen“ on no
// hit, „Löschen“ only behind the Confirm, focus back on the row, and „Logo erneut abrufen“ keeping the unsaved form.
// Needs a server with DEMO_ENVIRONMENT=true, DEMO_PROSPECTS_ENABLED=true, PLATE_OPERATOR_USER_IDS listing the account,
// and a throwaway database with at least two prospects (one with a website). It adds one prospect and deletes one.
test.use({ viewport: { width: 390, height: 844 } });

test("the founder finds, adds, edits and deletes a shop at 390 px", async ({ page }) => {
  const email = process.env.OPERATOR_E2E_EMAIL, password = process.env.OPERATOR_E2E_PASSWORD;
  test.skip(!email || !password || process.env.DEMO_PROSPECTS_E2E !== "true", "needs a demo server with prospects and an operator account");
  const origin = new URL(test.info().project.use.baseURL!).origin;
  expect((await page.request.post("/api/auth/sign-in/email", { data: { email, password }, headers: { Origin: origin } })).ok()).toBe(true);
  await page.goto("/operator");

  // Search comes first in Demo-Modus, before the folded manual form.
  const search = page.getByRole("searchbox", { name: "Geschäft suchen" });
  const fold = page.getByText("Ohne Liste starten");
  expect((await search.boundingBox())!.y).toBeLessThan((await fold.boundingBox())!.y);
  await rowsReadable(page);
  expect(await page.locator(".ow-prospect").first().getByRole("button").count()).toBe(2); // the row's text and „Demo starten“
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  // No hit: the typed name is carried over, Ort is Kassel; the new row comes back focused.
  const name = `Testladen ${Date.now()}`;
  await search.fill(name);
  await page.getByRole("button", { name: `„${name}“ hinzufügen` }).click();
  await expect(page.locator("#op-prospect-name")).toHaveValue(name);
  await expect(page.locator("#op-prospect-city")).toHaveValue("Kassel");
  await page.getByRole("button", { name: "Hinzufügen", exact: true }).click();
  await expect(page.locator(".ow-prospect-open").filter({ hasText: name })).toBeFocused();

  // The edit view opens with its heading focused; „Löschen“ asks first; „Abbrechen“ keeps the shop and the form.
  await page.locator(".ow-prospect-open").filter({ hasText: name }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeFocused();
  await expect(page.getByRole("button", { name: "Interessenten" })).toBeInViewport();
  await page.locator("#op-prospect-edit-name").fill(`${name} neu`);
  await page.getByRole("button", { name: "Löschen" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `„${name}“ löschen?` })).toBeInViewport();
  await page.getByRole("button", { name: "Abbrechen" }).click();
  await expect(page.locator("#op-prospect-edit-name")).toHaveValue(`${name} neu`);

  // Leaving by the back link saves nothing and focuses the row again.
  await page.getByRole("button", { name: "Interessenten" }).click();
  const row = page.locator(".ow-prospect-open").filter({ hasText: name });
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport();

  // A shop with a website: „Logo erneut abrufen“ keeps a typed, unsaved name.
  await search.fill("");
  await page.locator(".ow-prospect-open").first().click();
  const refetch = page.getByRole("button", { name: "Logo erneut abrufen" });
  if (await refetch.count()) {
    await page.locator("#op-prospect-edit-name").fill("Noch nicht gespeichert");
    await refetch.click();
    await expect(refetch).not.toHaveAttribute("aria-busy", "true", { timeout: 30_000 });
    await expect(page.locator("#op-prospect-edit-name")).toHaveValue("Noch nicht gespeichert");
  }
  await page.getByRole("button", { name: "Interessenten" }).click();

  // Deleting goes through the Confirm, then the focus is on the search.
  await search.fill(name);
  await page.locator(".ow-prospect-open").filter({ hasText: name }).click();
  await page.getByRole("button", { name: "Löschen" }).click();
  await page.locator(".ow-qsave").getByRole("button", { name: "Löschen" }).click();
  await expect(search).toBeFocused();
  await expect(page.getByText("Kein Geschäft gefunden.")).toBeVisible();
});

/** Every row shows its whole name (at most two lines, nothing clipped) and its street; no sideways scroll. */
async function rowsReadable(page: Page) {
  const rows = await page.locator(".ow-prospect").evaluateAll(list => list.slice(0, 10).map(row => {
    const name = row.querySelector("strong")!, street = row.querySelector(".ow-prospect-street");
    const lines = (element: Element) => Math.round(element.getBoundingClientRect().height / parseFloat(getComputedStyle(element).lineHeight));
    return { clipped: name.scrollHeight > name.clientHeight + 1, nameLines: lines(name), streetShown: !street || street.getBoundingClientRect().height > 0, height: row.getBoundingClientRect().height };
  }));
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) expect(row).toMatchObject({ clipped: false, streetShown: true });
  expect(Math.max(...rows.map(row => row.nameLines))).toBeLessThanOrEqual(2);
  expect(Math.max(...rows.map(row => row.height))).toBeLessThanOrEqual(190); // stacked at 320–360: name, type, street, logo note, button
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

test("rows stay readable on a 320 px phone", async ({ page }) => {
  const email = process.env.OPERATOR_E2E_EMAIL, password = process.env.OPERATOR_E2E_PASSWORD;
  test.skip(!email || !password || process.env.DEMO_PROSPECTS_E2E !== "true", "needs a demo server with prospects and an operator account");
  const origin = new URL(test.info().project.use.baseURL!).origin;
  expect((await page.request.post("/api/auth/sign-in/email", { data: { email, password }, headers: { Origin: origin } })).ok()).toBe(true);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/operator");
  await page.getByRole("searchbox", { name: "Geschäft suchen" }).fill("straße");
  await rowsReadable(page);
});
