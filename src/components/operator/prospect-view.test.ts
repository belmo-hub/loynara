import { describe, expect, it } from "vitest";
import { findProspects } from "@/lib/demo-prospect-search";
import { changedFields, draftOf, noHitName, refetched, rowDetail } from "./prospect-view";

const saved = { name: "Pizzeria Roma", templateId: "pizzeria", brandColor: null as string | null, rewardTitle: null, rewardCost: null, visitOn: null, website: "https://roma.example/" };

describe("Interessenten (Design FIX 1 Dec)", () => {
  it("offers „„<Suche>“ hinzufügen“ only when the search finds nothing", () => {
    const rows = [{ name: "Café Müller", address: "Königsstraße 3", visitOn: null }];
    expect(noHitName("  Salon Aziz ", findProspects(rows, "Salon Aziz", "2026-12-01").length)).toBe("Salon Aziz");
    expect(noHitName("café", findProspects(rows, "café", "2026-12-01").length)).toBeNull();
    expect(noHitName("", 0)).toBeNull();
    expect(noHitName("a", 0)).toBeNull();
    expect(noHitName("x".repeat(300), 0)).toHaveLength(180);
  });

  it("sends only the fields the operator changed", () => {
    expect(changedFields(saved, draftOf(saved))).toEqual({});
    expect(changedFields(saved, { ...draftOf(saved), name: " Roma am Markt ", rewardCost: "8" })).toEqual({ name: "Roma am Markt", rewardCost: 8 });
    expect(changedFields(saved, { ...draftOf(saved), rewardCost: "acht", website: "" })).toEqual({ rewardCost: "acht", website: "" });
  });

  it("„Logo erneut abrufen“ takes only the logo, so the unsaved form stays", () => {
    const record = { ...saved, logoSource: "manual", fetchStatus: "done" };
    const answer = { ...record, name: "Pizzeria Roma (Server)", brandColor: "#123456", logoSource: "website", fetchStatus: "done" };
    const after = refetched(record, answer);
    expect(after).toEqual({ ...record, logoSource: "website" });
    // The draft is computed against the record, so an unsaved name still counts as changed after the fetch.
    expect(changedFields(after, { ...draftOf(record), name: "Neuer Name" })).toEqual({ name: "Neuer Name" });
  });

  it("a row's second line names the type as a short word first, then the street", () => {
    expect(rowDetail({ templateId: "pizzeria", address: "Königsstraße 17" })).toBe("Pizzeria · Königsstraße 17");
    expect(rowDetail({ templateId: "barber", address: null })).toBe("Friseur");
    expect(["nails", "cafe", "other", "zoo"].map(templateId => rowDetail({ templateId, address: "X 1" }))).toEqual(["Nagelstudio · X 1", "Café · X 1", "Laden · X 1", "Laden · X 1"]);
  });
});
