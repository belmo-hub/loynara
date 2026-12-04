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
});
