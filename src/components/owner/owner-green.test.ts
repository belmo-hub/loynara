import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// D-020: green marks the one next step per screen (Design, 30 Oct; audit SF-3). Every owner.css rule that paints with the
// action green or its soft tint is listed here with why; nav state, notices, selected rows and charts use the neutral fill
// and ink, so a new green use fails until Design agrees to it.
const ALLOWED: Record<string, string> = {
  ".ow-btn--primary": "the primary button, the one next step",
  ".ow-qsave .ow-btn--primary:hover": "the primary button keeps its colour on touch",
  ".ow-band": "the band, the one next step",
  ".ow-band small": "the band's sub-line, mixed from the band green",
  ".ow-check input[role=\"switch\"]:checked": "switch on-track: a state, not a next step (Head of Design ruling, 30 Oct)",
  ".ow-check input[type=\"checkbox\"]:not([role=\"switch\"]):checked": "checkbox on: the green the native tick had, on the house box whose check draws (Toggle)",
  ".ow-radio-card input::before": "radio dot: the green the native dot had, on the house dot that grows (Toggle)",
  ".ow-radio-card input:checked": "radio ring while picked, as the native one",
  ".ow-prog-icon": "icon tiles, the approved Übersicht grammar (Head of Design ruling, 30 Oct)",
  ".ow-cardline-shop i": "fallback swatch for the shop's own colour in the card preview (exempt by ruling)",
  ":is(.ow-btn--ghost:not(.ow-btn--icon, .ow-stepper *), .ow-qlink:not([data-danger]), .ow-link--block, .ow-board-textbtn, .ow-add, .ow-more > summary):hover:not(:disabled)": "the text action's hover with a fine pointer (DESIGN.md › Actions, H0, 4 Dec)",
  ".ow-strip-bar[data-today]": "today's bar and the week still running: an outline for a count that is not final (Head of Design ruling, 10 Nov, ENG-203)",
};

const css = readFileSync(join(process.cwd(), "src/components/owner/owner.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const green = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, , body]) => /var\(--color-action(-soft)?\)/.test(body))
  .map(([, selector]) => selector.trim().replace(/\s+/g, " "));

describe("green in the owner app", () => {
  it("is used only by the listed rules", () => {
    expect(green.filter((selector) => !(selector in ALLOWED))).toEqual([]);
  });
  it("puts the alert icon on every danger button and danger link", () => {
    expect(css).toMatch(/\.ow-btn--danger::before, \.ow-qlink\[data-danger\]::before \{[^}]*mask:/);
  });
  it("lists no rule that no longer uses it", () => {
    expect(Object.keys(ALLOWED).filter((selector) => !green.includes(selector))).toEqual([]);
  });
});
