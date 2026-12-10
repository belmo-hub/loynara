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

  it("carries the check in the status, and plays no leaving buttons when „Gespeichert“ comes without a save (O1)", () => {
    // A reverted edit brings a bar from „Ungespeichert“ straight back to „Gespeichert“: nothing was saved, so nothing leaves.
    const saved = renderToStaticMarkup(createElement(SaveBar, { state: "saved", onSave: () => {}, onDiscard: () => {} }));
    expect(saved).toContain('class="ow-savebar" data-state="saved">');
    expect(saved).not.toContain("ow-savebar-leaving");
    expect(saved).not.toContain("<button");
    const src = readFileSync(join(__dirname, "owner-ui.tsx"), "utf8");
    expect(src).toContain('const afterSave = state === "saved" && last.from === "saving";');
    expect(src).toContain('{afterSave && <span className="ow-row ow-savebar-leaving" aria-hidden="true" inert>');
    expect(saved).toMatch(/role="status"[^>]*><span class="ow-savecheck"><svg/);
    const dirty = renderToStaticMarkup(createElement(SaveBar, { state: "dirty", onSave: () => {}, onDiscard: () => {} }));
    expect(dirty).not.toContain("ow-savebar-leaving");
  });

  it("shows the leaving buttons only with motion on, and the ring runs once (O1)", () => {
    const css = readFileSync(join(__dirname, "owner.css"), "utf8").replace(/\/\*[^]*?\*\//g, "");
    expect(css).toMatch(/\n\.ow-savebar-leaving \{ display: none;/);
    const motion = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference) {\n  .ow-skel"));
    expect(motion).toMatch(/\.ow-savebar-leaving \{ display: flex; pointer-events: none; animation: ow-blur-out var\(--dur-press\) [^;]* forwards; \}/);
    expect(motion).toMatch(/\.ow-savebar\[data-from-save\] \.ow-savecheck::after \{ animation: ow-ring var\(--dur-reward\) [^;]*; \}/);
    expect(css).toContain("to { opacity: 0; transform: scale(1.25); }");
    // Phones: after the ring the pinned bar settles to the status's line, its foot fixed; desktop keeps the held height.
    expect(css).toMatch(/@media \(max-width: 1023px\) \{\n  \.ow-savebar\[data-state="saved"\] \{ transition: min-height var\(--dur-ui\) var\(--ease-out\); \}\n  \.ow-savebar\[data-settled\] \{ min-height: calc\(var\(--ow-save-h\) \+ 2 \* var\(--ow-save-b\)\) !important; \}/);
    expect(readFileSync(join(__dirname, "owner-ui.tsx"), "utf8")).toContain('const settle = window.setTimeout(() => { el.dataset.settled = ""; }, 900);');
    expect(css).not.toMatch(/ow-ring[^;]*infinite/);
    expect(css).toMatch(/\[data-keys\] \.ow-savebar-leaving \{ display: none; \}/);
  });
});
