import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ query: "", mode: "disabled", role: "owner", overrides: [] as unknown[], campaigns: [] as Record<string, unknown>[] }));
vi.mock("react", async original => {
  const react = await original<typeof import("react")>();
  return { ...react, useState: (initial: unknown) => state.overrides.length ? [state.overrides.shift(), () => {}] : react.useState(initial) };
});
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(state.query), useRouter: () => ({ push: () => {} }) }));
vi.mock("./owner-context", () => ({ useDirtyGuard: () => {}, useOwner: () => ({ me: { role: state.role, businessName: "Synthetic Café", locationName: "Berlin", programSlug: "synthetic", programType: "stamp", hiddenSurfaces: [] }, locations: [], announce: () => {} }) }));
vi.mock("./use-load", () => ({ useLoad: (url: string) => [{ state: "ok", at: 2, data: url.startsWith("/api/merchant/campaigns") ? { deliveryMode: state.mode, campaigns: state.campaigns } : { rewards: [{ id: "version", rewardId: "75e35319-6a75-4377-bb91-a6c5ce1bcd00", title: "Coffee", cost: 8 }] } }, () => {}] }));

import { CampaignsView } from "./campaigns-view";
import MerchantAudiencesPage from "@/app/merchant/audiences/page";

beforeEach(() => { state.query = ""; state.mode = "disabled"; state.role = "owner"; state.overrides = []; state.campaigns = []; });
function audience(kind: string, withinDays = "60", rewardId = "75e35319-6a75-4377-bb91-a6c5ce1bcd00") {
  state.overrides = [kind, withinDays, "60", "3", "2", rewardId, { total: 3, asOf: "2030-01-01T00:00:00Z" }, false, ""];
  return renderToStaticMarkup(createElement(MerchantAudiencesPage));
}

describe("audience to campaign preserves the previewed definition", () => {
  it("carries the recent activity threshold in the link", () => { expect(audience("recently_active")).toContain("goal=quiet&amp;withinDays=60"); });
  it("carries the selected reward in the link", () => { expect(audience("close_to_reward")).toContain("rewardId=75e35319-6a75-4377-bb91-a6c5ce1bcd00"); });
  it("does not offer managers campaign access", () => { state.role = "manager"; expect(audience("recently_active")).not.toContain("/merchant/campaigns"); });
  it("prefills the recent threshold from the URL", () => {
    state.query = "goal=quiet&withinDays=60";
    expect(renderToStaticMarkup(createElement(CampaignsView))).toMatch(/id="c-within"[^>]*value="60"/);
  });
  it("prefills the selected reward from the URL", () => {
    state.query = "goal=near-reward&maxRemaining=2&rewardId=75e35319-6a75-4377-bb91-a6c5ce1bcd00";
    expect(renderToStaticMarkup(createElement(CampaignsView))).toContain('value="75e35319-6a75-4377-bb91-a6c5ce1bcd00" selected=""');
  });
});

describe("disabled delivery has no paused campaign scheduler", () => {
  it.each(["disabled", "mailpit"])("paused campaign controls follow delivery mode %s", mode => {
    state.mode = mode;
    state.campaigns = [{ id: "campaign", title: "Synthetic", subject: "Subject", status: "paused", audienceCount: 0, queuedCount: 0, scheduledAt: null }];
    const html = renderToStaticMarkup(createElement(CampaignsView));
    expect(html.includes('type="datetime-local"')).toBe(mode !== "disabled");
    expect(html.includes("Erneut planen")).toBe(mode !== "disabled");
  });
});

function builderMarkup(patch: Record<string, unknown>, step = 0) {
  const editor = { title: "Synthetic draft", subject: "Synthetic subject", body: "Synthetic body", kind: "inactive", withinDays: 30, daysSinceLast: 30, minCheckouts: 2, maxRemaining: 2, rewardId: "", ...patch };
  state.overrides = [{ goal: null, options: {} }, { step, editor, editingId: null, savedId: null, goal: null }, true, { state: "idle" }, null, false, false, "", "", {}, null];
  return renderToStaticMarkup(createElement(CampaignsView));
}
function buttonMarkup(html: string, label: string) {
  return html.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0];
}
describe("campaign builder rejects invalid audience thresholds before API calls", () => {
  it.each([
    { kind: "inactive", daysSinceLast: 0 },
    { kind: "inactive", daysSinceLast: 3651 },
    { kind: "new", withinDays: 1.5 },
    { kind: "recently_active", withinDays: 0 },
    { kind: "frequent_visitors", minCheckouts: 10001 },
    { kind: "frequent_visitors", minCheckouts: 0 },
    { kind: "close_to_reward", maxRemaining: 100001 },
    { kind: "close_to_reward", maxRemaining: 1.5 },
  ])("blocks navigation and saving for %j", patch => {
    expect(buttonMarkup(builderMarkup(patch), "Weiter")).toContain('disabled=""');
    expect(buttonMarkup(builderMarkup(patch, 2), "Entwurf speichern")).toContain('disabled=""');
    expect(builderMarkup(patch)).toContain('role="alert"');
  });
  it.each([
    { kind: "all", withinDays: 0, daysSinceLast: 0, maxRemaining: 0 },
    { kind: "inactive", daysSinceLast: 3650 },
    { kind: "new", withinDays: 1 },
    { kind: "recently_active", withinDays: 3650 },
    { kind: "frequent_visitors", minCheckouts: 10000 },
    { kind: "close_to_reward", maxRemaining: 100000 },
  ])("allows valid selected audiences and ignores inactive fields: %j", patch => {
    expect(buttonMarkup(builderMarkup(patch), "Weiter")).not.toContain('disabled=""');
    expect(buttonMarkup(builderMarkup(patch, 2), "Entwurf speichern")).not.toContain('disabled=""');
  });
});

