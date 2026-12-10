import { randomUUID } from "node:crypto";
import { expect, request as apiRequest, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "pg";
import { formatCardLocator } from "../src/lib/card-locator";
import { resetPeerLimitsWith } from "./nfc-support";
import { signUp } from "./support/sign-up";
import { smallTargets } from "./support/targets";

// H0 (Design, 4 Dec; DESIGN.md › Actions): a text action has one look everywhere: ink 14/720 (the Kasse's 16), its label
// underlined, no fill or border; it starts on its container's text edge (or ends a row or a title line), and its 44 target
// adds no height. A link inside a sentence is ink, underlined, 650, at the sentence's size. Measured on the rendered pages.
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const database = new URL(process.env.DATABASE_URL ?? "http://invalid");
if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1"].includes(database.hostname)) throw new Error("Local disposable database required");
if (process.env.E2E_BASE_URL) test.use({ baseURL: process.env.E2E_BASE_URL });
const resetPeerLimits = () => resetPeerLimitsWith((text, params) => pool.query(text, params));
test.describe.configure({ mode: "serial" });
test.afterAll(async () => { await resetPeerLimits(); await pool.end(); });

type Fault = { label: string; why: string };
/** Every visible text action and inline link on the page, and what breaks the rule. */
const textActionFaults = (page: Page) => page.evaluate(() => {
  const faults: { label: string; why: string }[] = [];
  const clear = (c: string) => c === "transparent" || /rgba\(.*,\s*0\)$/.test(c);
  const probe = (host: Element, prop: "color" | "fontSize", value: string) => {
    const el = document.createElement("span"); el.style[prop] = value; host.append(el);
    const out = getComputedStyle(el)[prop]; el.remove(); return out;
  };
  const underlined = (el: Element) => [el, ...el.querySelectorAll("span")].some(e => getComputedStyle(e).textDecorationLine.includes("underline"));
  const block = (el: Element) => { let p = el.parentElement!; while (/^(inline|contents)$/.test(getComputedStyle(p).display)) p = p.parentElement!; return p; };
  const textBox = (el: Element) => { const r = document.createRange(); r.selectNodeContents(el); const rects = [...r.getClientRects()].filter(b => b.width && b.height); return rects.length ? { left: Math.min(...rects.map(b => b.left)), right: Math.max(...rects.map(b => b.right)) } : el.getBoundingClientRect(); };
  const kasse = location.pathname.startsWith("/cashier");
  // Design's after keeps the day view's blocked-customers link under the page head.
  const FLOATING = ["Gesperrt: 1 Kunde"];
  const SKIP = ".ow-brand, .ow-topbar-brand, nav, [role=tablist], [role=radiogroup], [role=group], .legal-links, footer, [popover], .ow-stepper, .ow-seg, .ow-days, [aria-hidden=true], [class*=preview]:not([class*=cashier-preview]), [class*=Preview], .ow-cardline";
  for (const el of document.querySelectorAll<HTMLElement>("a[href], button, summary")) {
    const box = el.getBoundingClientRect(), style = getComputedStyle(el);
    const label = (el.innerText || "").trim().replace(/\s+/g, " ").slice(0, 40);
    if (!label || !box.width || style.visibility === "hidden" || el.closest(SKIP) || el.closest("dialog:not([open]), [hidden], [inert]")) continue;
    if (!clear(style.backgroundColor) || (parseFloat(style.borderTopWidth) > 0 && !clear(style.borderTopColor))) continue;
    if (/(^|\s|_)(row|more|rewardRow|chip|ow-back|ow-prog-row|ow-tile-q|ow-board-q|ow-goal|ow-utility|ow-iconbtn|help)\b|__(row|more|rewardRow|chip|help|rowButton|back)/.test(String(el.className)) || el.matches("[data-danger], [data-back]")) continue;
    const ink = probe(el.parentElement!, "color", "var(--color-ink)");
    if (style.display === "inline") {
      const parentSize = getComputedStyle(el.parentElement!).fontSize;
      if (style.color !== ink) faults.push({ label, why: `inline link colour ${style.color}` });
      if (style.fontWeight !== "650") faults.push({ label, why: `inline link weight ${style.fontWeight}` });
      if (style.fontSize !== parentSize) faults.push({ label, why: `inline link ${style.fontSize} in a ${parentSize} sentence` });
      if (!underlined(el)) faults.push({ label, why: "inline link not underlined" });
      continue;
    }
    const size = probe(el.parentElement!, "fontSize", kasse ? "var(--text-16)" : "var(--text-14)");
    if (style.color !== ink) faults.push({ label, why: `colour ${style.color}` });
    if (style.fontSize !== size) faults.push({ label, why: `size ${style.fontSize}` });
    if (style.fontWeight !== "720") faults.push({ label, why: `weight ${style.fontWeight}` });
    if (!underlined(el)) faults.push({ label, why: "not underlined" });
    // Its target adds no height: the margin box is the 20 px line (more only when the label wraps).
    const outer = box.height + parseFloat(style.marginTop) + parseFloat(style.marginBottom);
    const range = document.createRange(); range.selectNodeContents(el);
    const rows = new Set([...range.getClientRects()].filter(b => b.height).map(b => Math.round(b.top))).size || 1;
    // „Passwort vergessen?“ (founder, 4 Dec) keeps its pre-H0 place at the password field's right edge, pinned below.
    const forgot = label === "Passwort vergessen?" && Boolean(el.closest("form")?.querySelector("#login-password"));
    if (!forgot && outer > parseFloat(style.lineHeight) * rows + 1) faults.push({ label, why: `adds height: ${Math.round(outer)} for ${rows} line(s)` });
    // Its text starts on the container's text edge, or it ends a row or a title line.
    const holder = block(el), hs = getComputedStyle(holder), hb = holder.getBoundingClientRect();
    const left = hb.left + parseFloat(hs.borderLeftWidth) + parseFloat(hs.paddingLeft), right = hb.right - parseFloat(hs.borderRightWidth) - parseFloat(hs.paddingRight);
    const text = textBox(el);
    const icon = el.querySelector("svg"); const start = icon && icon.getBoundingClientRect().left < text.left ? icon.getBoundingClientRect().left : text.left;
    if (forgot ? Math.abs(box.right - document.querySelector("#login-password")!.getBoundingClientRect().right) > 1 : Math.abs(start - left) > 1 && Math.abs(box.right - right) > 1) faults.push({ label, why: forgot ? `ends at ${Math.round(box.right)}, not the password field's right edge` : `text at ${Math.round(start)}, container edge ${Math.round(left)}` });
    // Its 44 target never runs into another control's box (rounding allowed), in the same layer (page or overlay).
    const layer = el.closest("dialog, [role=dialog], [role=alertdialog]");
    for (const other of document.querySelectorAll<HTMLElement>("a[href], button, input:not([type=hidden]), select, textarea, summary")) {
      if (other === el || other.contains(el) || el.contains(other) || other.closest("dialog, [role=dialog], [role=alertdialog]") !== layer || other.closest(SKIP) || !other.getClientRects().length) continue;
      const ob = other.getBoundingClientRect();
      if (Math.min(box.right, ob.right) - Math.max(box.left, ob.left) > 1 && Math.min(box.bottom, ob.bottom) - Math.max(box.top, ob.top) > 1) faults.push({ label, why: `its target runs into „${(other.innerText || other.getAttribute("aria-label") || other.tagName).trim().slice(0, 30)}“` });
    }
    // P3: never beside a filled or outlined button on its line.
    const line = { top: box.top + parseFloat(style.marginTop) * -1, bottom: box.bottom + parseFloat(style.marginBottom) };
    for (const other of holder.querySelectorAll<HTMLElement>("a, button")) {
      if (other === el) continue;
      const os = getComputedStyle(other), ob = other.getBoundingClientRect();
      const filled = !clear(os.backgroundColor) || (parseFloat(os.borderTopWidth) > 0 && !clear(os.borderTopColor));
      if (filled && ob.height && ob.top < line.bottom - 1 && ob.bottom > line.top + 1) faults.push({ label, why: `beside the button „${other.innerText.trim().slice(0, 30)}“` });
    }
    // It lives in a container (a panel, sheet, dialog or save bar: a filled or outlined box) or a page head, never on the ground.
    let boxed = false;
    for (let up = el.parentElement; up && up !== document.body && !boxed; up = up.parentElement) {
      const us = getComputedStyle(up);
      boxed = up.matches("header, .ow-pagehead, [role=dialog], dialog") || !clear(us.backgroundColor) || (parseFloat(us.borderTopWidth) > 0 && !clear(us.borderTopColor) && parseFloat(us.borderLeftWidth) > 0);
    }
    if (!boxed && !FLOATING.includes(label)) faults.push({ label, why: "on the page ground, outside a container" });
  }
  return faults;
}) as Promise<Fault[]>;

/** The screen's back links: at most one, top left on the gutter, above everything but the shell's head. */
const backLinks = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-back], .ow-back")].filter(el => el.getClientRects().length).map(el => {
  const box = el.getBoundingClientRect(), main = document.querySelector("main")!.getBoundingClientRect(), heading = document.querySelector("main h1, main h2, header h1");
  return { label: el.innerText.trim(), first: !heading || box.bottom <= heading.getBoundingClientRect().top + 1, gutter: Math.abs(el.querySelector("svg path")!.getBoundingClientRect().left - main.left - parseFloat(getComputedStyle(document.querySelector("main")!).paddingLeft)) <= 1 }; // the path's box, its 1 px stroke half outside
}));

