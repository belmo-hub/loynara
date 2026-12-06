import { expect, test } from "@playwright/test";

// C-M7: the account-confirmation page posts the fragment's token in the body; no request URL carries it.
for (const [answer, landing] of [[{ status: 200, json: { verified: true } }, "/login?verified=1"], [{ status: 400, json: { error: "TOKEN_EXPIRED" } }, "/login?verified=1&error=TOKEN_EXPIRED"]] as const) {
  test(`confirm-account goes on to ${landing}`, async ({ page }) => {
    const urls: string[] = [], bodies: unknown[] = [];
    page.on("request", request => { urls.push(request.url()); });
    await page.route("**/api/account/verify-email", async route => { bodies.push(route.request().postDataJSON()); await route.fulfill(answer); });
    await page.goto("/confirm-account#token=synthetic.token.value");
    await page.waitForURL(url => url.pathname === "/login");
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(landing);
    expect(bodies).toEqual([{ token: "synthetic.token.value" }]);
    expect(urls.filter(url => url.includes("synthetic.token.value"))).toEqual([]);
    if (answer.status === 200) await expect(page.getByText("Deine E-Mail-Adresse ist bestätigt.")).toBeVisible();
    // The entry with the token is replaced, not kept in the history.
    expect(await page.evaluate(() => window.history.length)).toBe(2);
  });
}
