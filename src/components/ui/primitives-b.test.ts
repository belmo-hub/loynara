import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Dialog } from "./dialog";
import { Segmented, TabNav } from "./tabs";
import { Sheet, rubberBand } from "./sheet";
import { Table, TableScroll } from "./table";
import { ToastProvider } from "./toast";

const html = renderToStaticMarkup;

describe("Segmented", () => {
  it("is a labelled group of pressed-state buttons", () => {
    const out = html(h(Segmented, { label: "Zeitraum", value: "30", onChange: () => {}, options: [{ value: "30", label: "30 Tage" }, { value: "90", label: "90 Tage" }] }));
    expect(out).toMatch(/role="group"[^>]*aria-label="Zeitraum"|aria-label="Zeitraum"[^>]*role="group"/);
    expect(out.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(out.match(/type="button"/g)).toHaveLength(2);
  });
});

describe("TabNav", () => {
  it("marks the current page link", () => {
    const out = html(h(TabNav, { label: "Kunden", items: [{ href: "/merchant/customers", label: "Kundenkarten", current: true }, { href: "/merchant/audiences", label: "Zielgruppen" }] }));
    expect(out).toContain('<nav aria-label="Kunden"');
    expect(out.match(/aria-current="page"/g)).toHaveLength(1);
  });
});

describe("Table", () => {
  it("wraps a semantic table in a container that is only a tab stop once it overflows", () => {
    const out = html(h(TableScroll, { label: "Letzte Vorgänge" }, h(Table, { caption: "Letzte Vorgänge" }, h("tbody", null))));
    expect(out).toMatch(/<div class="[^"]*"><table/);
    expect(out).not.toContain("tabindex");
    expect(out).toContain("<caption");
  });
  it("can stack rows into cards on phones", () => {
    expect(html(h(Table, { caption: "x", stack: true }, h("tbody", null)))).toContain('data-stack="true"');
  });
});

describe("Dialog and Sheet", () => {
  it("renders a closed native dialog wired to its title and description", () => {
    const out = html(h(Dialog, { open: false, onClose: () => {}, title: "Prämie einlösen?", description: "Gratiskaffee für K-H3G3E2." }));
    expect(out).toMatch(/^<dialog/);
    expect(out).not.toMatch(/<dialog[^>]* open/);
    expect(out).toMatch(/aria-labelledby="([^"]+)"[\s\S]*<h2 id="\1"/);
    expect(out).toContain("aria-describedby");
  });
  it("renders a sheet with its side", () => {
    const out = html(h(Sheet, { open: false, onClose: () => {}, title: "Plus", side: "bottom", closeLabel: "Fermer" }));
    expect(out).toContain('data-side="bottom"');
    expect(out).toContain('aria-label="Fermer"');
  });
});

describe("ToastProvider", () => {
  it("renders a polite live region that does not claim the page's status role", () => {
    const out = html(h(ToastProvider, { closeLabel: "Fermer" }, h("main", null)));
    expect(out).toContain('aria-live="polite"');
    expect(out).not.toContain('role="status"');
  });
});

describe("Sheet rubber band", () => {
  it("follows a drag down as it is and resists a drag up, never past 24 px", () => {
    expect(rubberBand(80)).toBe(80);
    expect(rubberBand(0)).toBe(0);
    expect(rubberBand(-4)).toBeCloseTo(-1.85, 2);
    expect(rubberBand(-48)).toBe(-12);
    expect(rubberBand(-10_000)).toBeGreaterThan(-24);
    expect(rubberBand(-10_000)).toBeLessThan(-23.8);
  });
  it("paints 24 px of its own colour below its edge, so a drag up never shows the page under it", () => {
    expect(readFileSync(join(__dirname, "sheet.module.css"), "utf8")).toContain("box-shadow: 0 24px 0 var(--color-raised), var(--shadow-overlay);");
  });
});
