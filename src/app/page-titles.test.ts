import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// B-M4 / C-M8 (audit 5 Dec): every page names itself in the tab, history and screen reader (WCAG 2.4.2), through its own
// metadata or its nearest layout's, never only the app's fallback title.
const APP = join(process.cwd(), "src/app");
const pages = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? (name === "dev" || name === "api" ? [] : pages(path)) : name === "page.tsx" ? [path] : [];
});
const titled = (file: string) => { try { return /export const metadata[^;]*title:|generateMetadata[\s\S]*title:/.test(readFileSync(file, "utf8")); } catch { return false; } };

describe("page titles", () => {
  it("every app page has a title of its own: from its own metadata or a layout no other page takes its title from", () => {
    const source = new Map<string, string>();
    for (const page of pages(APP)) {
      // The root page only redirects to /login.
      if (dirname(page) === APP) continue;
      let found = "none";
      for (let dir = dirname(page); dir !== APP && found === "none"; dir = dirname(dir)) found = titled(join(dir, "page.tsx")) ? join(dir, "page.tsx") : titled(join(dir, "layout.tsx")) ? join(dir, "layout.tsx") : "none";
      source.set(relative(APP, page), found === "none" ? "none" : relative(APP, found));
    }
    const shared = [...source].filter(([, from]) => from === "none" || [...source.values()].filter(other => other === from).length > 1);
    expect(shared).toEqual([]);
  });

  it("the fallback is no longer the owner slogan", () => {
    expect(readFileSync(join(APP, "layout.tsx"), "utf8")).not.toContain("für deinen Tresen");
    expect(readFileSync(join(APP, "not-found.tsx"), "utf8")).toContain('title: "Seite nicht gefunden – Loynara"');
  });
});
