import { z } from "zod";
import { headStartCap } from "@/lib/card-extras";
import type { ShopPlace } from "./shop-search";

/** Today's date where the shop is, as YYYY-MM-DD; toISOString() would give the UTC day, yesterday just after midnight in Germany. */
export const shopToday = (timeZone: string, now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(now);

type ReviewFields = { programName: string; date: string };

/** Validate review fields before posting them to the existing merchant API. */
export function setupReviewValidation(input: ReviewFields) {
  const name = input.programName.trim();
  return {
    problems: {
      programName: name.length >= 2 && name.length <= 180 ? "" : "Bitte einen Programmnamen mit 2 bis 180 Zeichen eingeben.",
      date: z.iso.date().safeParse(input.date).success ? "" : "Bitte ein gültiges Startdatum eingeben.",
    },
  };
}

/** The location part of the setup payload. The name is the owner's own; from a shop-search pick only the place id and the point
 *  go along, never Google's name or address (Google's terms, P-4). */
export function setupLocation(f: { city: string; locationName: string; place: ShopPlace | null }, draft: { city?: string } | null, placeOffered: boolean) {
  // One shop names its location after the city; a second location is named where it is added (ENG-322).
  const locationName = (f.city.trim() === (draft?.city ?? "").trim() && f.locationName.trim()) || f.city.trim();
  return { locationName, ...(placeOffered && f.place ? { latitude: f.place.latitude, longitude: f.place.longitude, googlePlaceId: f.place.id } : {}) };
}

type Picks = { bonus: number | null; almost: boolean; winback: boolean };
/**
 * Setup's Extras step (CTO D1–D5, Design #406): what is offered, what is saved and the review's „Extras“ line. The Startbonus
 * offers only what a quarter of the reward allows; a pick stands while it is offered, else the proposal (1 Stempel, 10 Punkte).
 * The reminder is offered only where Wallet messages are shown (as on Programm); hidden, it is saved off and not named.
 */
export function setupExtras({ type, cost, headStart, walletMessages, picks }: { type: "stamp" | "points"; cost: number | null; headStart: boolean; walletMessages: boolean; picks: Picks }) {
  const cap = headStartCap(type, cost ? [cost] : []);
  const bonusOptions = (type === "points" ? [0, 10, 20] : [0, 1, 2]).filter(value => value <= cap);
  const bonus = picks.bonus !== null && bonusOptions.includes(picks.bonus) ? picks.bonus : Math.min(type === "points" ? 10 : 1, bonusOptions.at(-1) ?? 0);
  const almost = walletMessages && picks.almost;
  return {
    bonusOptions, bonus, almostOffered: walletMessages,
    payload: { welcomeBonus: bonus, ...(headStart && bonus > 0 ? { welcomeBonusAt: "enrollment" as const } : {}), winback: picks.winback, almost },
    line: [bonus > 0 && `Startbonus +${bonus}`, almost && "Erinnerung", picks.winback && "Willkommen zurück"].filter(Boolean).join(", ") || "Keine Extras eingeschaltet",
  };
}
