import { describe, expect, it } from "vitest";
import { billingStatus, checkoutBandSub, liveStatusSub, money, NOTICE_LINE, PAYMENT_OPEN, paymentOpen, perMonth } from "./billing-copy";

const plain = (text: string) => text.replace(/ /g, " ");

describe("Abrechnung wording (ENG-122c, R17 FINAL, D-021)", () => {
  it("prints the stored amounts in whole euros where there are no cents", () => {
    expect(plain(money(4900, "EUR"))).toBe("49 €");
    expect(plain(money(4950, "EUR"))).toBe("49,50 €");
  });
  it("names the locations and the sum per month, one and many, with no VAT wording of its own", () => {
    expect(plain(perMonth(1, 4900, "EUR"))).toBe("1 Standort · 49 € im Monat");
    expect(plain(perMonth(2, 9800, "EUR"))).toBe("2 Standorte · 98 € im Monat");
    expect(perMonth(2, 9800, "EUR")).not.toMatch(/Steuer|MwSt|USt/);
  });
  it("labels a state by the billing mode: live (Stripe) or the local payment test", () => {
    expect(billingStatus({ liveBilling: true, status: "manual_pending" })).toBe("Noch kein Abo");
    expect(billingStatus({ liveBilling: false, status: "manual_pending" })).toBe("Noch kein Abo") // Marketing FINAL while billing is off;
    expect(billingStatus({ liveBilling: true, status: "unknown_state" })).toBe("unknown_state");
  });
});

describe("live status sub (ENG-179, fault 1)", () => {
  const sub = (status: string, cancelAtPeriodEnd = false, currency: "EUR" | "MAD" = "EUR", checkoutOpen = false, checkoutFirst = false) => liveStatusSub({ status, cancelAtPeriodEnd, currentPeriodEnd: "2026-12-01", currency, checkoutOpen, checkoutFirst }, day => day);
  it("names a next charge only while the subscription runs and charges", () => {
    expect(sub("active")).toBe("Nächste Abrechnung am 2026-12-01.");
    expect(sub("past_due")).toBe("Nächste Abrechnung am 2026-12-01.");
    for (const status of ["suspended", "cancelled", "pending_checkout"]) expect(sub(status)).toBeUndefined();
    // A new shop gets no checkout: billing starts at go-live, with the free month (ENG-375).
    expect(sub("manual_pending")).toBe("Die Abrechnung startet mit deinem Go‑live. Der erste Monat ist kostenlos.");
    // A non-euro shop never starts at go-live, so it gets no such promise.
    expect(sub("manual_pending", false, "MAD")).toBeUndefined();
    // A restart whose checkout expired checks out again: no go-live promise either.
    expect(sub("manual_pending", false, "EUR", true)).toBeUndefined();
    expect(sub("active", true)).toBe("Gekündigt zum 2026-12-01.");
  });
  it("tells a shop on the Fassung without the free month to check out before go-live, checkout open or not", () => {
    for (const open of [true, false]) expect(sub("manual_pending", false, "EUR", open, true)).toBe("Vor deinem Go‑live schließt du das Abo ab.");
    expect(sub("manual_pending", false, "MAD", true, true)).toBeUndefined();
    expect(sub("active", false, "EUR", false, true)).toBe("Nächste Abrechnung am 2026-12-01.");
    for (const open of [true, false]) expect(sub("manual_pending", false, "EUR", open, true)).not.toMatch(/kostenlos|gratis/);
  });
});

describe("checkout band (Legal, 2 Dec)", () => {
  it("says before a new-Fassung shop's first start that the programme goes live only with the Abo; otherwise the Stripe line", () => {
    const legal = "Dein Programm geht erst live, wenn das Abo abgeschlossen ist. Du zahlst per Karte oder SEPA-Lastschrift bei unserem Zahlungsanbieter Stripe, danach jeden Monat automatisch.";
    expect(checkoutBandSub({ status: "manual_pending", checkoutFirst: true })).toBe(legal);
    expect(checkoutBandSub({ status: "pending_checkout", checkoutFirst: true })).toBe(legal);
    const stripe = "Zahlung, Rechnungen und Kündigung laufen über unseren Zahlungsanbieter Stripe.";
    expect(checkoutBandSub({ status: "cancelled", checkoutFirst: true })).toBe(stripe);
    for (const status of ["manual_pending", "pending_checkout", "cancelled"]) expect(checkoutBandSub({ status, checkoutFirst: false })).toBe(stripe);
    expect(NOTICE_LINE).toBe("Kündigen kannst du zum Ende jedes Abrechnungsmonats, spätestens 14 Tage vorher.");
  });
});

// A-M4 (audit 5 Dec), decisions 39 and 43a/b: past_due and suspended are one state for the owner, „Zahlung offen“, with
// the same two-paragraph notice on Abrechnung and Übersicht; the local payment test never raises it.
describe("an open payment", () => {
  it("is past_due or suspended under live billing only", () => {
    expect(["past_due", "suspended"].map(status => paymentOpen({ liveBilling: true, status }))).toEqual([true, true]);
    expect(["active", "cancelled", "manual_pending", "suspended_fixture"].some(status => paymentOpen({ liveBilling: true, status }))).toBe(false);
    expect(paymentOpen({ liveBilling: false, status: "past_due" })).toBe(false);
  });
  it("reads „Zahlung offen“, then the live sentence and Legal's question 9 sentence", () => {
    expect(billingStatus({ liveBilling: true, status: "past_due" })).toBe("Zahlung offen");
    expect(billingStatus({ liveBilling: true, status: "suspended" })).toBe("Zahlung offen");
    expect(PAYMENT_OPEN).toEqual(["Die letzte Zahlung ist fehlgeschlagen. Bitte prüfe deine Zahlungsdaten.", "Dein Programm läuft normal weiter. Bevor wir wegen offener Beiträge etwas sperren, sagen wir dir das 14 Tage vorher."]);
  });
});
