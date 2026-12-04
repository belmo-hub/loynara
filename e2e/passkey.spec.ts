import { randomUUID } from "node:crypto";
import { expect, request as apiRequest, test, type APIRequestContext, type Page } from "@playwright/test";
import { signUp } from "./support/sign-up";

// One synthetic owner for the whole file (serial, one worker): sign-up allows 15 per network per 15 minutes, and the CI
// owner job's other specs already use most of them. Tests that add a passkey check for their own row, not a total.
test.describe.configure({ mode: "serial" });

/**
 * Waits for the address field's passkey autofill to finish, tapping the field the way a person does: a prompt the
 * browser closed at once is offered again on the next tap, never in a loop (login-form.tsx).
 */
async function untilAutofill(page: Page, done: () => Promise<void>) {
  await expect(async () => {
    const field = page.getByLabel("E-Mail-Adresse", { exact: true });
    if (await field.isVisible()) await field.click({ timeout: 1_000 }).catch(() => undefined);
    await done();
  }).toPass({ timeout: 20_000 });
}
let shared: Promise<{ email: string; password: string; cookies: Awaited<ReturnType<APIRequestContext["storageState"]>>["cookies"] }> | null = null;
function owner(baseURL: string | undefined) {
  shared ??= (async () => {
    const url = new URL(baseURL ?? "http://localhost:3000");
    if (!["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("Passkey tests require the synthetic local app");
    const api = await apiRequest.newContext({ baseURL: url.origin, extraHTTPHeaders: { Origin: url.origin } });
    const email = `passkey-${randomUUID()}@example.test`, password = `Local!${randomUUID()}Aa`;
    expect((await signUp(api, { data: { name: "Synthetic passkey owner", email, password } })).status()).toBe(200);
    expect((await api.post("/api/merchant/onboard", { data: { businessName: "Synthetic Passkey Café", city: "Kassel", country: "DE", timezone: "Europe/Berlin", locale: "de", currency: "EUR", programName: "Passkey card", programType: "stamp", rulesText: "Synthetic local test only.", rewardTitle: "Kaffee", rewardCost: 5 } })).status()).toBe(201);
    const { cookies } = await api.storageState();
    await api.dispose();
    return { email, password, cookies };
  })();
  return shared;
}

// Web audit finding 10: passkeys are optional next to the password. Chrome's virtual authenticator stands in for the
// phone's Face ID or fingerprint, so this runs on the synthetic local app only.
test("an owner adds a passkey under Mehr, signs in with it from the address field, and the password still works", async ({ page, baseURL }) => {
  const { email, password } = await owner(baseURL);

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  const signInWithPassword = async () => {
    await page.goto("/login");
    await page.getByLabel("E-Mail-Adresse", { exact: true }).fill(email);
    await page.getByLabel("Passwort", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Anmelden", exact: true }).click();
    await expect(page).toHaveURL(/\/merchant/);
  };

  const uv = { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } as const;
  const rows = () => page.getByRole("button", { name: /^Passkey „.+“ entfernen$/ }); // each row's button: Passkey „<Name>“ entfernen

  await signInWithPassword();
  await page.goto("/merchant/more");
  await page.getByRole("button", { name: /Passkey hinzufügen/ }).click();
  // The outcome is a visible line under the panel; the row is named by its device (desktop Chrome: „Mac“ or „Windows-PC“).
  await expect(page.locator(".ow-prog-outcome")).toHaveText("Passkey hinzugefügt. Du kannst dich jetzt damit anmelden.");
  await expect(rows()).toHaveCount(1);
  await expect(page.locator(".ow-prog-row strong", { hasText: /^(Mac|Windows-PC|Passkey)$/ })).toHaveCount(1);
  // Under large text no passkey row cuts a word of its name or date: „Entfernen“ goes under the words instead (Design r4,
  // r5: every row, a short name like „Mac“ included).
  const wide = page.viewportSize()!;
  // The shortest real name: here Chrome names the passkey „Windows-PC“, whose length already moves the button down.
  await page.locator(".ow-prog-row[data-ends=button] .ow-prog-text strong").evaluateAll(names => { for (const name of names) name.textContent = "Mac"; });
  for (const [width, percent] of [[320, 160], [320, 200], [390, 160], [390, 200]] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(next => {
      const style = document.getElementById("test-text-size") ?? document.head.appendChild(Object.assign(document.createElement("style"), { id: "test-text-size" }));
      style.textContent = `html { font-size: ${next}% !important }`;
    }, percent);
    await page.waitForFunction(size => getComputedStyle(document.documentElement).fontSize === size, `${16 * percent / 100}px`);
    await page.waitForTimeout(300); // the row fold settles
    expect(await page.locator(".ow-prog-row[data-ends=button]").evaluateAll(list => list.flatMap(row => [...row.querySelectorAll(".ow-prog-text strong, .ow-prog-text small")].flatMap(element => {
      const node = element.firstChild;
      if (!(node instanceof Text)) return [];
      // Each word (split at spaces and hyphens, where a line may break) sits on one line.
      const cut: string[] = []; let at = 0;
      for (const word of node.data.split(/(?<=[ -])/)) {
        const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + word.trimEnd().length); at += word.length;
        if (new Set([...range.getClientRects()].filter(line => line.width > 1).map(line => Math.round(line.top))).size > 1) cut.push(word.trim());
      }
      return cut;
    }))), `no word cut at ${width}, ${percent} %`).toEqual([]);
  }
  await page.setViewportSize(wide);
  await page.reload();

  // Signed out, the sign-in page offers the passkey in the address field's autofill; the virtual authenticator accepts it.
  await page.context().clearCookies();
  await page.goto("/login");
  await untilAutofill(page, () => expect(page).toHaveURL(/\/merchant/, { timeout: 2_000 }));

  // A second passkey (another authenticator: one cannot register twice) is its own row, one <li> each.
  await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId });
  const second = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: uv });
  await page.goto("/merchant/more");
  await page.getByRole("button", { name: /Passkey hinzufügen/ }).click();
  await expect(rows()).toHaveCount(2);
  expect(await page.locator("li:has(#passkey-add)").count()).toBe(1);
  expect(await page.locator("li:has(button:text-is('Entfernen'))").count()).toBe(2);
  // Removing asks first, names the passkey, and hands the focus to the next row's „Entfernen“.
  // The removed row only ever goes open → closing → gone after the tap, and never comes back while the list reloads.
  const removedId = await rows().first().getAttribute("id");
  await rows().first().click();
  await expect(page.getByRole("heading", { name: "Passkey entfernen?" })).toBeVisible();
  // The step opens with the focus on its heading, and Esc goes back like „Abbrechen“ (Design, release check).
  await expect(page.getByRole("heading", { name: "Passkey entfernen?" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Passkey entfernen?" })).toHaveCount(0);
  await expect(rows()).toHaveCount(2);
  await rows().first().click();
  await expect(page.getByRole("heading", { name: "Passkey entfernen?" })).toBeFocused();
  await expect(page.getByText("Du meldest dich dann wieder mit deinem Passwort an. Lösche ihn auch in den Einstellungen deines Geräts.")).toBeVisible();
  const states = page.evaluate(id => new Promise<string>(resolve => {
    const seen: string[] = [], start = performance.now();
    const tick = () => {
      if (document.querySelector(".ow-prog-outcome")) {
        const row = document.getElementById(id ?? "")?.closest(".ow-rowfold");
        const state = !row ? "gone" : row.hasAttribute("data-closing") ? "closing" : "open";
        if (seen.at(-1) !== state) seen.push(state);
      }
      if (performance.now() - start < 800) requestAnimationFrame(tick); else resolve(seen.join(" "));
    };
    requestAnimationFrame(tick);
  }), removedId);
  await page.getByRole("button", { name: "Entfernen", exact: true }).click();
  await expect(page.locator(".ow-prog-outcome")).toHaveText("Passkey entfernt.");
  expect(await states).toMatch(/^(open )?(closing )?gone$/);
  await expect(rows()).toHaveCount(1);
  await expect(rows()).toBeFocused();

  // The password keeps working with a passkey saved (no authenticator, so autofill offers nothing).
  await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: second.authenticatorId });
  await page.context().clearCookies();
  await signInWithPassword();
});