const views = [{ width: 390, height: 844 }, { width: 1280, height: 800 }] as const;
const schemes = ["light", "dark"] as const;
let shop: { owner: string; slug: string; reward: string; day: string; number: string };

test.beforeAll(async ({ baseURL }) => {
  await resetPeerLimits();
  const origin = { Origin: new URL(baseURL!).origin };
  const owner = await apiRequest.newContext({ baseURL, extraHTTPHeaders: origin }), guest = await apiRequest.newContext({ baseURL, extraHTTPHeaders: origin });
  const email = `h0-owner-${randomUUID()}@example.test`;
  expect((await signUp(owner, { data: { name: "Synthetic salon owner", email, password: `Local!${randomUUID()}Aa` } })).status()).toBe(200);
  await pool.query('UPDATE "user" SET "emailVerified" = true WHERE email = $1', [email]);
  const { programSlug } = await (await owner.post("/api/merchant/onboard", { data: { businessName: "Synthetic Salon", locationName: "Kassel Mitte", city: "Kassel", country: "DE", timezone: "Europe/Berlin", locale: "de", currency: "EUR", rulesText: "Synthetic rules.", rewardTitle: "Kaffee", programName: "Synthetic", programType: "stamp", rewardCost: 10 } })).json() as { programSlug: string };
  await pool.query("INSERT INTO booking_settings (tenant_id, location_id, enabled) SELECT tenant_id, location_id, true FROM programs WHERE slug = $1", [programSlug]);
  const hours = [1, 2, 3, 4, 5, 6, 7].map(weekday => ({ weekday, start: "06:00", end: "22:00", breaks: [] }));
  expect((await owner.put("/api/merchant/booking/setup", { data: {
    settings: { shopType: "barber", leadTimeMin: 0, maxDaysAhead: 42, cancelDeadlineHours: 24, maxReschedulesPerMonth: 2, autoConfirm: true, noShowBlockAfter: 3, maxOpenPerCard: 2 },
    services: [{ name: "Haarschnitt", durationMin: 30, priceMinor: 2500 }], staff: [{ name: "Lena", workingHours: hours }] } })).status()).toBe(200);
  const { cardToken } = await (await guest.post("/api/enroll", { data: { slug: programSlug, acceptedTerms: true, marketingOptIn: false } })).json() as { cardToken: string };
  const number = formatCardLocator((await pool.query("SELECT card_locator FROM memberships WHERE card_token = $1", [cardToken])).rows[0].card_locator);
  const [{ serviceId, staffId }] = (await pool.query("SELECT sv.id AS \"serviceId\", st.id AS \"staffId\" FROM booking_services sv JOIN booking_staff st ON st.tenant_id = sv.tenant_id JOIN programs p ON p.tenant_id = sv.tenant_id WHERE p.slug = $1", [programSlug])).rows;
  const when = new Date(); when.setUTCDate(when.getUTCDate() + 3);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(when);
  expect((await owner.post("/api/merchant/booking/caller", { data: { card: number, serviceId, staffId, start: `${day}T09:00:00.000Z`, customerName: "Gast", idempotencyKey: randomUUID() } })).status()).toBe(201);
  // A second reward and a card news line, so the reward and news pages carry their closing rows.
  expect((await owner.post("/api/merchant/program/rewards", { data: { programSlug, action: "create", title: "Haarwäsche", cost: 15 } })).ok()).toBe(true);
  const { programId } = await (await owner.get("/api/me")).json() as { programId: string };
  expect((await owner.post("/api/merchant/program/extras", { data: { programId, cardNews: "Ab Montag neue Öffnungszeiten." } })).status()).toBe(200);
  const [{ id: reward }] = (await pool.query("SELECT r.id FROM rewards r JOIN programs p ON p.id = r.program_id WHERE p.slug = $1 LIMIT 1", [programSlug])).rows;
  shop = { owner: JSON.stringify(await owner.storageState()), slug: programSlug, reward, day, number };
  await owner.dispose(); await guest.dispose();
});

