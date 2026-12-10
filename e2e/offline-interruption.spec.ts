import { randomUUID } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { auth } from "../src/lib/auth";
import { createMerchant } from "../src/lib/product";
import { acceptStaffInvite, createStaffInvite } from "../src/lib/staff";
import { pool } from "../src/db";

const database = new URL(process.env.DATABASE_URL ?? "http://invalid");
// Its own offline databases locally, or the CI browser job's throwaway database (the NFC helpers' rule, e2e/nfc-support.ts).
const ownDatabase = database.hostname === "localhost" && database.port === "55433" && ["/looplocal_browser_offline_079a", "/looplocal_browser_offline_079b"].includes(database.pathname);
const ciDatabase = ["localhost", "127.0.0.1"].includes(database.hostname) && database.port === "54459" && database.pathname === "/looplocal" && database.username === "looplocal";
if (process.env.NODE_ENV === "production" || !(ownDatabase || ciDatabase)) throw new Error("Owned synthetic interruption database required");
const eventKey = "looplocal.offline.events.v1", deviceKey = "looplocal.offline.device.v1";
test.afterAll(async () => { await pool.end(); });
async function fixture(browser: Browser, baseURL: string | undefined) {
  const app = new URL(baseURL ?? "http://invalid"), origin = app.origin;
  if (app.hostname !== "localhost") throw new Error("Loopback application required");
  async function identity() {
    const email = `${randomUUID()}@example.test`, password = `Local!${randomUUID()}Aa`;
    const result = await auth.api.signUpEmail({ body: { name: "Synthetic interruption operator", email, password } });
    return { id: result.user.id, email, password };
  }
  const owner = await identity(), cashier = await identity();
  const merchant = await createMerchant({ userId: owner.id, businessName: "Synthetic interruption Café", city: "Kassel", country: "DE", timezone: "Europe/Berlin", locale: "de", currency: "EUR", programName: "Interruption test", programType: "stamp", rulesText: "One explicitly confirmed synthetic visit", rewardTitle: "Coffee", rewardCost: 5 });
  const invitation = await createStaffInvite({ actorUserId: owner.id, locationId: merchant.locationId, email: cashier.email, role: "cashier" });
  await acceptStaffInvite({ userId: cashier.id, token: invitation.token });
  const context = await browser.newContext({ baseURL, extraHTTPHeaders: { Origin: origin }, viewport: { width: 390, height: 844 } });
  const ownerContext = await browser.newContext({ baseURL, extraHTTPHeaders: { Origin: origin } });
  const customer = await browser.newContext({ baseURL, extraHTTPHeaders: { Origin: origin } });
  for (const [ctx, actor] of [[context, cashier], [ownerContext, owner]] as const) expect((await ctx.request.post("/api/auth/sign-in/email", { data: { email: actor.email, password: actor.password } })).status()).toBe(200);
  const joined = await customer.request.post("/api/enroll", { data: { slug: merchant.programSlug, acceptedTerms: true, marketingOptIn: false } });
  expect(joined.status()).toBe(201);
  const token = (await joined.json()).cardToken as string;
  const card = await (await customer.request.get(`/api/card/${token}`)).json() as { scanCode: string; balance: number };
  const member = (await pool.query("SELECT id FROM memberships WHERE card_token=$1", [token])).rows[0].id as string;
  const page = await context.newPage(); await page.goto("/cashier");
  await page.getByLabel("Kartennummer oder Kartencode").fill(card.scanCode);
  const leased = page.waitForResponse(r => r.url().includes("/api/cashier/offline/lease") && r.ok());
  await page.getByRole("button", { name: "Prüfen", exact: true }).click(); await leased;
  await context.setOffline(true);
  await page.locator(".cashier-award-now").click();
  await page.getByRole("button", { name: "Offline-Vergabe vormerken", exact: true }).click();
  await expect(page.getByText("1 ausstehend", { exact: false })).toBeVisible();
  const queued = await page.evaluate(keys => ({ event: JSON.parse(localStorage.getItem(keys.event) ?? "[]")[0], deviceId: localStorage.getItem(keys.device) }), { event: eventKey, device: deviceKey });
  expect(queued.event.state).toBe("pending"); expect(queued.event.actorUserId).toBe(cashier.id);
  expect(JSON.stringify(queued)).not.toMatch(/sc_[A-Za-z0-9_-]{32}|card_[A-Za-z0-9_-]{32}/);
  // The connection's return starts an automatic sync (sales review 9); here it never reaches the server, so every test
  // starts from one durable pending event and decides itself how it is synced.
  await page.route("**/api/cashier/offline/sync", route => route.abort("failed"));
  const automatic = page.waitForRequest(r => new URL(r.url()).pathname === "/api/cashier/offline/sync");
  await context.setOffline(false);
  await automatic;
  // Chromium reports „online“ twice, ~50 ms apart: keep the second sync from the server too. It is sent at once or not at all
  // (the first one's guard), so a short bounded wait for it is enough.
  await page.waitForRequest(r => new URL(r.url()).pathname === "/api/cashier/offline/sync", { timeout: 2_000 }).catch(() => undefined);
  await page.unroute("**/api/cashier/offline/sync");
  expect((await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "[]")[0], eventKey)).state).toBe("pending");
  return { context, ownerContext, customer, cashier, member, page, queued, scanCode: card.scanCode, async close() { await Promise.all([context.close(), ownerContext.close(), customer.close()]); } };
}
function payload(f: Awaited<ReturnType<typeof fixture>>) {
  const e = f.queued.event;
  return { leaseId: e.leaseId, deviceId: f.queued.deviceId, eventId: e.eventId, eventAt: e.eventAt, award: e.award };
}
async function bookingCount(member: string) {
  return Number((await pool.query("SELECT count(*) FROM ledger_entries WHERE membership_id=$1", [member])).rows[0].count);
}
async function recover(f: Awaited<ReturnType<typeof fixture>>) {
  const page = await f.context.newPage(); let automaticSyncs = 0;
  page.on("request", r => { if (new URL(r.url()).pathname === "/api/cashier/offline/sync") automaticSyncs++; });
  await page.goto("/cashier"); await expect(page.getByText("1 ausstehend", { exact: false })).toBeVisible();
  expect(automaticSyncs).toBe(0);
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "[]")[0], eventKey)).toEqual(f.queued.event);
  expect(await page.evaluate(key => localStorage.getItem(key), deviceKey)).toBe(f.queued.deviceId);
  const sent = page.waitForRequest(r => new URL(r.url()).pathname === "/api/cashier/offline/sync");
  await page.getByRole("button", { name: "Ausstehende Vergaben synchronisieren", exact: true }).click();
  expect((await sent).postDataJSON()).toEqual(payload(f));
  await expect(page.getByText("Vom Server angenommen", { exact: false })).toBeVisible();
  expect(await bookingCount(f.member)).toBe(1);
  expect((await pool.query("SELECT balance FROM memberships WHERE id=$1", [f.member])).rows[0].balance).toBe(1);
  expect((await pool.query("SELECT count(*)::int AS n FROM offline_award_events WHERE id=$1 AND status='accepted'", [f.queued.event.eventId])).rows[0].n).toBe(1);
  await expect.poll(async () => (await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "[]")[0], eventKey)).state).toBe("accepted");
  return page;
}