// Design, #349 round 2: a passkey the server no longer knows (removed elsewhere, deleted by a password reset) says so in
// the form, and the page stays on /login instead of navigating without a session.
test("a passkey that no longer works says so on the sign-in page and stays there", async ({ page, baseURL }) => {
  const { cookies } = await owner(baseURL);
  await page.context().addCookies(cookies);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto("/merchant/more");
  await page.getByRole("button", { name: /Passkey hinzufügen/ }).click();
  await expect(page.locator(".ow-prog-outcome")).toHaveText("Passkey hinzugefügt. Du kannst dich jetzt damit anmelden.");
  await page.context().clearCookies();
  await page.route("**/api/auth/passkey/verify-authentication", route => route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ code: "PASSKEY_NOT_FOUND", message: "Passkey not found" }) }));
  await page.goto("/login");
  await untilAutofill(page, () => expect(page.getByText("Mit diesem Passkey ging es nicht. Melde dich mit deinem Passwort an.")).toBeVisible({ timeout: 2_000 }));
  await page.waitForTimeout(1500);
  await expect(page).toHaveURL(/\/login$/);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

// Design, #349 round 2: a failed options request on page load is not the person's passkey failing: no alert.
test("a failed passkey options request on the sign-in page stays quiet", async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  let calls = 0;
  await page.route("**/api/auth/passkey/generate-authenticate-options*", route => { calls += 1; return route.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ message: "Too many requests" }) }); });
  await page.goto("/login");
  await expect.poll(() => calls).toBeGreaterThan(0);
  await page.waitForTimeout(1000);
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0); // the route announcer is an empty alert
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

