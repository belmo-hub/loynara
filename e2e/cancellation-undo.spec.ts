import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { signUp } from "./support/sign-up";

// Sales review 14 (Design and Reviewer, 3 Dec): taking a binding cancellation back asks once, in place, on Übersicht and
// on the end page; a slip would restart the notice and can cost the shop a paid month.

async function cancelledShop(page: Page) {
  const origin = new URL(test.info().project.use.baseURL!).origin;
  const request = page.context().request;
  expect((await signUp(request, { data: { name: "Synthetic undo owner", email: `undo-${randomUUID()}@example.test`, password: `Local!${randomUUID()}Aa` }, headers: { Origin: origin } })).status()).toBe(200);
  const setup = await request.post("/api/merchant/onboard", { headers: { Origin: origin }, data: { businessName: "Synthetic Ende Café", city: "Kassel", country: "DE", timezone: "Europe/Berlin", locale: "de", currency: "EUR", programName: "Karte", programType: "stamp", rulesText: "Ein Stempel pro Besuch.", rewardTitle: "Kaffee", rewardCost: 10 } });
  const { programSlug } = await setup.json() as { programSlug: string };
  expect((await request.post("/api/merchant/program/cancel", { headers: { Origin: origin }, data: { programSlug, withdraw: false } })).status()).toBe(200);
  const withdrawals: unknown[] = [];
  page.on("request", r => { if (new URL(r.url()).pathname === "/api/merchant/program/cancel" && r.method() === "POST") withdrawals.push(r.postDataJSON()); });
  return { programSlug, withdrawals };
}

for (const [where, path] of [["Übersicht", "/merchant"], ["the end page", "/merchant/settings/cancel"]] as const) {
  test(`on ${where} „Kündigung zurücknehmen“ asks once before it withdraws`, async ({ page }) => {
    const { programSlug, withdrawals } = await cancelledShop(page);
    await page.goto(path);
    const undo = page.getByRole("button", { name: "Kündigung zurücknehmen", exact: true });
    await expect(undo).toBeVisible({ timeout: 30_000 });
    await undo.click();
    const sentence = page.getByText("Dein Programm läuft dann ohne Enddatum weiter. Kündigst du später erneut, beginnt die Frist von 14 Tagen neu.", { exact: true });
    await expect(sentence).toBeFocused();
    expect(withdrawals).toEqual([]);
    await page.getByRole("button", { name: "Abbrechen", exact: true }).click();
    await expect(undo).toBeFocused();
    await undo.click();
    await expect(sentence).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(undo).toBeFocused();
    expect(withdrawals).toEqual([]);
    await undo.click();
    await page.getByRole("button", { name: "Ja, zurücknehmen", exact: true }).click();
    await expect.poll(() => withdrawals).toEqual([{ programSlug, withdraw: true }]);
  });
}