test("closing before a real committed sync acknowledgement preserves the pending event and explicit recovery key", async ({ browser, baseURL }) => {
  const f = await fixture(browser, baseURL);
  let committed!: () => void, release!: () => void;
  const committedSignal = new Promise<void>(resolve => { committed = resolve; });
  const interruptedSignal = new Promise<void>(resolve => { release = resolve; });
  try {
    await f.page.route("**/api/cashier/offline/sync", async route => {
      expect(route.request().postDataJSON()).toEqual(payload(f));
      const response = await route.fetch(); expect(response.status()).toBe(200); expect(await response.json()).toMatchObject({ status: "accepted", balance: 1 });
      committed(); await interruptedSignal;
      try { await route.abort("aborted"); } catch (error) { if (!f.page.isClosed()) throw error; }
    });
    await f.page.getByRole("button", { name: "Ausstehende Vergaben synchronisieren", exact: true }).click(); await committedSignal;
    expect(await bookingCount(f.member)).toBe(1);
    expect((await f.page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "[]")[0], eventKey)).state).toBe("pending");
    await f.page.close(); release();
    const recovered = await recover(f);
    await recovered.screenshot({ path: "/tmp/loy-079-offline-recovery-proof.png", fullPage: true });
  } finally { release(); await f.close(); }
});

