import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// OwnerDialog leaves as it came: callers unmount it at once, so it leaves an inert picture that scales and fades out.
const ui = readFileSync(join(__dirname, "owner-ui.tsx"), "utf8");
const css = readFileSync(join(__dirname, "owner.css"), "utf8");

describe("OwnerDialog's exit", () => {
  it("leaves an inert, hidden picture where it stood, and none under reduced motion or a keyboard action", () => {
    expect(ui).toContain('el.closest("[data-keys]") || matchMedia("(prefers-reduced-motion: reduce)").matches) return;');
    expect(ui).toContain('ghost.inert = true; ghost.setAttribute("aria-hidden", "true"); ghost.setAttribute("data-leaving", "");');
    expect(ui).toContain("setTimeout(done, 400);");
  });
  it("drops the picture of a dialog that was never closed, and gives the picture no ids", () => {
    expect(ui).toContain("queueMicrotask(() => { if (el.isConnected) ghost.remove(); });");
    expect(ui).toContain('ghost.querySelectorAll("[id]").forEach(node => node.removeAttribute("id"));');
    expect(ui).not.toContain('querySelectorAll<HTMLInputElement>("input, textarea, select")'); // a file input's value cannot be set
  });
  it("mirrors the entry: the scrim fades and the card scales back to .96 in 160 ms, and the picture takes no pointer", () => {
    expect(css).toContain(".ow-dialog-scrim[data-leaving] { pointer-events: none; animation: ow-leave 160ms linear forwards; }");
    expect(css).toContain(".ow-dialog-scrim[data-leaving] > .ow-dialog { animation: ow-out 160ms var(--ease-out) forwards; }");
    expect(css).toContain("@keyframes ow-out { to { opacity: 0; transform: scale(.96); } }");
  });
});
