import { describe, expect, it } from "vitest";
import { senderChip } from "./sender-routes";

describe("Geschäft's sender chips (sales review 2)", () => {
  const here = { id: "a", name: "Mitte" }, there = { id: "b", name: "Nord" }, third = { id: "c", name: "Süd" };
  it("reads „Offen“ in the neutral tone: a missing part blocks nothing until a send", () => {
    expect(senderChip([], "a")).toBeUndefined();
    expect(senderChip([here], "a")).toEqual({ label: "Offen", tone: "neutral" });
    expect(senderChip([there], "a")).toEqual({ label: "Offen für Nord", tone: "neutral" });
    expect(senderChip([there, third], "a")).toEqual({ label: "Offen an 2 Standorten", tone: "neutral" });
  });
});