// Design, #349 round 2: a passkey the server accepted without leaving a session gets the form's existing line.
test("a passkey sign-in that leaves no session says so", async ({ page, baseURL }) => {
  const { cookies } = await owner(baseURL);
  await page.context().addCookies(cookies);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto("/merchant/more");
  await page.getByRole("button", { name: /Passkey hinzufügen/ }).click();
  await expect(page.locator(".ow-prog-outcome")).toHaveText("Passkey hinzugefügt. Du kannst dich jetzt damit anmelden.");
  await page.context().clearCookies();
  // The server says yes but sets no cookie: the page must not lead on without a session.
  await page.route("**/api/auth/passkey/verify-authentication", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ session: { id: "none" } }) }));
  await page.goto("/login");
  await untilAutofill(page, () => expect(page.getByText("Die Anmeldung konnte nicht bestätigt werden. Prüfe deine Verbindung und versuche es erneut.")).toBeVisible({ timeout: 2_000 }));
  await expect(page).toHaveURL(/\/login$/);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

// A browser that rejects an empty conditional request at once reads as a cancel: the sign-in page must not ask again
// until the person comes back to the address field.
test("a passkey prompt that closes at once is not asked for again in a loop", async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  let calls = 0;
  page.on("request", request => { if (request.url().includes("/passkey/generate-authenticate-options")) calls += 1; });
  await page.goto("/login");
  // A loop keeps asking; a page that waits for the person asks a few times at most (development runs effects twice, and a
  // focus event can offer once more) and then stops.
  await page.waitForTimeout(1500);
  const settled = calls;
  await page.waitForTimeout(2000);
  expect(settled).toBeLessThanOrEqual(4);
  expect(calls).toBe(settled);
});

