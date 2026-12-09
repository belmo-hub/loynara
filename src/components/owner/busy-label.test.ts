import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { BusyLabel, SaveBar } from "./owner-ui";

describe("BusyLabel", () => {
  it("lays out both labels so the button keeps its width, and hides the inactive one from screen readers", () => {
    const idle = renderToStaticMarkup(createElement(BusyLabel, { busy: false, label: "Vorschau prüfen", busyLabel: "Wird geprüft …" }));
    expect(idle).toBe('<span class="ow-busy"><span>Vorschau prüfen</span><span aria-hidden="true"><span class="ow-spinner" aria-hidden="true"></span>Wird geprüft …</span></span>');
    const busy = renderToStaticMarkup(createElement(BusyLabel, { busy: true, label: "Vorschau prüfen", busyLabel: "Wird geprüft …" }));
    expect(busy).toBe('<span class="ow-busy" data-busy="true"><span aria-hidden="true">Vorschau prüfen</span><span><span class="ow-spinner" aria-hidden="true"></span>Wird geprüft …</span></span>');
  });

  it("stacks the two labels in one grid cell", () => {
    const css = readFileSync(join(__dirname, "owner.css"), "utf8");
    expect(css).toMatch(/\.ow-busy \{ display: inline-grid;/);
    expect(css).toMatch(/\.ow-busy > span \{ grid-area: 1 \/ 1;/);
  });

  it("shows the busy label only after 300 ms, so a quick answer is never seen", () => {
    expect(readFileSync(join(__dirname, "owner.css"), "utf8")).toContain(".ow-busy[data-busy] > span { transition-delay: 300ms; }");
  });

  it("holds the save bar's button too, and no owner button swaps its words for a busy label inline", () => {
    expect(renderToStaticMarkup(createElement(SaveBar, { state: "saving", onSave: () => {} }))).toContain('<span class="ow-busy" data-busy="true"><span aria-hidden="true">Speichern</span>');
    const swaps = readdirSync(__dirname).filter(file => file.endsWith(".tsx"))
      .filter(file => /\? "(Speichern|Wird berechnet|Wird geladen) …"/.test(readFileSync(join(__dirname, file), "utf8")));
    expect(swaps).toEqual([]);
  });
});
