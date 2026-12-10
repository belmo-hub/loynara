import { money } from "@/components/owner/billing-copy";
import { PLANS } from "@/lib/stripe-config";

/** A-H1: the operator's „Termin + Treue“ switch changes a location's booking and price, so it asks first, naming both. */
export function bookingSwitch(shop: { tenant: string; location: string }, enabled: boolean) {
  const [from, to] = enabled ? [PLANS.list, PLANS.termin] : [PLANS.termin, PLANS.list];
  return {
    title: `Termin + Treue für ${shop.location} ${enabled ? "einschalten" : "ausschalten"}?`,
    // Legal § 8 (3 Dec): § 3 (5) keeps Termin + Treue to the end of the billing period the shop paid the Termin + Treue price for. Design r1: the
    // condition comes first, in bold, so it is read before the button that acts on it.
    // Legal (7 Dec): switching on is where the operator rules of A-H2 bite, so it leads with them too.
    lead: enabled
      ? "Nur einschalten, wenn das Geschäft per E-Mail um diesen Standort gebeten hat. Ohne Online-Anmeldung zusätzlich nur mit unterschriebener Vereinbarung (Stand 02.12.2026 oder später) im Vertragsregister."
      : "Erst zum Ende des Abrechnungszeitraums ausschalten. Bis dahin steht dem Geschäft Termin + Treue zu (Vertragsbedingungen § 3 Abs. 5).",
    lines: [
      `${shop.tenant} zahlt für diesen Standort dann ${money(to.priceMinor, "EUR")} statt ${money(from.priceMinor, "EUR")} im Monat.`,
      enabled ? "Die Kundschaft kann dort dann online buchen." : "Die Kundschaft kann dort nicht mehr online buchen.",
    ],
    confirm: enabled ? "Einschalten" : "Ausschalten",
  };
}
