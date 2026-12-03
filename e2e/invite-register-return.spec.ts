import { randomUUID } from "node:crypto";
import { expect, request as apiRequest, test, type APIRequestContext } from "@playwright/test";
import { germanDate } from "../src/lib/german-date";
import { signUp } from "./support/sign-up";

// ENG-272: a staff member who opens an invitation signed out and creates an account or signs in comes back to the
// invitation, not into the owner's shop setup. Runs where public registration is on (the local and CI browser apps).

async function invite(owner: APIRequestContext, locationId: string, email: string) {
  const response = await owner.post("/api/staff/invite", { data: { locationId, email, role: "cashier" } });
  expect(response.status()).toBe(201);
  return (await response.json() as { token: string }).token;
}

let owner: APIRequestContext, locationId: string;
test.beforeAll(async ({ baseURL }) => {
  const url = baseURL ?? "http://localhost:3000";
  owner = await apiRequest.newContext({ baseURL: url, extraHTTPHeaders: { Origin: new URL(url).origin } });
  expect((await signUp(owner, { data: { name: "Synthetic invite owner", email: `owner-${randomUUID()}@example.test`, password: `Local!${randomUUID()}Aa` } })).status()).toBe(200);
  const setup = await owner.post("/api/merchant/onboard", { data: { businessName: "Synthetic Pizzeria", city: "Kassel", country: "DE", timezone: "Europe/Berlin", locale: "de", currency: "EUR", programName: "Pizza card", programType: "stamp", rulesText: "One confirmed visit", rewardTitle: "Pizza", rewardCost: 8 } });
  expect(setup.status()).toBe(201);
  ({ locationId } = await setup.json() as { locationId: string });
});
test.afterAll(async () => { await owner.dispose(); });

