import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SaveBar } from "./owner-ui";

describe("SaveBar", () => {
  it("names its card while unsaved, so pinned bars from different cards can be told apart", () => {
    expect(renderToStaticMarkup(createElement(SaveBar, { state: "dirty", section: "Happy Hour", onSave: () => {} }))).toContain("Ungespeicherte Änderungen: Happy Hour");
    expect(renderToStaticMarkup(createElement(SaveBar, { state: "dirty", onSave: () => {} }))).toContain("Ungespeicherte Änderungen<");
    // H0 P5: at rest there is nothing to say, so nothing renders: no „Keine Änderungen“, no greyed „Speichern“.
    expect(renderToStaticMarkup(createElement(SaveBar, { state: "clean", section: "Happy Hour", onSave: () => {} }))).toBe("");
    expect(renderToStaticMarkup(createElement(SaveBar, { state: "saved", section: "Happy Hour", onSave: () => {} }))).not.toContain("Happy Hour");
    // Saved (Design, #426): „Gespeichert“ alone, no greyed „Speichern“ or „Verwerfen“ beside it.
    const saved = renderToStaticMarkup(createElement(SaveBar, { state: "saved", onSave: () => {}, onDiscard: () => {} }));
    expect(saved).toContain("Gespeichert");
    expect(saved).not.toContain("<button");
  });

  it("on save the buttons leave as a picture only and the status carries the check that rings (O1)", () => {
    const saved = renderToStaticMarkup(createElement(SaveBar, { state: "saved", onSave: () => {}, onDiscard: () => {} }));
    expect(saved).toContain('class="ow-savebar" data-state="saved"');
    expect(saved).toMatch(/<span class="ow-row ow-savebar-leaving" aria-hidden="true" inert="">/);
    expect(saved).not.toContain("<button");
    expect(saved).toMatch(/role="status"[^>]*><span class="ow-savecheck"><svg/);
    const dirty = renderToStaticMarkup(createElement(SaveBar, { state: "dirty", onSave: () => {}, onDiscard: () => {} }));
    expect(dirty).not.toContain("ow-savebar-leaving");
  });

  it("shows the leaving buttons only with motion on, and the ring runs once (O1)", () => {
    const css = readFileSync(join(__dirname, "owner.css"), "utf8").replace(/\/\*[^]*?\*\//g, "");
    expect(css).toMatch(/\n\.ow-savebar-leaving \{ display: none;/);
    const motion = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference) {\n  .ow-skel"));
    expect(motion).toMatch(/\.ow-savebar-leaving \{ display: flex; pointer-events: none; animation: ow-blur-out 200ms [^;]* forwards; \}/);
    expect(motion).toMatch(/\.ow-savecheck::after \{ animation: ow-ring 640ms [^;]*; \}/);
    expect(css).not.toMatch(/ow-ring[^;]*infinite/);
    expect(css).toMatch(/\[data-keys\] \.ow-savebar-leaving \{ display: none; \}/);
  });
});
