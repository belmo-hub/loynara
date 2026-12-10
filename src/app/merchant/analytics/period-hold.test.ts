import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// After a period pick, Ergebnisse keeps the last period's figures, dimmed and named by their own period, until the new
// ones come (owner survey, 9 Dec: the page collapsed from 1710 to 1054 px for the read's time and came back).
const page = readFileSync(join(__dirname, "page.tsx"), "utf8");

describe("Ergebnisse period pick", () => {
  it("keeps the last read while the new period loads, and names the figures by the period they are", () => {
    expect(page).toContain("`/api/merchant/analytics?window=${windowDays}` : null, true);");
    expect(page).toContain("const shownDays = r?.windowDays ?? windowDays, stale = Boolean(r) && shownDays !== windowDays;");
    expect(page).toContain('<Board label={`Bestätigte Buchungen, letzte ${shownDays} Tage`} busy={!r || stale}>');
    expect(page).not.toMatch(/letzte \{windowDays\}|letzte \$\{windowDays\}/);
  });
  it("dims the kept figures", () => {
    const css = readFileSync(join(process.cwd(), "src/components/owner/owner.css"), "utf8");
    expect(css).toContain(".ow-results[data-stale] :is(.ow-board, .ow-rows-section):not([data-now]) { opacity: .6; transition-delay: 300ms; }");
    // Kundenbindung heute reads today, whatever the period: it is marked as such and never dims.
    // On the section itself, not a wrapper: a wrapper takes it out of the page's rhythm and arrival (owner-rhythm spec).
    expect(page).toContain('<RowSection now title="Kundenbindung heute"');
    expect(page).not.toContain('display: "contents"');
  });
  it("lets useLoad keep a value across addresses only when asked", () => {
    const load = readFileSync(join(process.cwd(), "src/components/owner/use-load.ts"), "utf8");
    expect(load).toContain("export function useLoad<T>(url: string | null, keep = false)");
    expect(load).toContain('else if (keep && store?.value.state === "ok") result = store.value;');
  });
});