test("a local result-write failure after the real sync commit survives page restart without creating a second award", async ({ browser, baseURL }) => {
  const f = await fixture(browser, baseURL);
  try {
    await f.page.evaluate(key => {
      const original = Storage.prototype.setItem; let once = true;
      Storage.prototype.setItem = function (name, value) {
        if (once && name === key && JSON.parse(value).some((item: { state: string }) => item.state === "accepted")) { once = false; throw new DOMException("Synthetic result write unavailable", "QuotaExceededError"); }
        return original.call(this, name, value);
      };
    }, eventKey);
    await f.page.getByRole("button", { name: "Ausstehende Vergaben synchronisieren", exact: true }).click();
    await expect(f.page.getByText("Synthetic result write unavailable", { exact: false })).toBeVisible();
    expect(await bookingCount(f.member)).toBe(1);
    expect((await f.page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "[]")[0], eventKey)).state).toBe("pending");
    await f.page.close(); await recover(f);
  } finally { await f.close(); }
});

test("revocation before recovery blocks the restarted cashier and rejects the durable event without credit", async ({ browser, baseURL }) => {
  const f = await fixture(browser, baseURL);
  try {
    await f.page.close();
    expect((await f.ownerContext.request.post("/api/staff/revoke", { data: { userId: f.cashier.id } })).status()).toBe(200);
    const page = await f.context.newPage();
    const deniedMe = page.waitForResponse(r => new URL(r.url()).pathname === "/api/me");
    await page.goto("/cashier");
    const meResponse = await deniedMe;
    console.log("synthetic revoked cashier me status", meResponse.status());
    expect(meResponse.status()).toBe(403);
    await expect(page.getByRole("heading", { name: "Zugang gesperrt oder nicht eingerichtet", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Ausstehende Vergaben synchronisieren", exact: true })).toHaveCount(0);
    expect((await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "[]")[0], eventKey)).state).toBe("pending");
    const rejected = await f.context.request.post("/api/cashier/offline/sync", { data: payload(f) });
    expect(rejected.status()).toBe(200); expect(await rejected.json()).toMatchObject({ status: "rejected", reason: "STAFF_REVOKED" });
    expect(await bookingCount(f.member)).toBe(0);
    expect((await pool.query("SELECT balance FROM memberships WHERE id=$1", [f.member])).rows[0].balance).toBe(0);
  } finally { await f.close(); }
});

const balanceOf = async (member: string) => (await pool.query("SELECT balance FROM memberships WHERE id=$1", [member])).rows[0].balance as number;
const online = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("online")));

test("an automatic sync whose answer is lost is replayed by the next trigger without a second award", async ({ browser, baseURL }) => {
  const f = await fixture(browser, baseURL);
  try {
    let lost = false;
    await f.page.route("**/api/cashier/offline/sync", async route => {
      if (lost) return route.continue();
      lost = true;
      const response = await route.fetch(); expect(response.status()).toBe(200);
      await route.abort("failed");
    });
    await online(f.page);
    await expect.poll(() => bookingCount(f.member)).toBe(1);
    expect((await f.page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "[]")[0], eventKey)).state).toBe("pending");
    // The next trigger sends the same event again; the server answers with its stored result.
    await expect(async () => { await online(f.page); await expect(f.page.getByText("Vom Server angenommen", { exact: false })).toBeVisible({ timeout: 1_000 }); }).toPass();
    expect(await bookingCount(f.member)).toBe(1);
    expect(await balanceOf(f.member)).toBe(1);
  } finally { await f.close(); }
});

test("no automatic sync while an online booking is unresolved, and its result is not replaced", async ({ browser, baseURL }) => {
  const f = await fixture(browser, baseURL);
  try {
    let syncs = 0, blocked = true;
    await f.page.route("**/api/cashier/offline/sync", route => { syncs++; return blocked ? route.abort("failed") : route.continue(); });
    await f.page.getByLabel("Kartennummer oder Kartencode").fill(f.scanCode);
    await f.page.getByRole("button", { name: "Prüfen", exact: true }).click();
    await expect.poll(() => syncs).toBe(1); // the opened card's own sync, kept from the server here
    blocked = false;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await f.page.route("**/api/cashier/award", async route => { await held; await route.continue(); });
    const awardSent = f.page.waitForRequest(r => new URL(r.url()).pathname === "/api/cashier/award");
    await f.page.locator(".cashier-award-now").click();
    await f.page.getByRole("button", { name: "Ja, vergeben", exact: true }).click({ timeout: 2_000 }).catch(() => {});
    await awardSent;
    await online(f.page); await online(f.page);
    await f.page.waitForTimeout(1_000);
    expect(syncs).toBe(1);
    release();
    await expect(f.page.locator(".cashier-booked")).toContainText("Gebucht");
    await online(f.page);
    await expect(f.page.getByText("Vom Server angenommen", { exact: false })).toBeVisible();
    expect(syncs).toBe(2);
    // The cashier is still reading the booking: the sync shows in the panel, not in place of the result.
    await expect(f.page.locator(".cashier-booked")).toContainText("Gebucht");
    expect(await bookingCount(f.member)).toBe(2);
  } finally { await f.close(); }
});


