import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { counterSignHtml, SIGN_COLOURS, SIGN_FONT } from "./counter-sign";

const sign = {
  businessName: "Café <img src=x onerror=alert(1)>",
  locationName: "Mitte & Markt",
  joinUrl: "http://localhost:3000/join/synthetic-cafe",
  qrSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 320"></svg>',
  programType: "stamp" as const,
  rewardTitle: "Kaffee <gratis>",
  rewardCost: 8,
};

describe("printable merchant sign", () => {
  it("keeps merchant text escaped while embedding its complete join QR", () => {
    const html = counterSignHtml(sign);
    expect(html).toContain("Café &lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("Mitte &amp; Markt");
    expect(html).toContain("Kaffee &lt;gratis&gt;");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain(sign.qrSvg);
    expect(html).toContain(sign.joinUrl);
  });

  it("names the reward, then its cost, in the singular for one (ENG-108, sales review 7)", () => {
    expect(counterSignHtml({ ...sign, programType: "points", rewardCost: 1 })).toContain('<p class="reward">Kaffee &lt;gratis&gt; für 1 Punkt</p>');
    expect(counterSignHtml({ ...sign, programType: "points", rewardCost: 2 })).toContain('<p class="reward">Kaffee &lt;gratis&gt; für 2 Punkte</p>');
    expect(counterSignHtml({ ...sign, rewardCost: 1 })).toContain('<p class="reward">Kaffee &lt;gratis&gt; für 1 Stempel</p>');
    expect(counterSignHtml(sign)).toContain('<p class="reward">Kaffee &lt;gratis&gt; für 8 Stempel</p>');
  });

  it("uses only the house tokens' light values, so the sign cannot drift from the app (Design, 3 Dec)", () => {
    const tokens = readFileSync("src/styles/tokens.css", "utf8");
    const light = tokens.slice(0, tokens.indexOf("}"));
    for (const [name, hex] of Object.entries(SIGN_COLOURS)) expect(light, name).toContain(`${name}: ${hex};`);
    const html = counterSignHtml(sign);
    const allowed = new Set([...Object.values(SIGN_COLOURS), "#17291F22"].map(hex => hex.toUpperCase()));
    expect([...html.matchAll(/#[0-9a-f]{3,8}\b/gi)].map(([hex]) => hex.toUpperCase()).filter(hex => !allowed.has(hex))).toEqual([]);
  });

  it("prints the join address without the scheme and drops the uppercase eyebrow", () => {
    const html = counterSignHtml({ ...sign, joinUrl: "https://getloynara.com/join/synthetic-cafe" });
    expect(html).toContain('<p class="join-url">getloynara.com/join/synthetic-cafe</p>');
    expect(html).not.toMatch(/STEMPELKARTE|PUNKTEKARTE/);
    expect(html).toContain('<p class="needs">Ohne App und ohne Konto.</p>');
  });

  it("embeds Manrope only from a woff2 data URL or the app's own file and falls back to Arial (ENG-280, ENG-343)", () => {
    const font = "data:font/woff2;base64,d09GMgABAAA=";
    expect(counterSignHtml({ ...sign, fontSrc: font })).toContain(`@font-face{font-family:Manrope;src:url(${font}) format("woff2");font-weight:200 800;font-display:block}`);
    expect(counterSignHtml({ ...sign, fontSrc: SIGN_FONT })).toContain(`src:url(/fonts/manrope-latin.woff2) format("woff2")`);
    expect(counterSignHtml({ ...sign, fontSrc: "https://fonts.example/manrope.woff2" })).not.toContain("@font-face");
    expect(counterSignHtml({ ...sign, fontSrc: "data:font/woff2;base64,x);}</style><script>" })).not.toContain("@font-face");
    expect(counterSignHtml(sign)).not.toContain("@font-face");
    expect(counterSignHtml(sign)).toContain("font-family:Manrope,Arial,Helvetica,sans-serif");
  });

  it("offers a print button that the printout leaves out (ENG-343)", () => {
    const html = counterSignHtml(sign);
    expect(html).toContain('<p class="tools"><button class="print" type="button" onclick="print()">Drucken</button></p><main class="sheet">');
    expect(html).toMatch(/@media print\{[^}]*\}\.tools\{display:none\}/);
  });

  it("leads with the reward: shop, reward, QR, then the instruction (print-kit v2, sales review 7)", () => {
    const html = counterSignHtml(sign);
    const at = (needle: string) => { const index = html.indexOf(needle); expect(index, needle).toBeGreaterThan(-1); return index; };
    const order = [at("<h1>"), at('<p class="reward">'), at('<div class="qr"'), at('<p class="instruction">')];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).not.toContain("Treuekarte im Browser");
  });

  it("rejects a non-HTTPS external join link", () => {
    expect(() => counterSignHtml({ ...sign, joinUrl: "http://example.test/join/synthetic-cafe" })).toThrow("Anmeldelink ist nicht gültig");
  });
});