// ENG-383: Chrome on iOS offers no passkey in the address field's autofill. „Mit Passkey anmelden“ opens the prompt itself.
test("without autofill passkeys, „Mit Passkey anmelden“ signs in with the prompt", async ({ page, baseURL }) => {
  const { cookies } = await owner(baseURL);
  await page.context().addCookies(cookies);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto("/merchant/more");
  await page.getByRole("button", { name: /Passkey hinzufügen/ }).click();
  await expect(page.locator(".ow-prog-outcome")).toHaveText("Passkey hinzugefügt. Du kannst dich jetzt damit anmelden.");
  await page.context().clearCookies();
  await page.addInitScript(() => { if (window.PublicKeyCredential) PublicKeyCredential.isConditionalMediationAvailable = async () => false; });
  let options = 0;
  page.on("request", request => { if (request.url().includes("/passkey/generate-authenticate-options")) options += 1; });
  await page.goto("/login");
  await page.waitForTimeout(500);
  expect(options).toBe(0); // no autofill request without conditional mediation
  await page.getByRole("button", { name: "Mit Passkey anmelden" }).click();
  await expect(page).toHaveURL(/\/merchant/);
});

// ENG-383: the browser runs one WebAuthn request at a time. A pending autofill request (here one that waits until it is
// ended) gives way to the button's prompt, which then signs in.
test("„Mit Passkey anmelden“ ends a pending autofill request and signs in", async ({ page, baseURL }) => {
  const { cookies } = await owner(baseURL);
  await page.context().addCookies(cookies);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto("/merchant/more");
  await page.getByRole("button", { name: /Passkey hinzufügen/ }).click();
  await expect(page.locator(".ow-prog-outcome")).toHaveText("Passkey hinzugefügt. Du kannst dich jetzt damit anmelden.");
  await page.context().clearCookies();
  await page.addInitScript(() => {
    const real = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.get = options => options?.mediation === "conditional"
      ? new Promise((_, reject) => options.signal?.addEventListener("abort", () => { (window as unknown as { aborted: boolean }).aborted = true; reject(new DOMException("Aborted", "AbortError")); }))
      : real(options);
  });
  let options = 0;
  page.on("request", request => { if (request.url().includes("/passkey/generate-authenticate-options")) options += 1; });
  await page.goto("/login");
  await expect.poll(() => options).toBeGreaterThan(0); // the autofill request is pending
  await page.getByRole("button", { name: "Mit Passkey anmelden" }).click();
  await expect(page).toHaveURL(/\/merchant/);
  expect(await page.evaluate(() => (window as unknown as { aborted?: boolean }).aborted)).toBe(true);
});

// Reviewer, #374: pressed while the autofill's options request is still on its way, the button's prompt is the first. The
// autofill then starts and ends it; the button tries once more and signs in. The autofill's options are held back 1.5 s, and
// the button's prompt answers only after 2.5 s, so the autofill starts in the middle of it. The autofill request itself
// never answers, so only the button can sign in.
test("„Mit Passkey anmelden“ pressed before the autofill has started still signs in", async ({ page, baseURL }) => {
  const { cookies } = await owner(baseURL);
  await page.context().addCookies(cookies);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto("/merchant/more");
  await page.getByRole("button", { name: /Passkey hinzufügen/ }).click();
  await expect(page.locator(".ow-prog-outcome")).toHaveText("Passkey hinzugefügt. Du kannst dich jetzt damit anmelden.");
  await page.context().clearCookies();
  await page.addInitScript(() => {
    const real = navigator.credentials.get.bind(navigator.credentials);
    // The autofill request only waits (so only the button can sign in); the button's prompt answers after 2.5 s.
    navigator.credentials.get = options => options?.mediation === "conditional"
      ? new Promise((_, reject) => { (window as unknown as { waiting: number }).waiting = ((window as unknown as { waiting?: number }).waiting ?? 0) + 1; options.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))); })
      : new Promise((resolve, reject) => {
      const timer = setTimeout(() => real(options).then(resolve, reject), 2_500);
      options?.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); });
    });
  });
  let first = true, asked = 0;
  await page.route("**/api/auth/passkey/generate-authenticate-options*", async route => {
    asked += 1;
    if (first) { first = false; await new Promise(resolve => setTimeout(resolve, 1_500)); }
    await route.continue();
  });
  await page.goto("/login");
  // Development mounts the form twice, so two autofill requests can go out at once. Pressed while the second one's options
  // were still coming too, both would end the button's prompt, one more than its one retry: wait until every autofill
  // request but the held one waits in the browser.
  await expect.poll(async () => asked > 0 && await page.evaluate(() => (window as unknown as { waiting?: number }).waiting ?? 0) === asked - 1).toBe(true);
  await page.getByRole("button", { name: "Mit Passkey anmelden" }).click();
  await expect(page).toHaveURL(/\/merchant/, { timeout: 15_000 });
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