test("a reopened card with an unresolved online booking starts no automatic sync (CTO, 3 Dec)", async ({ browser, baseURL }) => {
  const f = await fixture(browser, baseURL);
  try {
    let syncs = 0;
    await f.page.route("**/api/cashier/offline/sync", route => { syncs++; return route.abort("failed"); });
    await f.page.getByLabel("Kartennummer oder Kartencode").fill(f.scanCode);
    await f.page.getByRole("button", { name: "Prüfen", exact: true }).click();
    await expect.poll(() => syncs).toBe(1); // the opened card's own sync, kept from the server here
    // The booking's answer is a server error: the result is unclear, and its key is kept for the card.
    await f.page.route("**/api/cashier/award", route => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Synthetic outage" }) }));
    await f.page.locator(".cashier-award-now").click();
    await f.page.getByRole("button", { name: "Ja, vergeben", exact: true }).click({ timeout: 2_000 }).catch(() => {});
    await expect(f.page.getByText("Ergebnis unklar.", { exact: false })).toBeVisible();
    await f.page.locator(".card-result-head").getByRole("button", { name: "Andere Karte" }).click();
    await f.page.getByLabel("Kartennummer oder Kartencode").fill(f.scanCode);
    await f.page.getByRole("button", { name: "Prüfen", exact: true }).click();
    await expect(f.page.getByText("hat ein unklares Ergebnis", { exact: false })).toBeVisible();
    await f.page.waitForTimeout(1_000);
    expect(syncs).toBe(1);
  } finally { await f.close(); }
});

test("an automatic sync's refusal never replaces „Schon gebucht“ on a card booked minutes ago (CTO, 3 Dec)", async ({ browser, baseURL }) => {
  const f = await fixture(browser, baseURL);
  try {
    let refuse = false;
    await f.page.route("**/api/cashier/offline/sync", route => refuse
      ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ status: "rejected", reason: "LEASE_EXPIRED" }) })
      : route.abort("failed"));
    const open = async () => {
      await f.page.getByLabel("Kartennummer oder Kartencode").fill(f.scanCode);
      await f.page.getByRole("button", { name: "Prüfen", exact: true }).click();
    };
    await open();
    // An online booking on this card: it is now „Schon gebucht“ for the next minutes.
    await f.page.locator(".cashier-award-now").click();
    await f.page.getByRole("button", { name: "Ja, vergeben", exact: true }).click({ timeout: 2_000 }).catch(() => {});
    await expect(f.page.locator(".cashier-booked")).toContainText("Gebucht");
    refuse = true;
    // A second, older offline stamp of this card: both are refused, and one online stamp makes up for one of them (Design, #451).
    await f.page.evaluate(key => {
      const [first] = JSON.parse(localStorage.getItem(key) ?? "[]");
      localStorage.setItem(key, JSON.stringify([{ ...first, eventId: crypto.randomUUID(), eventAt: new Date(Date.parse(first.eventAt) - 60_000).toISOString() }, first]));
    }, eventKey);
    const refused = f.page.waitForResponse(r => new URL(r.url()).pathname === "/api/cashier/offline/sync");
    await open();
    await refused;
    await expect(f.page.getByText("Abgelehnt:", { exact: false })).toHaveCount(2); // both refusals show in the panel
    await expect(f.page.locator(".cashier-status strong")).toHaveText("Schon gebucht");
    await expect(f.page.locator(".cashier-status")).toContainText("Achtung: Auf dieser Karte wurde vor");
    // The refused row says it does not count and opens its card for an online booking (C-M5).
    const queue = f.page.getByRole("region", { name: "Offline-Vergaben" });
    await expect(queue.getByText("Zählt nicht.", { exact: false })).toHaveCount(2);
    await f.page.getByRole("button", { name: "Andere Karte", exact: true }).first().click();
    // Its two actions: the outlined one on the row's text edge, 12 under the text, and the targets do not overlap (Design, #451).
    const row = await queue.getByRole("listitem").first().evaluate(item => {
      const [open, quiet] = [...item.querySelectorAll("button")].map(button => button.getBoundingClientRect()), text = item.querySelector("span")!.getBoundingClientRect();
      return { edge: Math.round(open.left - text.left), above: Math.round(open.top - text.bottom), apart: Math.round(open.bottom - quiet.top) <= 0, described: item.querySelector("button")!.getAttribute("aria-describedby") === item.querySelector("small")!.id };
    });
    expect(row).toEqual({ edge: 0, above: 12, apart: true, described: true });
    // From the keyboard: the card opens at the top, focus leaves the panel under the dock.
    await queue.getByRole("button", { name: "Karte öffnen" }).first().focus();
    await f.page.keyboard.press("Enter");
    await expect(f.page.locator(".cashier-award-now")).toBeVisible();
    await expect(f.page.getByRole("note")).toContainText("Ohne Scan geöffnet");
    // The card head is in view (Design measured scrollY 4 at 390 x 844: the page settles a few px after the jump).
    expect(await f.page.evaluate(() => scrollY)).toBeLessThanOrEqual(8);
    // Given again online, one refused row is checked off; the other still owes its stamp and stays.
    await f.page.locator(".cashier-award-now").click();
    await f.page.getByRole("button", { name: "Ja, vergeben", exact: true }).click({ timeout: 2_000 }).catch(() => {});
    await expect(f.page.locator(".cashier-booked")).toContainText("Gebucht");
    await expect(f.page.getByText("Zählt nicht.", { exact: false })).toHaveCount(1);
  } finally { await f.close(); }
});

