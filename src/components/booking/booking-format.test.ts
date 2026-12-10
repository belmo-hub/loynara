import { describe, expect, it } from "vitest";
import { TOO_MANY_BOOKINGS, attemptKey, callParts, telHref, daysWithSlots, formatDay, formatPrice, formatTime, formatWhen, lateBooking, wallDate } from "./booking-format";

describe("booking display helpers", () => {
  it("formats in the shop's zone, across the DST change", () => {
    expect(formatWhen("2026-10-28T09:00:00.000Z", "Europe/Berlin")).toBe("Mi 28.10., 10:00");
    expect(formatWhen("2026-10-24T22:30:00.000Z", "Europe/Berlin")).toBe("So 25.10., 00:30");
    expect(formatTime("2026-10-26T09:45:00.000Z", "Europe/Berlin")).toBe("10:45");
    expect(formatDay("2026-10-27")).toBe("Di 27.10.");
    expect(wallDate(new Date("2026-10-27T23:30:00Z"), "Europe/Berlin")).toBe("2026-10-28");
  });

  it("keeps only days with a free slot", () => {
    const slot = { start: "2026-10-28T09:00:00.000Z", staffId: "a" };
    expect(daysWithSlots([{ date: "2026-10-27", slots: [] }, { date: "2026-10-28", slots: [slot] }])).toEqual([{ date: "2026-10-28", slots: [slot] }]);
  });

  it("shows prices without needless cents and marks variable ones", () => {
    expect(formatPrice(2500, false)).toBe("25\u00a0€");
    expect(formatPrice(1250, true)).toBe("ab 12,50\u00a0€");
  });

  it("makes a key the booking route accepts", () => {
    expect(attemptKey()).toMatch(/^[0-9a-f-]{32,36}$/);
  });

  it("states the late-booking rule forward, with no date", () => {
    expect(lateBooking(2)).toBe("Absagen geht bis zum Termin, zählt so kurz vorher aber als kurzfristige Absage. Zum Verschieben ruf kurz im Geschäft an.");
    expect(lateBooking(0)).toBe("Absagen geht bis zum Termin, zählt so kurz vorher aber als kurzfristige Absage.");
    for (const line of [lateBooking(2), lateBooking(0)]) expect(line).not.toMatch(/\d/);
  });

  it("puts the shop's number where a line says to call, and sends the guest to ask without one (B-H1)", () => {
    expect(callParts("Dafür ist es jetzt zu spät. Ruf kurz im Geschäft an.", "0221 123456")).toEqual(["Dafür ist es jetzt zu spät. Ruf kurz an: ", "0221 123456", "."]);
    expect(callParts("Dafür ist es jetzt zu spät. Ruf kurz im Geschäft an.", null)).toEqual(["Dafür ist es jetzt zu spät. Frag im Geschäft nach.", null, ""]);
    expect(callParts(TOO_MANY_BOOKINGS, null)[0]).toBe("Von hier kamen gerade sehr viele Terminanfragen. Versuch es in einer Stunde noch mal oder frag im Geschäft nach.");
    expect(callParts(lateBooking(2), "+49 30 1234567")).toEqual(["Absagen geht bis zum Termin, zählt so kurz vorher aber als kurzfristige Absage. Zum Verschieben ruf kurz an: ", "+49 30 1234567", "."]);
    expect(callParts("Das Geschäft hat noch keine Leistungen online. Ruf kurz an.", "030 1234")[1]).toBe("030 1234");
    expect(callParts("Das Geschäft hat noch keine Leistungen online. Ruf kurz an.", null)[0]).toBe("Das Geschäft hat noch keine Leistungen online. Frag dort nach.");
    expect(callParts("Kostenlos absagen bis morgen.", "030 1234")).toEqual(["Kostenlos absagen bis morgen.", null, ""]);
    // An owner's own number after the phrase stays as written, with or without a Kontakt number.
    expect(callParts("Bei Verspätung ruf kurz an: 0171 1234567.", "0561 739 2214")).toEqual(["Bei Verspätung ruf kurz an: 0171 1234567.", null, ""]);
    expect(callParts("Bei Verspätung ruf kurz an unter +49 171 1234567.", null)).toEqual(["Bei Verspätung ruf kurz an unter +49 171 1234567.", null, ""]);
    expect(callParts("Ruf kurz an (0561) 739 2214.", null)).toEqual(["Ruf kurz an (0561) 739 2214.", null, ""]);
    // Whole words only: „Anruf“ and „anmelden“ are not the phrase.
    expect(callParts("Bitte per Anruf kurz anmelden.", "0561 739 2214")).toEqual(["Bitte per Anruf kurz anmelden.", null, ""]);
    // Each guard on its own: a letter before „ruf“, a letter after „an“.
    expect(callParts("Kein Anruf kurz an.", "0561 739 2214")).toEqual(["Kein Anruf kurz an.", null, ""]);
    expect(callParts("Ruf kurz anmelden.", "0561 739 2214")).toEqual(["Ruf kurz anmelden.", null, ""]);
    // The default terms' sentence, kept in an owner's own terms.
    expect(callParts("Nach drei verpassten Terminen ohne Absage sind die Online-Termine für dich pausiert; ruf dann kurz an.", "030 1234")).toEqual(["Nach drei verpassten Terminen ohne Absage sind die Online-Termine für dich pausiert; ruf dann kurz an: ", "030 1234", "."]);
  });

  it("dials the number without spaces, signs or the trunk prefix after a country code", () => {
    expect(telHref("0561 739 2214")).toBe("tel:05617392214");
    expect(telHref("+49 (0) 561 / 739 22 14-0")).toBe("tel:+4956173922140");
    expect(telHref("+49(0)561 7392214")).toBe("tel:+495617392214");
    expect(telHref("(0561) 739-2214")).toBe("tel:05617392214");
  });
});
