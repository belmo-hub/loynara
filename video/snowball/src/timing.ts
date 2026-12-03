import { calc, eur, visitsPerMessage } from "./calc";
import { frames, variants, type Variant } from "./config";

export const FADE_IN = 14;
export const FADE_OUT = 10;
/** A returning customer walks into the shop in WALK frames; the counter then rolls for ROLL frames. */
export const WALK = 38;
export const ROLL = 18;

/** A text on screen: fades in from `at`, fully visible from at + FADE_IN until `out`, gone at out + FADE_OUT. */
export type Line = { id: string; text: string; at: number; out: number };
/** A message going out: `count` customers light up at `at` and walk back in. */
export type Visit = { at: number; month: number; message: number; count: number };

export function timeline(v: Variant = variants.allgemein, f = frames) {
  const { numbers: n, offers, shopName } = v;
  const result = calc(n);
  const { rows } = result;
  const m = n.messagesPerMonth;
  const s1 = 0;
  const s2 = s1 + f.hook;
  const s3 = s2 + f.month1;
  const s4 = s3 + f.message;
  const s5 = s4 + f.monthFrames * (n.months - 1);
  const s6 = s5 + f.result;
  const total = s6 + f.end;
  const lines: Line[] = [];
  const add = (id: string, text: string, at: number, out: number) => lines.push({ id, text, at, out });
  const visits: Visit[] = [];
  const notes: (Line & { sender: string })[] = [];
  const offerAt = (i: number) => offers[i < m ? i % offers.length : m + ((i - m) % Math.max(1, offers.length - m))];

  add("hook", `Was bringt Ihnen eine digitale Stempelkarte nach ${n.months} Monaten?`, 0, s2); // crossfades into scene 2, whose text starts 10 frames later
  add("tag", "Beispielrechnung", s2, s6 - FADE_OUT);

  const first = rows[0];
  add("m1-title", `Monat 1: ${first.cardholders} Stammkunden`, s2 + 10, s3 - FADE_OUT);
  add("m1-sub", "haben Ihre Karte und erlauben Nachrichten", s2 + 10, s3 - FADE_OUT);

  // Scene 3: every message of month 1 gets its own notification, swapped in place.
  const slot = Math.floor((f.message - FADE_OUT) / m);
  const split1 = visitsPerMessage(first.visits, m);
  for (let k = 0; k < m; k++) {
    const offer = offerAt(k);
    notes.push({ id: `note-1-${k}`, sender: offer.sender, text: offer.text, at: s3 + k * slot, out: s3 + (k + 1) * slot });
    visits.push({ at: s3 + k * slot + 30, month: 1, message: k, count: split1[k] });
  }
  add("m1-share", `${split1[0]} von ${first.cardholders} kommen pro Nachricht zurück.`, s3 + 20, s4 - FADE_OUT);
  // With one message the sum follows the share line a moment later instead of the second notification.
  add("m1-sum", `${count(m, "Nachricht", "Nachrichten")} im Monat = ${count(first.visits, "Besuch", "Besuche")}.`, s3 + Math.max((m - 1) * slot, 60), s4 - FADE_OUT);

  // Scene 4: one block per month, swapped in place; the last one crossfades into scene 5.
  add("counter-label", "Extra-Umsatz bisher", s4, s5);
  rows.slice(1).forEach((row, i) => {
    const at = s4 + i * f.monthFrames;
    const out = at + f.monthFrames;
    add(`month-${row.month}`, `Monat ${row.month}`, at, out);
    add(`people-${row.month}`, `${row.cardholders} Stammkunden, die Nachrichten erlauben`, at, out);
    add(`total-${row.month}`, eur(row.cumulative), at, out);
    add(`this-${row.month}`, `davon Monat ${row.month}: ${eur(row.revenue)}`, at, out);
    const offer = offerAt(m + i);
    notes.push({ id: `note-${row.month}`, sender: offer.sender, text: offer.text, at, out: at + f.monthFrames });
    visitsPerMessage(row.visits, m).forEach((count, k) => visits.push({ at: at + 4 + k * 28, month: row.month, message: k, count }));
  });

  add("bar-revenue-value", eur(result.totalRevenue), s5 + 30, s6 - FADE_OUT);
  add("bar-revenue", `Extra-Umsatz nach ${n.months} Monaten`, s5 + 30, s6 - FADE_OUT);
  add("bar-cost-value", eur(result.totalCost), s5 + 30, s6 - FADE_OUT);
  add("bar-cost", "Loynara-Kosten", s5 + 30, s6 - FADE_OUT);
  add("few", `Mit nur ${count(m, "Nachricht", "Nachrichten")} im Monat`, s5 + 30, s5 + 130);
  add("assumption", `Beispiel: ${eur(n.receiptEur)} pro Besuch, ${eur(n.priceEur)} im Monat.`, s5 + 30, s5 + 130);
  add("grows", "Und jeden Monat wächst es weiter.", s5 + 130, s6 - FADE_OUT);

  add("claim", "Wiederkommen lohnt sich.", s6 + 10, total);
  add("footnote", "Beispielrechnung. Ergebnisse hängen von Ihrem Geschäft ab.", s6 + 20, total);

  return { ...result, starts: { s1, s2, s3, s4, s5, s6 }, total, lines, notes, visits, shopName };
}

export type Timeline = ReturnType<typeof timeline>;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Words a reader has to read: tokens with at least one letter or digit. */
export const words = (text: string) => text.split(/\s+/).filter(t => /[\p{L}\p{N}]/u.test(t)).length;
