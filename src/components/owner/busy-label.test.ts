import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BusyLabel } from "./owner-ui";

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
});
