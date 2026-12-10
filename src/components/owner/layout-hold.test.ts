import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Measured layout shifts on load (owner survey, 9 Dec): each rule keeps a block still while what is above it loads.
const read = (file: string) => readFileSync(join(__dirname, file), "utf8");

describe("owner pages hold still while they load", () => {
  it("keeps the header's shop line two lines tall before the account is read", () => {
    expect(read("owner.css")).toMatch(/\.ow-topbar-loc \{[^}]*min-height: calc\(1\.25 \* \(var\(--text-16\) \+ var\(--text-14\)\)\);/);
  });
  it("keeps the sidebar's account block two lines tall before the account is read", () => {
    expect(read("owner-shell.tsx")).toContain('<p className="ow-who" aria-hidden="true">{"\\u00a0"}<br />{"\\u00a0"}</p>');
  });
  it("shows Kundenkarten' invite only once groups and cards are in", () => {
    // The cards' own section read, not any busy element: „Weitere Karten laden“ (aria-busy) must not blink the invite.
    expect(read("customers-view.module.css")).toMatch(/\n\.split:has\(\.cards\[aria-busy="true"\], :global\(\.ow-loading\)\) \.invite \{ visibility: hidden; opacity: 0; \}/);
  });
  it("folds the Ergebnisse period switch in instead of dropping the board", () => {
    expect(readFileSync(join(process.cwd(), "src/app/merchant/analytics/page.tsx"), "utf8")).toContain('<div className="ow-rowfold ow-segfold" data-added=""><div className="ow-seg" role="group" aria-label="Zeitraum">');
  });
  it("lets the folding period switch fill a phone's line like any switch", () => {
    expect(read("owner.css")).toContain(".ow-field:has(> .ow-seg), .ow-row:has(> .ow-seg), .ow-segfold { width: 100%; }");
  });
  it("brings the team page's Rollen with the team's rows", () => {
    expect(readFileSync(join(process.cwd(), "src/app/merchant/staff/page.tsx"), "utf8")).toContain('{staff.state !== "loading" && <Rows title="Rollen">');
  });
});
