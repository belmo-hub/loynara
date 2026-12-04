import { describe, expect, it } from "vitest";
import { setupExtras, setupLocation, setupReviewValidation, shopToday } from "./program-setup-validation";
const valid = { programName: "Treuekarte", date: "2026-10-10" };
describe("merchant setup review fields", () => {
  // Audit 22 Nov, finding 5: at 00:30 in Berlin the UTC day is still yesterday.
  it("defaults the start date to the shop's day, not the UTC day", () => {
    expect(shopToday("Europe/Berlin", new Date("2026-11-22T23:30:00Z"))).toBe("2026-11-23");
    expect(shopToday("Europe/Berlin", new Date("2026-07-01T22:30:00Z"))).toBe("2026-07-02");
    expect(shopToday("Europe/Berlin", new Date("2026-11-22T12:00:00Z"))).toBe("2026-11-22");
  });
  it("accepts valid fields", () => {
    expect(setupReviewValidation(valid)).toEqual({ problems: { programName: "", date: "" } });
  });
  it.each(["", "  ", "x", "x".repeat(181)])("rejects unusable programme name %s", programName => {
    expect(setupReviewValidation({ ...valid, programName }).problems.programName).not.toBe("");
  });
  it.each(["", "2026-02-29", "2026-13-01"])("rejects invalid date %s", date => {
    expect(setupReviewValidation({ ...valid, date }).problems.date).not.toBe("");
  });
  it("keeps valid leap dates and trims names", () => {
    expect(setupReviewValidation({ ...valid, programName: "  Treuekarte  ", date: "2028-02-29" }).problems).toEqual({ programName: "", date: "" });
  });
  // ENG-323, Google's terms P-4 (review R25): a pick sends its id and point; the location's name stays the owner's own.
  it("sends a shop-search pick as id and point only, never Google's name or address", () => {
    const place = { id: "place_1", name: "Café Google-Name", address: "Königsplatz 1, Kassel", latitude: 51.3127, longitude: 9.4797 };
    const sent = setupLocation({ city: " Kassel ", locationName: "", place }, null, true);
    expect(sent).toEqual({ locationName: "Kassel", latitude: 51.3127, longitude: 9.4797, googlePlaceId: "place_1" });
    expect(setupLocation({ city: "Kassel", locationName: "Mitte", place }, { city: "Kassel" }, true).locationName).toBe("Mitte");
    expect(setupLocation({ city: "Kassel", locationName: "", place }, null, false)).toEqual({ locationName: "Kassel" });
  });
});

// CTO, 3 Dec (#406): the hidden Wallet-messages state, pinned where the save payload and the review line are made.
describe("setup's Extras step", () => {
  const proposal = { bonus: null, almost: true, winback: true };
  const extras = (over: Partial<Parameters<typeof setupExtras>[0]> = {}) => setupExtras({ type: "stamp", cost: 8, headStart: false, walletMessages: true, picks: proposal, ...over });

  it("proposes the Startbonus, the reminder and win-back where Wallet messages are shown", () => {
    expect(extras()).toMatchObject({ almostOffered: true, bonusOptions: [0, 1, 2], payload: { welcomeBonus: 1, winback: true, almost: true }, line: "Startbonus +1, Erinnerung, Willkommen zurück" });
    expect(extras().payload).not.toHaveProperty("welcomeBonusAt");
  });

  it("leaves the reminder out and off where Wallet messages are hidden, even if it was picked", () => {
    expect(extras({ walletMessages: false })).toMatchObject({ almostOffered: false, payload: { welcomeBonus: 1, winback: true, almost: false }, line: "Startbonus +1, Willkommen zurück" });
  });

  it("gives the Startbonus at sign-up only with the switch on, and offers only what a quarter of the reward allows", () => {
    expect(extras({ headStart: true }).payload).toMatchObject({ welcomeBonus: 1, welcomeBonusAt: "enrollment" });
    expect(extras({ cost: 3 })).toMatchObject({ bonusOptions: [0], payload: { welcomeBonus: 0 } });
    expect(extras({ type: "points", cost: 100 })).toMatchObject({ bonusOptions: [0, 10, 20], payload: { welcomeBonus: 10 } });
  });

  it("drops a pick the card type no longer offers for the proposal, and keeps one it does", () => {
    expect(extras({ type: "points", cost: 100, picks: { ...proposal, bonus: 2 } }).payload.welcomeBonus).toBe(10);
    expect(extras({ picks: { ...proposal, bonus: 2 } }).payload.welcomeBonus).toBe(2);
    expect(extras({ walletMessages: false, picks: { bonus: 0, almost: false, winback: false } }).line).toBe("Keine Extras eingeschaltet");
  });
});
