import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

// A-M6 (audit 5 Dec, Design #445): while the programme has an end date, Übersicht offers no card milestone and its
// „Tresenschild laden“. The milestone reads this browser's storage, so only a browser can pin it.
const access = JSON.parse(readFileSync(resolve("var/demo-access.json"), "utf8")) as { ownerEmail: string; ownerPassword: string };

for (const ending of [false, true]) test(`Übersicht ${ending ? "hides" : "shows"} the card milestone ${ending ? "while" : "unless"} the programme is ending`, async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  expect((await page.request.post("/api/auth/sign-in/email", { data: { email: access.ownerEmail, password: access.ownerPassword }, headers: { Origin: origin } })).ok()).toBe(true);
  await page.addInitScript(() => { window.localStorage.removeItem("loynara:milestones-seen"); });
  // One card, so the first milestone is due whatever the demo shop holds.
  await page.route("**/api/me", async route => {
    const me = await (await route.fetch()).json();
    await route.fulfill({ json: { ...me, stats: { ...me.stats, members: 1 }, ...ending ? { cancellationEndDate: "2026-12-31", cancellationConfirmed: true } : {} } });
  });
  await page.goto("/merchant");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  if (ending) {
    await expect(page.locator(".ow-dash-notice")).toContainText("31.12.2026");
    await expect(page.getByText("Deine 1. Karte")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Tresenschild laden" })).toHaveCount(0);
  } else {
    await expect(page.getByText("Deine 1. Karte")).toBeVisible();
  }
});