describe("the row an action just changed (O3)", () => {
  it("marks only that row, and the mark fades once over 1.2 s", () => {
    const row = (id: string) => ({ id, title: `Synthetic ${id}`, subject: "Subject", status: "scheduled", audienceCount: 0, queuedCount: 0, scheduledAt: null });
    state.campaigns = [row("a"), row("b")];
    state.overrides = [{ goal: null, options: {} }, null, false, { state: "idle" }, null, false, false, "", "", {}, null, { id: "b", at: 1 }];
    const html = renderToStaticMarkup(createElement(CampaignsView));
    expect(html.match(/data-changed="true"/g)).toHaveLength(1);
    expect(html.indexOf('data-changed="true"')).toBeGreaterThan(html.indexOf("Synthetic a"));
    // The mark waits for the list read after the action: on the old list (read before the action) it never shows.
    state.overrides = [{ goal: null, options: {} }, null, false, { state: "idle" }, null, false, false, "", "", {}, null, { id: "b", at: 3 }];
    expect(renderToStaticMarkup(createElement(CampaignsView))).not.toContain("data-changed");
    const css = readFileSync(join(__dirname, "owner.css"), "utf8");
    expect(css).toMatch(/\.ow-reward\[data-changed\]::before \{[^}]*animation: ow-changed 1200ms var\(--ease-in-out\);[^}]*\}/);
    expect(css).toMatch(/@keyframes ow-changed \{ 0%, 35% \{ opacity: 1; \} \}/);
  });
});

describe("focus after a row action", () => {
  it("can land on the changed row once the fresh list is in, without taking it from where the owner went", () => {
    state.campaigns = [{ id: "a", title: "Synthetic", subject: "Subject", status: "cancelled", audienceCount: 0, queuedCount: 0, scheduledAt: null }];
    state.overrides = [{ goal: null, options: {} }, null, false, { state: "idle" }, null, false, false, "", "", {}, null, { id: "a", at: 1 }, ""];
    expect(renderToStaticMarkup(createElement(CampaignsView))).toMatch(/<li class="ow-reward"[^>]*data-campaign="a" tabindex="-1" data-changed="true"/);
    const src = readFileSync(join(__dirname, "campaigns-view.tsx"), "utf8");
    expect(src).toContain("if (!freshRow || (document.activeElement && document.activeElement !== document.body)) return;");
    expect(readFileSync(join(__dirname, "owner.css"), "utf8")).toContain(".ow-reward[data-campaign]:focus-visible::after { content: \"\"; position: absolute; inset: var(--space-1) calc(var(--space-2) * -1); border-radius: var(--radius-sm);");
  });
});

describe("a row action's outcome (toast)", () => {
  it("shows in the toast region, where the owner is, not in the notice at the page's top", () => {
    state.campaigns = [{ id: "a", title: "Synthetic", subject: "Subject", status: "paused", audienceCount: 0, queuedCount: 0, scheduledAt: null }];
    state.overrides = [{ goal: null, options: {} }, null, false, { state: "idle" }, null, false, false, "", "", {}, null, { id: "a", at: 1 }, "Kampagne pausiert"];
    const html = renderToStaticMarkup(createElement(CampaignsView));
    expect(html).toMatch(/<div class="ow-toast-region" role="status"><span class="ow-toast"><svg[^>]*>.*?<\/svg>Kampagne pausiert<\/span><\/div>/);
    expect(html).not.toContain("ow-notice--ok");
    // Cleared as each action starts: a second „Kampagne pausiert“ is a new status, announced and timed again.
    expect(readFileSync(join(__dirname, "campaigns-view.tsx"), "utf8")).toContain('setBusy(true); setError(""); setMessage(""); setToast("");');
  });
});