test("a new staff member registers from the invitation and is back on it to accept", async ({ page }) => {
  const email = `staff-${randomUUID()}@example.test`, password = `Local!${randomUUID()}Aa`;
  const token = await invite(owner, locationId, email);
  await page.goto(`/invite/${token}`);
  await page.getByRole("link", { name: "Konto erstellen", exact: true }).click();
  await expect(page).toHaveURL(`/register?next=${encodeURIComponent(`/invite/${token}`)}`);
  // The invited person's door, not the owner's (sales review 11, Marketing 3 Dec).
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Erstelle deinen Teamzugang.");
  await expect(page.getByText("Nimm dafür die E-Mail-Adresse aus deiner Einladung. Danach bestätigst du sie mit einem Link.")).toBeVisible();
  await expect(page.getByText("Treueprogramm", { exact: false })).toHaveCount(0);
  await page.getByLabel("Dein Name", { exact: true }).fill("Synthetic cashier");
  await page.getByLabel("E-Mail-Adresse", { exact: true }).fill(email);
  await page.getByLabel("Passwort", { exact: true }).fill(password);
  await page.getByLabel("Passwort wiederholen", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Konto erstellen", exact: true }).click();
  // Sign-up never signs in (ENG-283): the inbox answer leads to sign-in, which still returns to the invitation.
  await expect(page.getByRole("heading", { name: "Schau in dein Postfach." })).toBeVisible();
  await page.getByRole("link", { name: "Zur Anmeldung", exact: true }).click();
  await page.getByLabel("E-Mail-Adresse", { exact: true }).fill(email);
  await page.getByLabel("Passwort", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Anmelden", exact: true }).click();
  await expect(page).toHaveURL(`/invite/${token}`);
  await page.getByRole("button", { name: "Einladung annehmen", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Willkommen im Team." })).toBeVisible();
});

test("an existing account signs in from the invitation and is back on it", async ({ page, baseURL }) => {
  const email = `staff-${randomUUID()}@example.test`, password = `Local!${randomUUID()}Aa`;
  const staff = await apiRequest.newContext({ baseURL, extraHTTPHeaders: { Origin: new URL(baseURL!).origin } });
  try { expect((await signUp(staff, { data: { name: "Synthetic cashier", email, password } })).status()).toBe(200); }
  finally { await staff.dispose(); }
  const token = await invite(owner, locationId, email);
  await page.goto(`/invite/${token}`);
  await page.getByRole("link", { name: "Zur Anmeldung", exact: true }).click();
  await page.getByLabel("E-Mail-Adresse", { exact: true }).fill(email);
  await page.getByLabel("Passwort", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Anmelden", exact: true }).click();
  await expect(page).toHaveURL(`/invite/${token}`);
});

test("a foreign next is ignored: the inbox answer still leads to the plain sign-in", async ({ page }) => {
  const email = `owner-${randomUUID()}@example.test`, password = `Local!${randomUUID()}Aa`;
  await page.goto(`/register?next=${encodeURIComponent("//evil.example/invite/abc")}`);
  await expect(page.getByRole("link", { name: "Anmelden", exact: true })).toHaveAttribute("href", "/login");
  // A password manager saves the new login against the address only when the field says it is the username.
  await expect(page.getByLabel("E-Mail-Adresse", { exact: true })).toHaveAttribute("autocomplete", "username");
  await expect(page.getByLabel("Passwort", { exact: true })).toHaveAttribute("autocomplete", "new-password");
  await page.getByLabel("Dein Name", { exact: true }).fill("Synthetic owner");
  await page.getByLabel("E-Mail-Adresse", { exact: true }).fill(email);
  await page.getByLabel("Passwort", { exact: true }).fill(password);
  await page.getByLabel("Passwort wiederholen", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Konto erstellen", exact: true }).click();
  await expect(page.getByRole("link", { name: "Zur Anmeldung", exact: true })).toHaveAttribute("href", "/login");
  // ENG-342: the answer names the address, so a typo shows, and offers the spam hint, support and the resend.
  await expect(page.locator("h1 + p strong")).toHaveText(email);
  await expect(page.getByRole("link", { name: "support@getloynara.com", exact: true })).toHaveAttribute("href", "mailto:support@getloynara.com");
  // The live region is in the tree before it speaks (Design, 22 Nov), so the outcome is announced.
  await expect(page.getByText(/^Nichts angekommen\?/)).toHaveText("Nichts angekommen? Prüfe deinen Spam\u2011Ordner oder schreibe uns an support@getloynara.com.");
  await expect(page.getByRole("status")).toBeAttached();
  await expect(page.getByRole("status")).toHaveText("");
  await page.getByRole("button", { name: "E-Mail erneut senden", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Wir haben dir eine neue E\u2011Mail geschickt. Schau auch im Spam\u2011Ordner nach.");
  // The spam hint stands once: after a send the note keeps only the way to support.
  await expect(page.getByText(/^Nichts angekommen\?/)).toHaveText("Nichts angekommen? Schreibe uns an support@getloynara.com.");
  await expect(page.getByText(/Spam\u2011Ordner/)).toHaveCount(1);
});

test("the owner's new link replaces the form, copies, and makes room for the next person (sales review 11)", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, storageState: await owner.storageState(), viewport: { width: 390, height: 844 } });
  await context.addInitScript(() => {
    const copies: string[] = [];
    Object.defineProperty(window, "inviteCopies", { value: copies });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { copies.push(value); } } });
  });
  try {
    const page = await context.newPage();
    const email = `kasse-${randomUUID()}@example.test`;
    await page.goto("/merchant/staff/invite");
    await page.getByLabel("E-Mail-Adresse", { exact: true }).fill(email);
    const created = page.waitForResponse(r => new URL(r.url()).pathname === "/api/staff/invite");
    await page.getByRole("button", { name: "Einladungslink erstellen", exact: true }).click();
    const { expiresAt } = await (await created).json() as { expiresAt: string };
    const heading = page.getByRole("heading", { level: 1, name: "Einladungslink ist fertig" });
    await expect(heading).toBeFocused();
    await expect(page.getByText(`Für ${email}. Schick ihn nur an diese Person, zum Beispiel per WhatsApp. Er gilt bis ${germanDate(expiresAt)}.`)).toBeVisible();
    await expect(page.getByLabel("E-Mail-Adresse", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Einladungslink erstellen" })).toHaveCount(0);
    await page.getByRole("button", { name: "Link kopieren", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Link kopiert. Er wurde nicht versendet." })).toBeVisible();
    await expect(page.getByRole("button", { name: "Kopiert", exact: true })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { inviteCopies: string[] }).inviteCopies)).toEqual([expect.stringMatching(/\/invite\/[^/]+$/)]);
    await expect(page.getByRole("button", { name: "Link kopieren", exact: true })).toBeVisible({ timeout: 4_000 });
    await page.getByRole("button", { name: "Weitere Person einladen", exact: true }).click();
    const field = page.getByLabel("E-Mail-Adresse", { exact: true });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("");
    await expect(page.getByRole("heading", { level: 1, name: "Wen lädst du ein?" })).toBeVisible();
  } finally { await context.close(); }
});

