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

// Design (#443): only a refused token is final. No connection, a 5xx, the peer limit or a refused origin keep the page,
// with a button (reload is hidden in mail apps' browsers), and a second try that works confirms.
for (const failure of ["offline", "500"] as const) {
  test(`confirm-account stays on the page after ${failure} and a retry confirms`, async ({ page }) => {
    let calls = 0;
    await page.route("**/api/account/verify-email", async route => {
      calls += 1;
      if (calls > 1) await route.fulfill({ status: 200, json: { verified: true } });
      else if (failure === "offline") await route.abort("internetdisconnected");
      else await route.fulfill({ status: 500, json: { error: "Internal error" } });
    });
    await page.goto("/confirm-account#token=synthetic.token.value");
    await expect(page.getByRole("heading", { level: 1, name: "Das hat gerade nicht geklappt." })).toBeFocused();
    await expect(page.getByText("Prüfe deine Verbindung und versuche es noch einmal.")).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/confirm-account");
    await page.getByRole("button", { name: "Noch mal laden" }).click();
    await page.waitForURL(url => url.pathname === "/login");
    expect(new URL(page.url()).search).toBe("?verified=1");
    expect(calls).toBe(2);
    await expect(page.getByText("Deine E-Mail-Adresse ist bestätigt.")).toBeVisible();
  });
}

test("confirm-account without a token goes on to the expired-link answer", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/account/verify-email", async route => { calls += 1; await route.fulfill({ status: 200, json: { verified: true } }); });
  await page.goto("/confirm-account");
  await page.waitForURL(url => url.pathname === "/login");
  expect(new URL(page.url()).search).toBe("?verified=1&error=INVALID_TOKEN");
  expect(calls).toBe(0);
});

// Design (#443, round 2): a second failure is announced too; the title takes focus again, also from the button.
test("confirm-account moves focus back to the title on every failed retry", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/account/verify-email", async route => { calls += 1; await route.fulfill({ status: 500, json: { error: "Internal error" } }); });
  await page.goto("/confirm-account#token=synthetic.token.value");
  const title = page.getByRole("heading", { level: 1, name: "Das hat gerade nicht geklappt." });
  await expect(title).toBeFocused();
  await page.getByRole("button", { name: "Noch mal laden" }).click();
  await expect.poll(() => calls).toBe(2);
  await expect(title).toBeFocused();
});
