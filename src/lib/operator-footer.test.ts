import { afterEach, expect, it, vi } from "vitest";
import { operatorLines } from "./operator-footer";
import { weeklyReportText } from "./weekly-owner-report";

afterEach(() => { vi.unstubAllEnvs(); });
const figures = { visits: 3, newCards: 1, repeatCards: 2, wonBack: 0, redemptions: 1 };

// C-M6 (Legal Q-93): every owner mail ends with the operator as the Impressum names it.
it("ends the weekly report with the operator line", () => {
  vi.stubEnv("OPERATOR_NAME", "Synthetic Betreiber"); vi.stubEnv("OPERATOR_ADDRESS", "Teststraße 1\n34117 Kassel"); vi.stubEnv("PUBLIC_BASE_URL", "http://localhost:3000");
  expect(weeklyReportText("Synthetic Shop", new Date("2026-11-30T00:00:00Z"), new Date("2026-12-07T00:00:00Z"), figures).body)
    .toMatch(/in den Einstellungen: http:\/\/localhost:3000\/merchant\/settings\n\nViele Grüße\nLoynara\n\nSynthetic Betreiber · Teststraße 1, 34117 Kassel$/);
});

it("leaves the line out, and sends the mail anyway, while the operator settings are missing", () => {
  vi.stubEnv("OPERATOR_NAME", ""); vi.stubEnv("PUBLIC_BASE_URL", "http://localhost:3000");
  expect(operatorLines()).toEqual([]);
  expect(weeklyReportText("Synthetic Shop", new Date("2026-11-30T00:00:00Z"), new Date("2026-12-07T00:00:00Z"), figures).body).toMatch(/merchant\/settings\n\nViele Grüße\nLoynara$/);
});
