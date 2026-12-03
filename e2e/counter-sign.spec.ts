import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import QRCode from "qrcode";
import { counterSignHtml } from "../src/lib/counter-sign";

const MANROPE = `data:font/woff2;base64,${readFileSync(resolve("public/fonts/manrope-latin.woff2")).toString("base64")}`;

test("synthetic counter sign leads with the merchant and preserves its complete QR", async ({ page }) => {
  await page.goto(pathToFileURL(resolve("demo/counter-sign.html")).href);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Demo Kaffeebar Kassel");
  const qr = page.locator(".qr svg");
  await expect(qr).toBeVisible();
  const qrBox = await qr.boundingBox();
  const attributionBox = await page.locator(".attribution").boundingBox();
  expect(qrBox).not.toBeNull();
  expect(attributionBox).not.toBeNull();
  expect(qrBox!.width).toBeGreaterThanOrEqual(250);
  expect(qrBox!.height).toBeGreaterThanOrEqual(250);
  expect(attributionBox!.y).toBeGreaterThan(qrBox!.y + qrBox!.height);
});

test("maximum accepted merchant details and join link remain complete on one A5 print page", async ({ page }) => {
  const businessName = "W".repeat(180);
  const locationName = "L".repeat(180);
  const rewardTitle = "R".repeat(180);
  const joinUrl = `https://device-test.example.com/join/${"s".repeat(120)}`;
  const qrSvg = await QRCode.toString(joinUrl, { type: "svg", margin: 1, width: 320, errorCorrectionLevel: "M" });
  await page.setViewportSize({ width: 560, height: 795 });
  await page.setContent(counterSignHtml({ businessName, locationName, joinUrl, qrSvg, programType: "stamp", rewardTitle, rewardCost: 8, fontSrc: MANROPE }));
  await page.evaluate(() => document.fonts.ready);
  await page.emulateMedia({ media: "print" });

  // The one-page promise first (Reviewer N-1, #393), so a failing layout check below cannot hide it.
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  const pdfText = pdf.toString("latin1");
  expect((pdfText.match(/\/Type\s*\/Page\b/g) ?? []).length).toBe(1);
  const mediaBox = /\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(pdfText);
  expect(mediaBox).not.toBeNull();
  expect(Number(mediaBox![3]) - Number(mediaBox![1])).toBeCloseTo(420, 0);
  expect(Number(mediaBox![4]) - Number(mediaBox![2])).toBeCloseTo(595, 0);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(businessName);
  await expect(page.locator(".location")).toHaveText(locationName);
  await expect(page.locator(".reward")).toContainText(rewardTitle);
  await expect(page.locator(".join-url")).toHaveText(joinUrl.replace("https://", "")); // printed without the scheme (#393)
  const positions = await page.evaluate(() => {
    const sheet = document.querySelector(".sheet")!.getBoundingClientRect();
    return {
      sheet: { width: sheet.width, height: sheet.height },
      scrollWidth: document.documentElement.scrollWidth,
      content: ["h1", ".location", ".qr svg", ".instruction", ".reward", ".join-url", ".note", ".attribution"]
        .map(selector => {
          const box = document.querySelector(selector)!.getBoundingClientRect();
          return { selector, left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width };
        }),
    };
  });
  expect(positions.sheet.height).toBeLessThanOrEqual(795);
  expect(positions.scrollWidth).toBeLessThanOrEqual(560);
  for (const box of positions.content) {
    expect(box.left, box.selector).toBeGreaterThanOrEqual(0);
    expect(box.right, box.selector).toBeLessThanOrEqual(positions.sheet.width + 1);
    expect(box.top, box.selector).toBeGreaterThanOrEqual(0);
    expect(box.bottom, box.selector).toBeLessThanOrEqual(positions.sheet.height - 3);
    // The dense sheet's QR is 72 mm with its quiet zone, so the code itself is about 57 mm (215 px), as on rc: it scans at the counter.
    if (box.selector === ".qr svg") expect(box.width).toBeGreaterThanOrEqual(210);
  }

});

// Design, 3 Dec (#393): with the reward leading, ordinary signs must still print on one A5 page, in the house font.
for (const [label, businessName, locationName, rewardTitle] of [
  ["a 32-character reward", "Café Nord", "Mitte", "Ein großer Kaffee mit Kuchen dazu"],
  ["a 40-character reward and a 29-character name", "Friseursalon Schnittwerk Nord", "Innenstadt", "Haarschnitt mit Bartpflege und Augenbrauen"],
  ["a two-line shop name", "Pizzeria und Ristorante Da Michele am Bahnhof", "Mitte", "Pizza gratis"],
  ["the case just under the old dense limit", "N".repeat(54), "L".repeat(10), "R".repeat(55)],
  ["a short sign", "Café Nord", "Mitte", "Kaffee gratis"],
  // Wide letters that wrap past one page unless the 24/32 rule makes them dense (Reviewer N-2): raising the limits fails this.
  ["a wide-letter name and reward", "W".repeat(29), "Mitte", "R".repeat(40)],
  // The longest real text that stays out of the dense layout: a 24-character name, a 54-character location, a 31-character reward line.
  ["the longest sign that is not dense", "Metzgerei Wagner & Söhne", "Marktplatz 12, Eingang über den Hof neben der Apotheke", "Wurstbrot gratis"],
  ["an all-capitals name that is not dense", "BARBERSHOP KING MUSTAFA!", "Friedrich-Ebert-Straße 112, gegenüber vom Hauptbahnhof", "Bartpflege gratis"],
] as const) {
  test(`prints ${label} on one A5 page`, async ({ page }) => {
    const joinUrl = "https://app.getloynara.com/join/cafe-nord-mitte";
    const qrSvg = await QRCode.toString(joinUrl, { type: "svg", margin: 1, width: 320, errorCorrectionLevel: "M" });
    await page.setContent(counterSignHtml({ businessName, locationName, joinUrl, qrSvg, programType: "stamp", rewardTitle, rewardCost: 10, fontSrc: MANROPE }));
    await page.evaluate(() => document.fonts.ready);
    if (label.endsWith("not dense")) await expect(page.locator(".sheet--dense")).toHaveCount(0);
    const pdf = (await page.pdf({ preferCSSPageSize: true, printBackground: true })).toString("latin1");
    expect((pdf.match(/\/Type\s*\/Page\b/g) ?? []).length).toBe(1);
  });
}
