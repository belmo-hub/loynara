import { randomUUID } from "node:crypto";
import { expect, request as apiRequest, test } from "@playwright/test";
import { signUp } from "./support/sign-up";

test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "ignoreErrors" }); });

// B-M2 (audit 5 Dec): a card or join page whose read fails keeps the shop's frame and reads again in place;
// only a link that no longer exists sends the guest to „Karte wiederfinden“.
test("a failed card or programme read offers „Noch mal laden“ in the shop's frame", async ({ baseURL, browser }) => {
  const url = baseURL ?? "http://localhost:3000";
  const owner = await apiRequest.newContext({ baseURL: url, extraHTTPHeaders: { Origin: new URL(url).origin } });
  const guest = await apiRequest.newContext({ baseURL: url, extraHTTPHeaders: { Origin: new URL(url).origin } });
  try {
    expect((await signUp(owner, { data: { name: "Synthetic retry owner", email: `retry-${randomUUID()}@example.test`, password: `Local!${randomUUID()}Aa` } })).status()).toBe(200);
    const setup = await owner.post("/api/merchant/onboard", { data: { businessName: "Synthetic Retry Café", locationName: "Synthetic Mitte", city: "Kassel", country: "DE", timezone: "Europe/Berlin", locale: "de", currency: "EUR", programName: "Retry card", programType: "stamp", rulesText: "One stamp per confirmed checkout.", rewardTitle: "Coffee", rewardCost: 5 } });
    expect(setup.status()).toBe(201);
    const { programSlug } = await setup.json() as { programSlug: string };
    const enrolled = await guest.post("/api/enroll", { data: { slug: programSlug, acceptedTerms: true } });
    expect(enrolled.status()).toBe(201);
    const { cardToken } = await enrolled.json() as { cardToken: string };
    const context = await browser.newContext({ baseURL: url, storageState: await guest.storageState(), viewport: { width: 390, height: 844 } });
    try {
      const page = await context.newPage();
      let fail = true;
      await page.route(`**/api/enroll/card/${cardToken}`, route => fail ? route.fulfill({ status: 503, contentType: "application/json", body: "{}" }) : route.continue());
      await page.goto(`/card/${encodeURIComponent(cardToken)}`);
      await expect(page.getByRole("heading", { name: "Karte nicht erreichbar" })).toBeVisible();
      await expect(page.locator("header")).toContainText("Synthetic Retry Café");
      await expect(page.getByRole("link", { name: "Karte wiederfinden" })).toHaveCount(0);
      fail = false;
      await page.getByRole("button", { name: "Noch mal laden" }).click();
      await expect(page.locator(".customer-card")).toContainText("Synthetic Retry Café");

      // A link that no longer exists has nothing to load again.
      await page.goto("/card/card__unknownunknownunknownunknownunknown12");
      await expect(page.getByRole("link", { name: "Karte wiederfinden" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Noch mal laden" })).toHaveCount(0);

      // The join retry runs as a guest without a card, so the form (and any line under it) is on the page.
      await context.clearCookies(); await page.evaluate(() => localStorage.clear());
      fail = true;
      await page.route(`**/api/program/${programSlug}`, route => fail ? route.fulfill({ status: 503, contentType: "application/json", body: "{}" }) : route.continue());
      await page.goto(`/join/${programSlug}`);
      await expect(page.getByRole("heading", { name: "Dieses Programm ist nicht erreichbar." })).toBeVisible();
      await expect(page.locator("header")).toContainText("Synthetic Retry Café");
      fail = false;
      await page.getByRole("button", { name: "Noch mal laden" }).click();
      await expect(page.getByRole("heading", { name: "Dieses Programm ist nicht erreichbar." })).toHaveCount(0);
      await expect(page.locator("main")).toContainText("Coffee");
      // The loaded form carries no leftover line from the failed read.
      await expect(page.locator("main").getByRole("alert")).toHaveCount(0);
    } finally { await context.close(); }
  } finally { await owner.dispose(); await guest.dispose(); }
});
