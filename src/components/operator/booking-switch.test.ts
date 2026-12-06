import { describe, expect, it } from "vitest";
import { bookingSwitch } from "./booking-switch";

const shop = { tenant: "Nagelstudio Lumi", location: "Kassel Vorderer Westen" };

describe("bookingSwitch (A-H1: the operator confirms before a shop's booking and price change)", () => {
  it("names the shop, the location and the price change when switching on", () => {
    const ask = bookingSwitch(shop, true);
    expect(ask.title).toBe("Termin + Treue für Kassel Vorderer Westen einschalten?");
    expect(ask.lines).toEqual(["Nagelstudio Lumi · Kassel Vorderer Westen", "Der Standort zahlt dann 69\u00a0€ statt 49\u00a0€ im Monat.", "Die Kundschaft kann dort sofort online buchen."]);
    expect(ask.confirm).toBe("Einschalten");
  });
  it("adds the end-of-month rule when switching off", () => {
    const ask = bookingSwitch(shop, false);
    expect(ask.title).toBe("Termin + Treue für Kassel Vorderer Westen ausschalten?");
    expect(ask.lines).toEqual(["Nagelstudio Lumi · Kassel Vorderer Westen", "Der Standort zahlt dann 49\u00a0€ statt 69\u00a0€ im Monat.", "Die Kundschaft kann dort nicht mehr online buchen.", "Erst am letzten Tag des Abrechnungsmonats ausschalten (Vertragsbedingungen § 3 Abs. 5)."]);
    expect(ask.confirm).toBe("Ausschalten");
  });
});
