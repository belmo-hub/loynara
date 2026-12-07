import { describe, expect, it } from "vitest";
import { bookingSwitch } from "./booking-switch";

const shop = { tenant: "Nagelstudio Lumi", location: "Kassel Vorderer Westen" };

describe("bookingSwitch (A-H1: the operator confirms before a shop's booking and price change)", () => {
  it("names the shop, the location once and the price change when switching on", () => {
    const ask = bookingSwitch(shop, true);
    expect(ask.title).toBe("Termin + Treue für Kassel Vorderer Westen einschalten?");
    expect(ask.lead).toBeNull();
    expect(ask.lines).toEqual(["Nagelstudio Lumi zahlt für diesen Standort dann 69 € statt 49 € im Monat.", "Die Kundschaft kann dort dann online buchen."]);
    expect(ask.confirm).toBe("Einschalten");
  });
  it("leads with the end-of-month rule when switching off", () => {
    const ask = bookingSwitch(shop, false);
    expect(ask.title).toBe("Termin + Treue für Kassel Vorderer Westen ausschalten?");
    expect(ask.lead).toBe("Nur am letzten Tag des Abrechnungsmonats ausschalten. Bis dahin hat das Geschäft Termin + Treue bezahlt (Vertragsbedingungen § 3 Abs. 5).");
    expect(ask.lines).toEqual(["Nagelstudio Lumi zahlt für diesen Standort dann 49 € statt 69 € im Monat.", "Die Kundschaft kann dort nicht mehr online buchen."]);
    expect(ask.confirm).toBe("Ausschalten");
  });
});