test("an unreadable offline queue after an online booking keeps it booked: one request, „Gebucht“, no retry (Design, #451)", async ({ browser, baseURL }) => {
  const f = await fixture(browser, baseURL);
  try {
    const before = await balanceOf(f.member);
    await f.page.evaluate(key => localStorage.setItem(key, "{not json"), eventKey);
    let awards = 0;
    f.page.on("request", request => { if (request.method() === "POST" && new URL(request.url()).pathname === "/api/cashier/award") awards++; });
    await f.page.getByLabel("Kartennummer oder Kartencode").fill(f.scanCode);
    await f.page.getByRole("button", { name: "Prüfen", exact: true }).click();
    await f.page.locator(".cashier-award-now").click();
    await f.page.getByRole("button", { name: "Ja, vergeben", exact: true }).click({ timeout: 2_000 }).catch(() => {});
    await expect(f.page.locator(".cashier-booked")).toContainText("Gebucht");
    await expect(f.page.getByText("Nicht möglich", { exact: false })).toHaveCount(0);
    expect(awards).toBe(1);
    expect(await balanceOf(f.member)).toBe(before + 1);
  } finally { await f.close(); }
});

// Chromium (and Wi-Fi reconnects) report „online“ before traffic flows, then again ~50 ms later. A trigger that arrives
// while a sync runs is remembered and runs once after it (CTO, 3 Dec), so the queue does not wait for the next card.
test("a trigger during a failing sync runs one follow-up, which syncs without a card lookup", async ({ browser, baseURL }) => {
  const f = await fixture(browser, baseURL);
  try {
    let syncs = 0, release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await f.page.route("**/api/cashier/offline/sync", async route => {
      syncs++;
      if (syncs === 1) { await held; return route.abort("internetdisconnected"); }
      return route.continue();
    });
    await online(f.page);
    await expect.poll(() => syncs).toBe(1);
    await online(f.page); // the second report while the first sync is still in flight
    release();
    await expect(f.page.getByText("Vom Server angenommen", { exact: false })).toBeVisible();
    expect(syncs).toBe(2);
    expect(await balanceOf(f.member)).toBe(1);
  } finally { await f.close(); }
});

test("a follow-up that fails on the network does not chain: two attempts while the device stays offline", async ({ browser, baseURL }) => {
  const f = await fixture(browser, baseURL);
  try {
    let syncs = 0, release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await f.page.route("**/api/cashier/offline/sync", async route => {
      syncs++;
      if (syncs === 1) await held;
      if (syncs === 2) await online(f.page); // a third report during the follow-up must not chain on a network failure
      return route.abort("internetdisconnected");
    });
    await online(f.page);
    await expect.poll(() => syncs).toBe(1);
    await online(f.page);
    release();
    await expect.poll(() => syncs).toBe(2);
    await f.page.waitForTimeout(1_500);
    expect(syncs).toBe(2);
    expect((await f.page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "[]")[0], eventKey)).state).toBe("pending");
  } finally { await f.close(); }
});
