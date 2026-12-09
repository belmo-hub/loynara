import { expect, it } from "vitest";
import { BOOKING_PRICE_LINE } from "./booking-avv";

// Legal § 5 and § 7: the price line before the button is the same for every shop (founder, 24 Nov: no founding price any more).
it("names the Termin + Treue price, monthly and yearly", () => {
  expect(BOOKING_PRICE_LINE).toBe("59\u00a0€ je Standort und Monat, im Jahrestarif 449\u00a0€ im Jahr, nur für Standorte mit Termin\u00a0+\u00a0Treue.");
});
