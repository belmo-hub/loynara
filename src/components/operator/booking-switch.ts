import { money } from "@/components/owner/billing-copy";
import { PLANS } from "@/lib/stripe-config";

/** A-H1: the operator's „Termin + Treue“ switch changes a location's booking and price, so it asks first, naming both. */
export function bookingSwitch(shop: { tenant: string; location: string }, enabled: boolean) {
  const [from, to] = enabled ? [PLANS.list, PLANS.termin] : [PLANS.termin, PLANS.list];
  return {
    title: `Termin + Treue für ${shop.location} ${enabled ? "einschalten" : "ausschalten"}?`,
    // Legal § 8 (3 Dec): § 3 (5) keeps Termin + Treue to the end of the month the shop paid 69 € for. Design r1: the
    // condition comes first, in bold, so it is read before the button that acts on it.
    lead: enabled ? null : "Nur am letzten Tag des Abrechnungsmonats ausschalten. Bis dahin hat das Geschäft Termin + Treue bezahlt (Vertragsbedingungen § 3 Abs. 5).",
    lines: [
      `${shop.tenant} zahlt für diesen Standort dann ${money(to.priceMinor, "EUR")} statt ${money(from.priceMinor, "EUR")} im Monat.`,
      enabled ? "Die Kundschaft kann dort dann online buchen." : "Die Kundschaft kann dort nicht mehr online buchen.",
    ],
    confirm: enabled ? "Einschalten" : "Ausschalten",
  };
}
