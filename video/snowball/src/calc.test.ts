import { describe, expect, it } from "vitest";
import { calc, eur, visitsPerMessage } from "./calc";
import { base as numbers, fps, frames, reading, variants, type VariantId } from "./config";
import { FADE_IN, ROLL, WALK, timeline, words, type Timeline } from "./timing";

describe("the example calculation", () => {
  it("gives the brief's numbers with the default inputs", () => {
    const r = calc(numbers);
    expect(r.rows.map(m => m.cardholders)).toEqual([20, 40, 60, 80, 100, 120]);
    expect(r.rows.map(m => m.visits)).toEqual([4, 8, 12, 16, 20, 24]);
    expect(r.rows.map(m => m.revenue)).toEqual([32, 64, 96, 128, 160, 192]);
    expect(r.totalRevenue).toBe(672);
    expect(r.totalCost).toBe(294);
  });

  it("follows the inputs instead of fixed numbers", () => {
    const r = calc({ ...numbers, newPerMonth: 30, priceEur: 59, months: 4 });
    expect(r.rows.map(m => m.visits)).toEqual([6, 12, 18, 24]);
    expect(r.totalRevenue).toBe(480);
    expect(r.totalCost).toBe(236);
  });

  it("splits visits over the messages without losing one", () => {
    expect(visitsPerMessage(4, 2)).toEqual([2, 2]);
    expect(visitsPerMessage(5, 2)).toEqual([2, 3]);
  });

  it("writes euros the German way", () => {
    expect(eur(672)).toBe("672 €");
    expect(eur(1234)).toBe("1.234 €");
  });
});

describe("the shop-type variants", () => {
  // Worked out by hand: visits over 6 months are 4+8+…+24 = 84 with two messages.
  const expected: Record<VariantId, { visits: number; revenue: number; firstMonth: string }> = {
    allgemein: { visits: 84, revenue: 672, firstMonth: "2 Nachrichten im Monat = 4 Besuche." },
    pizzeria: { visits: 84, revenue: 1008, firstMonth: "2 Nachrichten im Monat = 4 Besuche." },
    friseur: { visits: 84, revenue: 2100, firstMonth: "2 Nachrichten im Monat = 4 Besuche." },
    nagelstudio: { visits: 84, revenue: 3360, firstMonth: "2 Nachrichten im Monat = 4 Besuche." },
    cafe: { visits: 84, revenue: 504, firstMonth: "2 Nachrichten im Monat = 4 Besuche." },
  };

  for (const id of Object.keys(variants) as VariantId[]) {
    it(`${id}: totals, costs and the month-1 lines`, () => {
      const v = variants[id];
      const r = calc(v.numbers);
      expect(r.rows.reduce((sum, m) => sum + m.visits, 0)).toBe(expected[id].visits);
      expect(r.totalRevenue).toBe(expected[id].revenue);
      expect(r.totalCost).toBe(294);
      const t = timeline(v);
      const text = Object.fromEntries(t.lines.map(l => [l.id, l.text]));
      expect(text["m1-share"]).toBe("2 von 20 kommen pro Nachricht zurück.");
      expect(text["m1-sum"]).toBe(expected[id].firstMonth);
      expect(text["bar-revenue-value"]).toBe(eur(expected[id].revenue));
      expect(text.few).toBe("Mit nur 2 Nachrichten im Monat");
      expect(text.assumption).toBe(`Beispiel: ${eur(v.numbers.receiptEur)} pro Besuch, ${eur(49)} im Monat.`);
      expect(t.notes.filter(n => n.id.startsWith("note-1-"))).toHaveLength(v.numbers.messagesPerMonth);
    });
  }

  it("writes four-digit sums with the German thousands dot", () => {
    expect(eur(calc(variants.nagelstudio.numbers).totalRevenue)).toBe("3.360\u00a0€"); // no-break space, as eur() writes it
  });

  it("sends only the variant's own shop type, never the same offer twice in a row", () => {
    for (const id of ["pizzeria", "friseur", "nagelstudio", "cafe"] as const) {
      const notes = timeline(variants[id]).notes;
      for (const n of notes) expect(n.sender).toBe(variants[id].shopName);
      notes.slice(1).forEach((n, i) => expect(n.text, id).not.toBe(notes[i].text));
    }
  });
});

const everyVariant = (Object.keys(variants) as VariantId[]).map(id => [id, timeline(variants[id])] as [VariantId, Timeline]);

describe("the video", () => {
  const t = timeline();

  it("lasts 30 to 45 seconds", () => {
    expect(t.total / fps).toBeGreaterThanOrEqual(30);
    expect(t.total / fps).toBeLessThanOrEqual(45);
  });

  it.each(everyVariant)("%s keeps every text on screen long enough to read", (_, t) => {
    for (const line of [...t.lines, ...t.notes]) {
      const seconds = (line.out - line.at - FADE_IN) / fps;
      expect(seconds, `${line.id}: ${line.text}`).toBeGreaterThanOrEqual(reading.baseSeconds + reading.perWordSeconds * words(line.text));
    }
  });

  it("shows the brief's texts", () => {
    const text = Object.fromEntries(t.lines.map(l => [l.id, l.text]));
    expect(text["m1-title"]).toBe("Monat 1: 20 Stammkunden");
    expect(text["m1-share"]).toBe("2 von 20 kommen pro Nachricht zurück.");
    expect(text["m1-sum"]).toBe("2 Nachrichten im Monat = 4 Besuche.");
    expect(text["total-6"]).toBe("672 €");
    expect(text["bar-cost-value"]).toBe("294 €");
  });

  it("uses a different shop type for every message of the mixed video", () => {
    const senders = t.notes.map(n => n.sender);
    expect(new Set(senders).size).toBe(senders.length);
  });

  it.each(everyVariant)("%s never shouts", (id, t) => {
    for (const text of [...t.lines.map(l => l.text), ...variants[id].offers.map(o => o.text)]) expect(text).not.toContain("!");
  });

  it.each(everyVariant)("%s lights up as many customers as the calculation counts", (_, t) => {
    for (const row of t.rows) expect(t.visits.filter(v => v.month === row.month).reduce((sum, v) => sum + v.count, 0)).toBe(row.visits);
  });

  it.each(everyVariant)("%s settles the revenue counter before each month ends", (_, t) => {
    for (const v of t.visits) expect(v.at + WALK + ROLL, `month ${v.month}`).toBeLessThanOrEqual(t.starts.s4 + (v.month - 1) * frames.monthFrames);
  });

  it("keeps scene 4 one block per month", () => {
    expect(t.starts.s5 - t.starts.s4).toBe(frames.monthFrames * (numbers.months - 1));
  });
});
