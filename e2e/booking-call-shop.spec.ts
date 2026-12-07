import { randomUUID } from "node:crypto";
import { expect, request as apiRequest, test } from "@playwright/test";
import { Pool } from "pg";
import { formatCardLocator } from "../src/lib/card-locator";
import { resetPeerLimitsWith } from "./nfc-support";
import { signUp } from "./support/sign-up";

// B-H1 (audit 5 Dec): where the booking page tells a guest to call, the shop's number is a tap-to-call link; a shop without
// a number sends the guest to ask in the shop instead.
const database = new URL(process.env.DATABASE_URL ?? "http://invalid");
if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1"].includes(database.hostname)) throw new Error("Local disposable database required");
if (process.env.E2E_BASE_URL) test.use({ baseURL: process.env.E2E_BASE_URL });
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

// Its own pool: CI runs the owner specs in one worker, where ending a shared pool breaks the files after this one.
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const resetPeerLimits = () => resetPeerLimitsWith((text, params) => pool.query(text, params));
test.beforeEach(async () => { await resetPeerLimits(); });
test.afterAll(async () => { await resetPeerLimits(); await pool.end(); });

const hours = [1, 2, 3, 4, 5, 6, 7].map(weekday => ({ weekday, start: "06:00", end: "22:00", breaks: [] }));