const open = async (browser: Browser, baseURL: string | undefined, view: typeof views[number], colorScheme: typeof schemes[number], signedIn: boolean) => {
  const context = await browser.newContext({ baseURL, viewport: view, colorScheme, reducedMotion: "reduce", hasTouch: view.width < 768, storageState: signedIn ? JSON.parse(shop.owner) : undefined });
  return { context, page: await context.newPage() };
};
const check = async (page: Page, where: string, view: typeof views[number]) => {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished))).catch(() => {});
  await expect.poll(() => textActionFaults(page), { message: where }).toEqual([]);
  if (view.width < 768) expect(await smallTargets(page, { exempt: "[class*=preview], [class*=Preview], .ow-cardline" }), where).toEqual([]);
};

for (const view of views) for (const scheme of schemes) {
  test(`${view.width} ${scheme}: the guest card, the booking steps and the sign-in pages`, async ({ browser, baseURL }) => {
    await resetPeerLimits();
    const { context, page } = await open(browser, baseURL, view, scheme, false);
    const { cardToken: card } = await (await page.request.post("/api/enroll", { data: { slug: shop.slug, acceptedTerms: true, marketingOptIn: false }, headers: { Origin: new URL(baseURL!).origin } })).json() as { cardToken: string };
    await page.goto(`/card/${card}`);
    await expect(page.locator(".customer-qr img")).toBeVisible();
    await check(page, "card", view);
    // The e-mail sheet with an unconfirmed address (the feature is off in the test env, so its read is answered here).
    await page.route("**/api/card/*/contact", route => route.request().method() === "GET" ? route.fulfill({ json: { available: true, marketingAvailable: false, contactPresent: true, emailVerified: false, marketingEmail: false, maskedEmail: "m***@example.test", pending: "recovery", linkExpired: false, marketingSince: null, recoverUrl: "/recover", offer: false } }) : route.continue());
    await page.reload();
    await page.getByRole("button", { name: /Karte sichern/ }).click();
    await expect(page.getByRole("button", { name: "Andere Adresse eingeben" })).toBeVisible();
    await check(page, "the e-mail sheet, unconfirmed", view);
    // Its remove confirm: both buttons fill the sheet at every width (Design, batch check).
    await page.getByRole("button", { name: "Adresse entfernen" }).click();
    const confirm = page.getByRole("button", { name: "Abbrechen", exact: true });
    await expect(confirm).toBeVisible();
    expect(await confirm.evaluate(el => { const row = el.parentElement!, s = getComputedStyle(row), inner = row.getBoundingClientRect().width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
      return [...row.querySelectorAll(":scope > button")].map(b => Math.round(b.getBoundingClientRect().width - inner)); })).toEqual([0, 0]);
    await confirm.click();
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.goto(`/card/${card}/termin`);
    await expect(page.getByRole("heading", { name: "Leistung wählen" })).toBeVisible();
    await check(page, "booking step 1", view);
    expect(await backLinks(page)).toEqual([{ label: "Treuekarte", first: true, gutter: true }]);
    await page.getByRole("button", { name: /Haarschnitt/ }).click();
    await expect(page.getByRole("button", { name: /\d\d\.\d\d\./ }).first()).toBeVisible();
    await check(page, "booking step 2", view);
    expect((await backLinks(page)).map(link => link.label)).toEqual(["Zurück"]);
    // A day well past the 24 h deadline, so the booked appointment can be moved later („Nicht verschieben“).
    await page.getByRole("button", { name: /\d\d\.\d\d\./ }).last().click();
    await check(page, "booking step 3", view);
    expect((await backLinks(page)).map(link => link.label)).toEqual(["Zurück"]);
    await page.getByRole("button", { name: /^\d\d:\d\d$/ }).first().click();
    await expect(page.getByLabel("Dein Name")).toBeVisible();
    await check(page, "booking step 4", view);
    // The top link and the browser's Back walk the same steps (the link calls the flow's history-backed back()).
    expect((await backLinks(page)).map(link => link.label)).toEqual(["Zurück"]);
    await page.getByRole("button", { name: "Zurück", exact: true }).click();
    await expect(page.getByText("3 von 4")).toBeVisible();
    await page.goBack();
    await expect(page.getByText("2 von 4")).toBeVisible();
    await page.goForward(); await page.goForward();
    await expect(page.getByLabel("Dein Name")).toBeVisible();
    await page.getByLabel("Dein Name").fill("Mia");
    await page.getByRole("button", { name: "Termin buchen" }).click();
    await expect(page.getByRole("button", { name: "Noch einen Termin buchen" })).toBeVisible();
    await check(page, "booking success", view);
    // Opened, „Meine Termine“ is its own panel after the done panel, never inside it (Design r2 on #425).
    await page.getByRole("button", { name: /offener Termin/ }).click();
    await expect(page.locator("#booking-mine section")).toBeVisible();
    expect(await page.evaluate(() => ({ inside: Boolean(document.querySelector("#booking-mine")!.closest("section")), gap: Math.round(document.querySelector("#booking-mine section")!.getBoundingClientRect().top - document.querySelector("#booking-step-title")!.closest("section")!.getBoundingClientRect().bottom) }))).toEqual({ inside: false, gap: 16 });
    await page.getByRole("button", { name: /offener Termin/ }).click();
    expect(await backLinks(page), "none on the success panel: „Zur Karte“ is its primary").toEqual([]);
    await page.getByRole("button", { name: "Noch einen Termin buchen" }).click();
    await expect(page.getByRole("heading", { name: "Meine Termine" })).toBeVisible();
    await check(page, "booking step 1 with Meine Termine", view);
    expect((await backLinks(page)).map(link => link.label)).toEqual(["Treuekarte"]);
    await expect(page.getByRole("link", { name: "Zurück zur Karte" })).toHaveCount(0);
    // Step 2 with an open appointment: the folded line is the step's last line; opened, the list is its own panel 16 under.
    await page.getByRole("button", { name: /Haarschnitt/ }).click();
    await page.getByRole("button", { name: /offener Termin/ }).click();
    await expect(page.locator("#booking-mine section")).toBeVisible();
    expect(await page.evaluate(() => ({ inside: Boolean(document.querySelector("#booking-mine")!.closest("section")), gap: Math.round(document.querySelector("#booking-mine section")!.getBoundingClientRect().top - document.querySelector("section.booking-flow")!.getBoundingClientRect().bottom) }))).toEqual({ inside: false, gap: 16 });
    // Moving it: the day step's back link says „Nicht verschieben“.
    await page.getByRole("button", { name: "Verschieben" }).click();
    await expect(page.getByRole("button", { name: "Nicht verschieben" })).toBeVisible();
    expect((await backLinks(page)).map(link => link.label)).toEqual(["Nicht verschieben"]);
    await check(page, "moving: the day step", view);
    for (const [path, label] of [["/forgot-password", "Anmeldung"], ["/reset-password", "Anmeldung"], ["/login", null]] as const) {
      await page.goto(path);
      await expect(page.locator("main h1")).toBeVisible();
      // /reset-password renders its form first and turns to „expired“ in an effect when there is no token: poll, do not read once.
      await expect.poll(() => backLinks(page), { message: path }).toEqual(label ? [{ label, first: true, gutter: true }] : []);
      await expect(page.getByRole("link", { name: "Zurück zur Anmeldung" })).toHaveCount(0);
    }
    // Register after sending (Marketing, 4 Dec): no back link; „Zur Anmeldung“ is the way on, a text action.
    await page.goto("/register");
    await page.getByLabel("Dein Name").fill("Synthetic Inhaberin");
    await page.getByLabel("E-Mail-Adresse").fill(`h0-register-${randomUUID()}@example.test`);
    const password = `Local!${randomUUID()}Aa`;
    await page.getByLabel("Passwort", { exact: true }).fill(password);
    await page.getByLabel("Passwort wiederholen").fill(password);
    await page.getByRole("button", { name: "Konto erstellen" }).click();
    await expect(page.getByRole("heading", { name: "Schau in dein Postfach." })).toBeVisible();
    expect(await backLinks(page)).toEqual([]);
    await expect(page.getByRole("link", { name: "Zur Anmeldung" })).toHaveAttribute("href", "/login");
    await check(page, "register sent", view);
    // „Passwort vergessen?“ ends at the password field's right edge, its text 20 under the field (as rc b64f0ff3).
    await page.goto("/login");
    expect(await page.evaluate(() => {
      const field = document.querySelector("#login-password")!.getBoundingClientRect(), link = document.querySelector<HTMLElement>("a[href='/forgot-password']")!;
      const range = document.createRange(); range.selectNodeContents(link); const text = range.getBoundingClientRect();
      return { right: Math.round(link.getBoundingClientRect().right - field.right), under: Math.abs(text.top - field.bottom - 20) <= 1 };
    })).toEqual({ right: 0, under: true });
    for (const path of ["/login", "/register", "/forgot-password", "/gibt-es-nicht"]) {
      await page.goto(path);
      await expect(page.locator("main h1")).toBeVisible();
      await check(page, path, view);
    }
    await context.close();
  });

  test(`${view.width} ${scheme}: the owner pages, the appointment dialog and the Kasse`, async ({ browser, baseURL }) => {
    await resetPeerLimits();
    const { context, page } = await open(browser, baseURL, view, scheme, true);
    for (const path of ["/merchant", "/merchant/customers", "/merchant/termine/einrichten", "/merchant/settings", `/merchant/program/rewards/${shop.reward}`]) {
      await page.goto(path);
      await expect(page.locator("h1").first()).toBeVisible();
      await check(page, path, view);
    }
    // P5: at rest Einrichten shows no save bar; once dirty, on desktop the bar keeps the form card's edges.
    await page.goto("/merchant/termine/einrichten");
    const goal = page.getByLabel(/Dein Ziel/);
    await expect(goal).toBeVisible();
    await expect(page.locator(".ow-savebar")).toHaveCount(0);
    await goal.fill(`Mehr Termine am Vormittag ${Date.now()}`); // the earlier views saved theirs
    await expect(page.locator(".ow-savebar")).toBeVisible();
    if (view.width >= 1024) expect(await page.evaluate(() => { const bar = document.querySelector(".ow-savebar")!.getBoundingClientRect(), form = document.querySelector("form.ow-card")!.getBoundingClientRect(); return [Math.round(bar.left - form.left), Math.round(bar.right - form.right)]; })).toEqual([0, 0]);
    // On a phone it is pinned right on top of the tab bar (Design, #426).
    else expect(await page.evaluate(() => { const bar = document.querySelector<HTMLElement>(".ow-savebar")!, tabs = document.querySelector(".ow-tabs")!.getBoundingClientRect(); return { fixed: getComputedStyle(bar).position, onTabs: Math.round(bar.getBoundingClientRect().bottom - tabs.top) }; })).toEqual({ fixed: "fixed", onTabs: 0 });
    await check(page, "Einrichten, dirty", view);
    // Saved: the status alone, and the focus that pressed „Speichern“ lands on it, not on the page (Design and Reviewer, #426).
    await page.getByRole("button", { name: "Speichern", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".ow-savestate")).toContainText("Gespeichert");
    await expect(page.locator(".ow-savebar button")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains("ow-savestate"))).toBe(true);
    // A failed save lands the focus on the status line too.
    await goal.fill(`Mehr Termine am Nachmittag ${Date.now()}`);
    await page.route("**/api/merchant/booking/setup", route => route.request().method() === "PUT" ? route.fulfill({ status: 500, json: { error: "Interner Fehler" } }) : route.continue());
    await page.getByRole("button", { name: "Speichern", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.locator('.ow-savestate[data-state="error"]')).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.activeElement?.matches('.ow-savestate[data-state="error"]'))).toBe(true);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    // The card studio dirty: „Verwerfen“ is outlined, beside the primary.
    await page.goto("/merchant/program/card");
    await page.getByLabel("Geschäftsname").fill("Synthetic Salon Neu");
    await expect(page.getByRole("button", { name: "Verwerfen" })).toHaveClass(/ow-btn--secondary/);
    await page.getByRole("button", { name: "Verwerfen" }).click();
    await expect(page.locator(".ow-savebar")).toHaveCount(0);
    // Every closing row (it ends or deletes the page's object) carries the alert icon: Programm beenden, Prämie archivieren,
    // Neuigkeit entfernen.
    for (const path of ["/merchant/settings", `/merchant/program/rewards/${shop.reward}`, "/merchant/program/news"]) {
      await page.goto(path);
      await expect(page.locator("h1").first()).toBeVisible();
      const rows = page.locator(".ow-qlink[data-danger]");
      await expect(rows, path).toHaveCount(1);
      await check(page, path, view);
      for (const row of await rows.all()) expect(await row.evaluate(el => ({ icon: getComputedStyle(el, "::before").content !== "none", height: el.getBoundingClientRect().height >= 56, centred: getComputedStyle(el).justifyContent }))).toEqual({ icon: true, height: true, centred: "center" });
    }
    // Screens the sweep reaches only by a tap: Einrichten › Öffnungszeiten and the campaign builder's audience with its card link.
    await page.goto("/merchant/termine/einrichten");
    await page.getByRole("button", { name: /Öffnungszeiten/ }).click();
    await expect(page.getByRole("heading", { name: "Öffnungszeiten" })).toBeVisible();
    await check(page, "Einrichten › Öffnungszeiten", view);
    await page.goto("/merchant/campaigns");
    // The step runs its own audience preview as it opens: answer it from the start, so no real answer races the error below.
    await page.route("**/api/merchant/campaigns/preview**", route => route.fulfill({ status: 500, json: { error: "Interner Fehler" } }));
    await page.getByRole("button", { name: /Kunden zurückholen/ }).click();
    const inspect = page.getByRole("button", { name: "Zielgruppe prüfen" });
    await expect(inspect).toBeVisible();
    await expect(page.getByRole("link", { name: /Diese Karten ansehen/ })).toBeVisible();
    await check(page, "campaign builder audience", view);
    // An audience error stands 12 under the card link, as a result would.
    await expect(inspect).toBeEnabled();
    await inspect.click();
    const failed = page.locator(".ow-live-under .ow-error");
    await expect(failed).toBeVisible();
    // Line box to line box: the link's 20 px line (its box less the −12 margin) to the live region's top, once it settles.
    await expect.poll(() => failed.evaluate(el => { const link = [...document.querySelectorAll("a")].find(a => /Diese Karten ansehen/.test(a.textContent ?? ""))!; return Math.round(el.closest(".ow-live-under")!.getBoundingClientRect().top - (link.getBoundingClientRect().bottom + parseFloat(getComputedStyle(link).marginBottom))); })).toBe(12);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.goto(`/merchant/termine?date=${shop.day}`);
    await expect(page.getByRole("link", { name: "Einrichtung" })).toBeVisible();
    await check(page, "Termine", view);
    await page.getByRole("button", { name: /Haarschnitt/ }).first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await check(page, "the appointment dialog", view);
    // The dismiss is an outlined button, the last of the stacked actions, at the dialog's full width.
    expect(await dialog.evaluate(el => { const all = [...el.querySelectorAll(".ow-dialog-actions > *")]; const last = all.at(-1)!; return { outlined: last.classList.contains("ow-btn--secondary"), last: all.every(b => b.getBoundingClientRect().top <= last.getBoundingClientRect().top), full: all.every(b => Math.abs(b.getBoundingClientRect().width - el.querySelector(".ow-dialog-actions")!.getBoundingClientRect().width) < 1) }; })).toEqual({ outlined: true, last: true, full: true });
    await page.keyboard.press("Escape");
    // „Zeit blocken“: its pair stacked at the dialog's width, the outlined dismiss last (pinned in pixels).
    await page.getByRole("button", { name: "Zeit blocken" }).click();
    const block = page.getByRole("dialog", { name: "Zeit blocken" });
    await expect(block).toBeVisible();
    await expect.poll(() => block.evaluate(el => el.getBoundingClientRect().width / (el as HTMLElement).offsetWidth)).toBe(1); // landed: no scale left
    await check(page, "Zeit blocken", view);
    expect(await block.evaluate(el => { const row = el.querySelector(".ow-dialog-actions")!, all = [...row.children].map(b => b.getBoundingClientRect()), box = row.getBoundingClientRect();
      const dismiss = [...row.children].find(b => b.classList.contains("ow-btn--secondary"))!.getBoundingClientRect();
      return { two: all.length, stacked: all[0].bottom <= all[1].top || all[1].bottom <= all[0].top, full: all.every(b => Math.abs(b.width - box.width) < 1), outlinedDismissLast: dismiss.top === Math.max(...all.map(b => b.top)) }; })).toEqual({ two: 2, stacked: true, full: true, outlinedDismissLast: true });
    await page.keyboard.press("Escape");
    await page.goto("/cashier");
    await expect(page.getByRole("button", { name: /Prüfen|Kamera öffnen/ }).first()).toBeVisible();
    await check(page, "Kasse", view);
    // A typed number shows the found card: „Andere Nummer“ under „Karte öffnen“ keeps its target off the button.
    await page.getByLabel("Kartennummer oder Kartencode").fill(shop.number);
    await page.getByRole("button", { name: "Prüfen", exact: true }).click();
    await expect(page.getByRole("button", { name: "Karte öffnen", exact: true })).toBeVisible();
    await check(page, "Kasse, Karte gefunden", view);
    await context.close();
  });
}

test("/operator: its text actions too", async ({ page, baseURL }) => {
  const email = process.env.OPERATOR_E2E_EMAIL, password = process.env.OPERATOR_E2E_PASSWORD;
  test.skip(!email || !password, "needs an operator account on a server that lists it");
  expect((await page.request.post("/api/auth/sign-in/email", { data: { email, password }, headers: { Origin: new URL(baseURL!).origin } })).ok()).toBe(true);
  await page.setViewportSize(views[0]);
  await page.goto("/operator");
  await check(page, "/operator", views[0]);
});