// ENG-383, Design: the button is there from the first paint, so the lines under it do not jump at hydration.
test("the sign-in page does not move when it becomes interactive", async ({ browser, baseURL }) => {
  const top = async (javaScriptEnabled: boolean) => {
    // Reduced motion: the sheet's arrival (a few px of travel) would otherwise be measured mid-way.
    const context = await browser.newContext({ baseURL, javaScriptEnabled, reducedMotion: "reduce", viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.goto("/login");
    if (javaScriptEnabled) await expect(page.getByRole("button", { name: "Mit Passkey anmelden" })).toBeEnabled();
    const box = await page.getByText(/Noch kein (Konto|Zugang)\?/).boundingBox();
    await context.close();
    return box!.y;
  };
  expect(Math.abs(await top(false) - await top(true))).toBeLessThanOrEqual(2);
});

// ENG-383: a server fault behind the button gets the form's existing line; the autofill's own failed request stays quiet.
test("a server fault behind „Mit Passkey anmelden“ says so", async ({ page }) => {
  await page.route("**/api/auth/passkey/generate-authenticate-options*", route => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Internal error" }) }));
  await page.goto("/login");
  await page.getByRole("button", { name: "Mit Passkey anmelden" }).click();
  await expect(page.getByText("Die Anmeldung ist vorübergehend nicht möglich. Deine Angaben bleiben erhalten. Versuche es später erneut.")).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

// ENG-383: closing the prompt is the person's choice: nothing is said, and the page stays as it was.
test("a closed passkey prompt from the button says nothing", async ({ page }) => {
  await page.addInitScript(() => {
    if (window.PublicKeyCredential) PublicKeyCredential.isConditionalMediationAvailable = async () => false;
    navigator.credentials.get = () => Promise.reject(new DOMException("The operation either timed out or was not allowed.", "NotAllowedError"));
  });
  await page.goto("/login");
  await page.getByRole("button", { name: "Mit Passkey anmelden" }).click();
  await expect(page.getByRole("button", { name: "Mit Passkey anmelden" })).toBeVisible(); // back from „Passkey wird geprüft …“
  await page.waitForTimeout(500);
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0); // the route announcer is an empty alert
  await expect(page).toHaveURL(/\/login$/);
});

// Last of the shared owner's tests: „Neu anmelden“ signs out, which ends the session the others reuse.
// Design, #349 round 2: a session older than 10 minutes gets a neutral step with „Neu anmelden“, not a dead end.
test("adding a passkey with an older sign-in offers to sign in again and comes back to Konto", async ({ page, baseURL }) => {
  const { email, password, cookies } = await owner(baseURL);
  await page.context().addCookies(cookies);
  // The plugin answers an old session with 403 SESSION_NOT_FRESH; stand in for the 10 minutes having passed.
  await page.route("**/api/auth/passkey/generate-register-options*", route => route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ code: "SESSION_NOT_FRESH", message: "Session is not fresh" }) }));
  await page.goto("/merchant/more");
  await page.getByRole("button", { name: /Passkey hinzufügen/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Zum Hinzufügen meldest du dich einmal mit deinem Passwort neu an." })).toBeInViewport();
  await expect(page.locator(".ow-prog-note.ow-error")).toHaveCount(0);
  await page.getByRole("button", { name: "Neu anmelden", exact: true }).click();
  await expect(page).toHaveURL(/\/login\?next=%2Fmerchant%2Fmore$/);
  await expect(page.getByText("Melde dich mit deinem Passwort an. Danach kannst du deinen Passkey hinzufügen.", { exact: true })).toBeVisible();
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.getByLabel("E-Mail-Adresse", { exact: true }).fill(email);
  await page.getByLabel("Passwort", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Anmelden", exact: true }).click();
  await expect(page).toHaveURL(/\/merchant\/more$/);
});