test("a paused guest gets the shop's number to tap, or is sent to ask in the shop", async ({ page, baseURL }) => {
  const origin = { Origin: new URL(baseURL!).origin };
  const owner = await apiRequest.newContext({ baseURL, extraHTTPHeaders: origin }), guest = await apiRequest.newContext({ baseURL, extraHTTPHeaders: origin });
  const email = `call-shop-${randomUUID()}@example.test`;
  expect((await signUp(owner, { data: { name: "Synthetic salon owner", email, password: `Local!${randomUUID()}Aa` } })).status()).toBe(200);
  await pool.query('UPDATE "user" SET "emailVerified" = true WHERE email = $1', [email]);
  const { programSlug } = await (await owner.post("/api/merchant/onboard", { data: { businessName: "Synthetic Salon", locationName: "Kassel Mitte", city: "Kassel", country: "DE", timezone: "Europe/Berlin", locale: "de", currency: "EUR", rulesText: "Synthetic rules.", rewardTitle: "Kaffee", programName: "Synthetic", programType: "stamp", rewardCost: 10 } })).json() as { programSlug: string };
  await pool.query("INSERT INTO booking_settings (tenant_id, location_id, enabled) SELECT tenant_id, location_id, true FROM programs WHERE slug = $1", [programSlug]);
  expect((await owner.put("/api/merchant/booking/setup", { data: {
    settings: { shopType: "barber", leadTimeMin: 0, maxDaysAhead: 42, cancelDeadlineHours: 0, maxReschedulesPerMonth: 2, autoConfirm: false, noShowBlockAfter: 3, maxOpenPerCard: 2 },
    services: [{ name: "Haarschnitt", durationMin: 30, priceMinor: 2500 }], staff: [{ name: "Lena", workingHours: hours }] } })).status()).toBe(200);
  const { cardToken } = await (await guest.post("/api/enroll", { data: { slug: programSlug, acceptedTerms: true, marketingOptIn: false } })).json() as { cardToken: string };
  await pool.query("INSERT INTO booking_blocked_customers (tenant_id, membership_id) SELECT tenant_id, id FROM memberships WHERE card_token = $1", [cardToken]);

  await page.goto(`/card/${cardToken}/termin`);
  const paused = page.getByRole("status").filter({ hasText: "Online-Termine sind für deine Karte pausiert." });
  await expect(paused).toHaveText("Online-Termine sind für deine Karte pausiert. Frag im Geschäft nach.");
  await expect(page.locator('a[href^="tel:"]')).toHaveCount(0);

  await pool.query("UPDATE locations SET contact_phone = '0561 739 2214' WHERE id = (SELECT location_id FROM programs WHERE slug = $1)", [programSlug]);
  await page.reload();
  await expect(paused).toHaveText("Online-Termine sind für deine Karte pausiert. Ruf kurz an: 0561 739 2214.");
  const call = paused.getByRole("link", { name: "0561 739 2214" });
  await expect(call).toHaveAttribute("href", "tel:05617392214");
  // A target a thumb can hit (WCAG 2.5.8: 24 px).
  expect((await call.boundingBox())!.height).toBeGreaterThanOrEqual(24);

  // A cancel refused as too late, in „Deine Termine“: the moment the guest most needs the number (Design, #454).
  const card = formatCardLocator((await pool.query("SELECT card_locator FROM memberships WHERE card_token = $1", [cardToken])).rows[0].card_locator);
  const [{ serviceId, staffId }] = (await pool.query('SELECT sv.id AS "serviceId", st.id AS "staffId" FROM booking_services sv JOIN booking_staff st ON st.tenant_id = sv.tenant_id JOIN programs p ON p.tenant_id = sv.tenant_id WHERE p.slug = $1', [programSlug])).rows;
  const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  expect((await owner.post("/api/merchant/booking/caller", { data: { card, serviceId, staffId, start: `${day}T08:00:00.000Z`, customerName: "Gast", idempotencyKey: randomUUID() } })).status()).toBe(201);
  await page.route("**/appointments/*/cancel", route => route.fulfill({ status: 409, json: { error: "Dafür ist es jetzt zu spät.", code: "TOO_LATE" } }));
  await page.reload();
  await page.getByRole("button", { name: "Absagen" }).first().click();
  await page.getByRole("button", { name: "Ja, absagen" }).click();
  const late = page.getByRole("alert").filter({ hasText: "Dafür ist es jetzt zu spät." });
  await expect(late).toHaveText("Dafür ist es jetzt zu spät. Ruf kurz an: 0561 739 2214.");
  await expect(late.getByRole("link", { name: "0561 739 2214" })).toHaveAttribute("href", "tel:05617392214");
  // The question closes under the refusal (Design, #454).
  await expect(page.getByRole("button", { name: "Ja, absagen" })).toHaveCount(0);
  // NOT_FOUND on a cancel means the card or its programme is gone: the line says so, with the number (Design, #456).
  await page.unrouteAll();
  await page.route("**/appointments/*/cancel", route => route.fulfill({ status: 404, json: { error: "Diese Karte haben wir nicht gefunden.", code: "NOT_FOUND" } }));
  await page.getByRole("button", { name: "Absagen" }).first().click();
  await page.getByRole("button", { name: "Ja, absagen" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Online-Termine gehen hier gerade nicht." })).toHaveText("Online-Termine gehen hier gerade nicht. Ruf kurz an: 0561 739 2214.");
  await expect(page.getByRole("button", { name: "Ja, absagen" })).toHaveCount(0);
  // A refusal a retry can fix keeps the question, so the retry is one tap.
  await page.unrouteAll();
  await page.route("**/appointments/*/cancel", route => route.fulfill({ status: 429, json: { error: "Zu viele Versuche.", code: "RATE_LIMIT" } }));
  await page.getByRole("button", { name: "Absagen" }).first().click();
  await page.getByRole("button", { name: "Ja, absagen" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Zu viele Versuche." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Ja, absagen" })).toBeVisible();
  await page.getByRole("button", { name: "Behalten" }).click();
  await page.unrouteAll();

  // Terms the owner edited keep the default's „ruf dann kurz an“: it gets the number too.
  await pool.query("UPDATE booking_settings SET terms_text = $1 WHERE location_id = (SELECT location_id FROM programs WHERE slug = $2)", ["Bitte pünktlich sein. Nach drei verpassten Terminen ohne Absage sind die Online-Termine für dich pausiert; ruf dann kurz an.", programSlug]);
  await pool.query("DELETE FROM booking_blocked_customers WHERE membership_id = (SELECT id FROM memberships WHERE card_token = $1)", [cardToken]);
  await page.reload();
  await page.getByRole("button", { name: /Haarschnitt/ }).click();
  await page.locator(".booking-flow button[aria-pressed]").filter({ hasText: /^\p{L}{2} \d{2}\.\d{2}\.$/u }).first().click();
  await page.locator(".booking-flow button").filter({ hasText: /^\d{2}:\d{2}$/ }).first().click();
  await page.getByRole("button", { name: "Regeln des Geschäfts" }).click();
  const terms = page.getByText("Bitte pünktlich sein.", { exact: false });
  await expect(terms).toHaveText("Bitte pünktlich sein. Nach drei verpassten Terminen ohne Absage sind die Online-Termine für dich pausiert; ruf dann kurz an: 0561 739 2214.");
  await expect(terms.getByRole("link", { name: "0561 739 2214" })).toHaveAttribute("href", "tel:05617392214");
  // Without a number the owner's words stay as written: no „frag im Geschäft nach“ in their text.
  await pool.query("UPDATE locations SET contact_phone = NULL WHERE id = (SELECT location_id FROM programs WHERE slug = $1)", [programSlug]);
  await page.reload();
  await page.getByRole("button", { name: /Haarschnitt/ }).click();
  await page.locator(".booking-flow button[aria-pressed]").filter({ hasText: /^\p{L}{2} \d{2}\.\d{2}\.$/u }).first().click();
  await page.locator(".booking-flow button").filter({ hasText: /^\d{2}:\d{2}$/ }).first().click();
  await page.getByRole("button", { name: "Regeln des Geschäfts" }).click();
  await expect(terms).toHaveText("Bitte pünktlich sein. Nach drei verpassten Terminen ohne Absage sind die Online-Termine für dich pausiert; ruf dann kurz an.");
  await pool.query("UPDATE locations SET contact_phone = '0561 739 2214' WHERE id = (SELECT location_id FROM programs WHERE slug = $1)", [programSlug]);
  await pool.query("INSERT INTO booking_blocked_customers (tenant_id, membership_id) SELECT tenant_id, id FROM memberships WHERE card_token = $1", [cardToken]);

  // The longest number the Kontakt field takes, at 200 % text on 320 px: it wraps inside the notice, its stop stays with it.
  await pool.query("UPDATE locations SET contact_phone = '+49 (0) 561 / 739 22 14-0' WHERE id = (SELECT location_id FROM programs WHERE slug = $1)", [programSlug]);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.reload();
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  const long = paused.getByRole("link", { name: "+49 (0) 561 / 739 22 14-0" });
  await expect(long).toHaveAttribute("href", "tel:+4956173922140");
  await expect(paused).toHaveText("Online-Termine sind für deine Karte pausiert. Ruf kurz an: +49 (0) 561 / 739 22 14-0.");
  expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= innerWidth)).toBe(true);
  // The number with its stop (one box) stays inside the notice.
  const box = (await paused.boundingBox())!, number = (await paused.locator("span:has(> a)").boundingBox())!;
  expect(number.x + number.width).toBeLessThanOrEqual(box.x + box.width);
});
