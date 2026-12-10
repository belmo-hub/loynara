import { createElement as h } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { awardDelta, awardParts, bookedAward, CashierAccessState, cashierCard, CashierView, kasseGoal, morphsFrom, purchasePreviewOf, type CashierCard, type CashierLookup } from "./cashier-view";

const card: CashierCard = {
  id: "m1", code: "sc_synthetic", cardLocator: "K-7QX2MA", balance: 1, programType: "points", earningMode: "manual", pointsPerCurrencyUnit: 1, currency: "EUR", ruleVersionId: "rv1",
  rewards: [{ id: "r1", name: "Kaffee", cost: 1, eligible: true }, { id: "r2", name: "Kuchen", cost: 2, eligible: false }],
};
// Inside a part the words are joined by no-break spaces; a line only breaks at a „+“.
const nb = (text: string) => text.split(" + ").map(part => part.replace(/ /g, "\u00a0")).join(" + ");
const view = (locale: "de" | "fr", change: Partial<CashierCard> = {}) => renderToStaticMarkup(h(CashierView, {
  locationName: "Kassel", card: { ...card, ...change }, locale, onLookup: () => {}, onAward: () => {}, onRedeem: () => {}, onClear: () => {},
}));

describe("counts on the cashier screen (ENG-108)", () => {
  it("win-back and birthday lines in French: one point or stamp in the singular", () => {
    expect(view("fr", { winbackBonus: 1, birthdayBonus: 1 })).toContain("Bon retour : +1\u00a0point en plus");
    expect(view("fr", { winbackBonus: 1, birthdayBonus: 1 })).toContain("Anniversaire : +1\u00a0point en plus");
    expect(view("fr", { winbackBonus: 2, birthdayBonus: 2 })).toContain("Bon retour : +2\u00a0points en plus");
    expect(view("fr", { winbackBonus: 2, birthdayBonus: 2 })).toContain("Anniversaire : +2\u00a0points en plus");
    expect(view("fr", { programType: "stamps", winbackBonus: 1 })).toContain("Bon retour : +1\u00a0tampon en plus");
    expect(view("de", { winbackBonus: 1 })).toContain("Willkommen zurück: +1\u00a0Punkt extra");
  });
  it("above the goal the stamp grid tells a screen reader the true count, not the goal (ENG-273)", () => {
    expect(view("de", { programType: "stamps", balance: 9, rewards: [{ id: "r1", name: "Kaffee", cost: 8, eligible: true }] })).toContain('aria-label="9\u00a0Stempel"');
  });
  it("balance, with French zero in the singular", () => {
    expect(view("de")).toMatch(/>1<\/span>\u00a0<em>Punkt<\/em>/);
    expect(view("de", { balance: 2 })).toMatch(/>2<\/span>\u00a0<em>Punkte<\/em>/);
    expect(view("fr")).toMatch(/>1<\/span>\u00a0<em>point<\/em>/);
    expect(view("fr", { balance: 0 })).toMatch(/>0<\/span>\u00a0<em>point<\/em>/);
    expect(view("fr", { balance: 2 })).toMatch(/>2<\/span>\u00a0<em>points<\/em>/);
    expect(view("fr", { programType: "stamps", balance: 1 })).toMatch(/>1<\/span>\u00a0<em>tampon<\/em>/);
  });
  it("the reward band names the one ready reward, in German only, and none when several are ready (ENG-122g)", () => {
    expect(view("de")).toContain("<b>Prämie einlösen</b><small>Kaffee · Stand reicht</small>");
    expect(view("fr")).not.toContain("<small>Kaffee");
    expect(view("de", { balance: 2, rewards: card.rewards.map(reward => ({ ...reward, eligible: true })) })).toContain("<b>Prämie einlösen</b></span>");
  });
  it("reward prices, with a reward that costs exactly 1", () => {
    expect(view("de")).toContain("<small>1\u00a0Punkt</small>");
    expect(view("de")).toMatch(/<small>Noch <span[^>]*>1<\/span>\u00a0Punkt<\/small>/);
    expect(view("de")).toMatch(/>2\u00a0Punkte<\/span>/);
    expect(view("fr")).toContain("<small>1\u00a0point</small>");
    expect(view("fr", { programType: "stamps" })).toContain("<small>1\u00a0tampon</small>");
    expect(view("fr", { programType: "stamps" })).toMatch(/>2\u00a0tampons<\/span>/);
  });
});

describe("bonuses at the counter add up (ENG-133)", () => {
  it("names the Startbonus on the award button before the tap", () => {
    expect(view("de", { balance: 0, welcomeBonus: 5 })).toContain("1\u00a0Punkt + 5 Startbonus");
    expect(view("de", { balance: 0, programType: "stamps", welcomeBonus: 1, winbackBonus: 2 })).toContain("1\u00a0Stempel + 1 Startbonus + 2 extra");
    expect(view("fr", { balance: 0, welcomeBonus: 5 })).toContain("1\u00a0point + 5 en plus");
  });

  it("names each bonus after the tap", () => {
    expect(awardParts(1, "points", { welcomeBonus: 5, winbackBonus: 0 }, "de")).toBe(nb("1 Punkt + 5 Punkte Startbonus"));
    expect(awardParts(12, "points", { happyHourBonus: 12, birthdayBonus: 2, referralBonus: 1 }, "de")).toBe(nb("12 Punkte + 12 Punkte Happy Hour + 2 Punkte Geburtstags-Bonus + 1 Punkt Empfehlungsbonus"));
    expect(awardParts(1200, "points", {}, "de")).toBe(nb("1.200 Punkte"));
  });

  it("shows the booked parts under the delta chip", () => {
    const html = renderToStaticMarkup(h(CashierView, { locationName: "Kassel", booked: { tone: "success", title: "Gebucht", headline: "+6 Punkte", parts: "1 Punkt + 5 Startbonus", detail: "Neuer Stand: 6 Punkte." }, onLookup: () => {}, onAward: () => {}, onRedeem: () => {}, onClear: () => {} }));
    expect(html).toMatch(/\+6 Punkte<\/p><p[^>]*>1 Punkt \+ 5 Startbonus<\/p>/);
  });

  it("credited plus bonuses is the balance change; a mismatch is logged and the real change shown", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(awardDelta(0, { balance: 6, creditedQuantity: 1, welcomeBonus: 5 })).toEqual({ delta: 6, matches: true });
    expect(warn).not.toHaveBeenCalled();
    expect(awardDelta(0, { balance: 6, creditedQuantity: 1 })).toEqual({ delta: 6, matches: false });
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe("the booked screen, the purchase preview and the lookup keep every bonus (ENG-133 review)", () => {
  it("a first award with a Startbonus shows the balance change and names the parts", () => {
    expect(bookedAward({ balance: 0, programType: "points" }, 1, { balance: 6, balanceBefore: 0, welcomeBonus: 5, winbackBonus: 0 }, "de")).toEqual({ headline: "+6\u00a0Punkte", parts: nb("1 Punkt + 5 Punkte Startbonus") });
    expect(bookedAward({ balance: 0, programType: "stamps" }, 1, { balance: 2, balanceBefore: 0, welcomeBonus: 1 }, "de")).toEqual({ headline: "+2\u00a0Stempel", parts: nb("1 Stempel + 1 Stempel Startbonus") });
  });

  it("keeps each part together with no-break spaces, so the line only breaks at a „+“", () => {
    expect(awardParts(12, "points", { happyHourBonus: 12, welcomeBonus: 5 }, "de")).toBe("12\u00a0Punkte + 12\u00a0Punkte\u00a0Happy\u00a0Hour + 5\u00a0Punkte\u00a0Startbonus");
  });

  it("a plain award shows only its quantity, with no line", () => {
    expect(bookedAward({ balance: 3, programType: "points" }, 1, { balance: 4, balanceBefore: 3, welcomeBonus: 0, happyHourBonus: 0 }, "de")).toEqual({ headline: "+1\u00a0Punkt", parts: undefined });
  });

  it("counts from the server's balance before the booking, not a stale lookup", () => {
    // Another till booked 2 between lookup (balance 3) and this award.
    expect(bookedAward({ balance: 3, programType: "points" }, 1, { balance: 6, balanceBefore: 5 }, "de")).toEqual({ headline: "+1\u00a0Punkt", parts: undefined });
  });

  it("previews happy hour and the Startbonus in the purchase line and in the new balance", () => {
    expect(purchasePreviewOf({ balance: 10, happyHour: true, welcomeBonus: 5 }, 12, "de")).toEqual({ total: "+29\u00a0Punkte", parts: nb("12 Punkte + 12 Punkte Happy Hour + 5 Punkte Startbonus"), balanceAfter: 39 });
    expect(purchasePreviewOf({ balance: 10, happyHour: false, welcomeBonus: 0 }, 12, "de")).toEqual({ total: "+12\u00a0Punkte", parts: undefined, balanceAfter: 22 });
  });

  it("the open card keeps the lookup's Startbonus and happy hour, so the button names them", () => {
    const lookup: CashierLookup = { membershipId: "m1", cardLocator: "K-NUG2FS", matchedBy: "code", balance: 0, programType: "points", earningMode: "manual", pointsPerCurrencyUnit: 1, currency: "EUR", ruleVersionId: "rv1", rewards: [], welcomeBonus: 5, happyHour: true };
    const opened = cashierCard(lookup, "sc_synthetic");
    expect(opened).toMatchObject({ welcomeBonus: 5, happyHour: true, programType: "points" });
    expect(renderToStaticMarkup(h(CashierView, { locationName: "Kassel", card: opened, onLookup: () => {}, onAward: () => {}, onRedeem: () => {}, onClear: () => {} }))).toContain("1\u00a0Punkt + 5 Startbonus");
  });
});

describe("a typed card number that opens no card (ENG-203)", () => {
  const rejected = (props: Record<string, unknown>) => renderToStaticMarkup(h(CashierView, { locationName: "Kassel", status: "rejected", message: "Prüfe die Nummer.", onLookup: () => {}, onAward: () => {}, onRedeem: () => {}, onClear: () => {}, ...props }));
  const field = (html: string) => html.match(/<input id="cashier-code"[^>]*>/)![0];

  it("titles the panel with the cause and ties the message to the field", () => {
    const html = rejected({ codeRejected: true, rejectedTitle: "Karte nicht gefunden" });
    expect(html).toContain('<strong>Karte nicht gefunden</strong><span id="cashier-outcome-text">Prüfe die Nummer.</span>');
    expect(field(html)).toContain('aria-describedby="cashier-code-hint cashier-outcome-text"');
    expect(field(html)).toContain('aria-invalid="true"');
  });

  it("another refusal keeps the status' own word, and the field describes itself by its hint alone", () => {
    const html = rejected({});
    expect(html).toContain("<strong>Nicht möglich</strong>");
    expect(field(html)).toContain('aria-describedby="cashier-code-hint"');
    expect(field(html)).not.toContain("aria-invalid");
  });
});

describe("the mix Kasse (ENG-256)", () => {
  const stamps: CashierCard = { ...card, programType: "stamps", balance: 5, rewards: [{ id: "r1", name: "Gratiskaffee", cost: 8, eligible: false }] };
  const render = (props: Record<string, unknown>) => renderToStaticMarkup(h(CashierView, { locationName: "Kassel Mitte", locale: "de", onLookup: () => {}, onAward: () => {}, onRedeem: () => {}, onClear: () => {}, ...props }));

  it("a card opened by its typed number says so in the card's foot, in place of the state, before the rewards", () => {
    const out = render({ card: { ...stamps, matchedBy: "locator" } });
    expect(out).toMatch(/Andere Karte<\/button><p class="cashier-locator-note[^"]*" role="note">Ohne Scan geöffnet: Prämie nur für die eigene Karte\.<\/p>/);
    expect(out).not.toContain("Karte offen");
    expect(out.indexOf("Ohne Scan geöffnet")).toBeLessThan(out.indexOf("<b>Gratiskaffee</b>"));
  });

  it("an open card: the card number, the state in its foot, the reward row and the new balance before the tap", () => {
    const out = render({ card: stamps, role: "cashier" });
    expect(out).toContain("<b>K-7QX2MA</b><span>Geprüfte Karte</span>");
    expect(out).toMatch(/Andere Karte<\/button><span[^>]*data-state="open"><i aria-hidden="true"><\/i>Karte offen<\/span>/);
    expect(out).toMatch(/<b>Gratiskaffee<\/b><small>Noch <span[^>]*>3<\/span>\u00a0Stempel<\/small>/);
    expect(out).toMatch(/<span>Neuer Stand<\/span><b><span[^>]*>6\u00a0von 8<\/span><\/b>/);
    expect(out).toContain("Falsch? Die Leitung kann es korrigieren.");
  });

  it("above the goal the new balance and the booked line read the true count with its unit, as the card", () => {
    const over: CashierCard = { ...card, programType: "stamps", balance: 9, rewards: [{ id: "r1", name: "Gratiskaffee", cost: 8, eligible: true }] };
    const open = render({ card: over });
    expect(open).toMatch(/<span>Neuer Stand<\/span><b><span[^>]*>10\u00a0Stempel<\/span><\/b>/);
    const booked = render({ booked: { tone: "success", title: "Gebucht", headline: "+1 Stempel", detail: "Neuer Stand: 10 Stempel.", meta: "K-7QX2MA", card: { ...over, balance: 10 } } });
    expect(booked).toContain(">10\u00a0Stempel · K-7QX2MA<");
    expect(booked).not.toContain("von 8 ·");
  });

  it("after a booking „Gebucht“ holds the dock and the closed card shows the new balance, with nothing to book or redeem", () => {
    const out = render({ booked: { tone: "success", title: "Gebucht", headline: "+1 Stempel", detail: "Neuer Stand: 6 Stempel.", meta: "K-7QX2MA", card: { ...stamps, balance: 6 } } });
    expect(out).toMatch(/data-dock="true" role="region" aria-label="Buchen"><section class="cashier-booked/);
    // The card's terms in one line; the live sentence and the number stay for screen readers and the specs.
    expect(out).toMatch(/>Neuer Stand: 6 Stempel\.<\/p><p[^>]*aria-hidden="true">K-7QX2MA<\/p><p[^>]*aria-hidden="true">6\u00a0von 8 · K-7QX2MA<\/p>/);
    expect(out).toContain("Bereit für die nächste Karte");
    expect(out).toContain("data-booked=\"success\"");
    expect(out).toMatch(/<b data-figure="">.*>6<\/span><small>\u00a0von 8<\/small><\/b>/);
    // Only the digit rolls in: „Noch“ and the unit stand still.
    expect(out).toMatch(/<small>Noch <span class="[^"]*">2<\/span>\u00a0Stempel<\/small>/);
    expect(out).not.toContain("reward-action-list");
    expect(out).not.toContain("cashier-award-now");
    expect(out).toMatch(/data-state="open"><i aria-hidden="true"><\/i>Karte offen/);
  });
});

// ENG-292 (Design, 19 Nov §2.1): a points card with a reward is the mix Kasse card; without one it keeps today's panel.
describe("a points card at the Kasse", () => {
  it("is drawn on the mix card: the card number, „Geprüfte Karte“, the figure with „Punkte“, „Aktueller Kontostand“, the ladder in the mix tone", () => {
    const out = view("de", { balance: 1542, rewards: [{ id: "a", name: "Espresso", cost: 50, eligible: true }, { id: "b", name: "Pizza", cost: 1500, eligible: true }, { id: "c", name: "Menü", cost: 3000, eligible: false }] });
    expect(out).toContain("<b>K-7QX2MA</b><span>Geprüfte Karte</span>");
    expect(out).toMatch(/<b data-figure=""><span[^>]*>1\.542<\/span><small>\u00a0Punkte<\/small><\/b><span>Aktueller Kontostand<\/span>/);
    expect(out).toMatch(/role="img" aria-label="1\.542\u00a0von 3\.000\u00a0Punkten" data-tone="mix" data-titles="true"/);
    expect(out.match(/style="--at:/g)).toHaveLength(3);
    expect(out).not.toContain('id="cashier-card-title"');
    expect(out).toContain("Andere Karte");
  });
  it("keeps today's panel without any reward", () => {
    const out = view("de", { balance: 1, rewards: [] });
    expect(out).toMatch(/<h2 id="cashier-card-title"[^>]*>K-7QX2MA<\/h2>/);
    expect(out).toMatch(/class="balance-display [^"]*"><span[^>]*>Aktueller Kontostand<\/span><strong><span[^>]*>1<\/span>\u00a0<em>Punkt<\/em>/);
    expect(out).not.toContain("data-tone");
  });
  it("counts to the cheapest reward not reached, else the dearest", () => {
    const rewards = [{ id: "c", name: "Menü", cost: 300, eligible: false }, { id: "a", name: "Espresso", cost: 50, eligible: false }, { id: "b", name: "Pizza", cost: 150, eligible: false }];
    expect([0, 42, 150, 420].map(balance => kasseGoal({ balance, rewards })?.cost)).toEqual([50, 50, 300, 300]);
  });
});

describe("the Kasse's waits (Design, 18 Nov)", () => {
  it("while the access check runs, the sheet shows the scan form's still shape: the strip as a block, no words panel", () => {
    const out = renderToStaticMarkup(h(CashierAccessState, { state: "loading", message: "" }));
    expect(out).toContain("cashier-placeholder");
    expect(out).toContain('aria-busy="true"');
    // The strip holds its place as a hidden block until its words are due.
    expect(out).toMatch(/data-state="busy" data-placeholder="true" aria-hidden="true"/);
    expect(out).not.toContain("<h1>Kassenzugang wird geprüft</h1>");
    expect(out).not.toContain("app-state-card");
  });

  it("the booking that reaches the goal keeps the one reward's row through „Gebucht“; a card opened ready leaves it out", () => {
    const one: CashierCard = { ...card, programType: "stamps", balance: 7, rewards: [{ id: "r1", name: "Gratiskaffee", cost: 8, eligible: false }] };
    const booked = { tone: "success" as const, title: "Gebucht", headline: "+1 Stempel", detail: "Neuer Stand: 8 Stempel.", meta: "K-7QX2MA", card: { ...one, balance: 8 } };
    const base = { locationName: "Kassel Mitte", locale: "de" as const, onLookup: () => {}, onAward: () => {}, onRedeem: () => {}, onClear: () => {} };
    // Server render has no earlier open, so this pins the opened card's side: 7 of 8 shows the row, 8 of 8 opened leaves it out.
    expect(renderToStaticMarkup(h(CashierView, { ...base, card: one }))).toContain("<b>Gratiskaffee</b>");
    expect(renderToStaticMarkup(h(CashierView, { ...base, card: { ...one, balance: 8, rewards: [{ ...one.rewards[0], eligible: true }] } }))).not.toContain("<b>Gratiskaffee</b>");
    // A booked state whose card was not opened ready keeps the row.
    expect(renderToStaticMarkup(h(CashierView, { ...base, booked }))).toContain("<b>Gratiskaffee</b>");
  });

  it("after a typed booking the code field stands in the Gebucht dock, and the scan path keeps the form out of sight", () => {
    const stamps: CashierCard = { ...card, programType: "stamps", balance: 6, rewards: [{ id: "r1", name: "Gratiskaffee", cost: 8, eligible: false }] };
    const booked = { tone: "success" as const, title: "Gebucht", headline: "+1 Stempel", detail: "Neuer Stand: 6 Stempel.", meta: "K-7QX2MA", card: stamps };
    const base = { locationName: "Kassel Mitte", locale: "de" as const, onLookup: () => {}, onAward: () => {}, onRedeem: () => {}, onClear: () => {}, booked };
    const typed = renderToStaticMarkup(h(CashierView, { ...base, focusCodeInput: true }));
    // Beside the live region, not in it: the region ends with the ready line, the form follows.
    expect(typed).toMatch(/Bereit für die nächste Karte<\/p><\/div><form[^>]*><input id="cashier-code" aria-label="Kartennummer oder Kartencode" placeholder="Kartennummer oder Kartencode"/);
    expect(typed.match(/id="cashier-code"/g)).toHaveLength(1);
    const scanned = renderToStaticMarkup(h(CashierView, base));
    expect(scanned).not.toMatch(/<form[^>]*><input id="cashier-code" aria-label/);
  });
});

describe("the reward the Kasse's card counts to (Design, 18 Nov)", () => {
  const two = (balance: number): CashierCard => ({ ...card, programType: "stamps", balance, rewards: [{ id: "big", name: "Gratiskaffee", cost: 8, eligible: balance >= 8 }, { id: "small", name: "Kleiner Kaffee", cost: 3, eligible: balance >= 3 }] });
  const figure = (balance: number) => renderToStaticMarkup(h(CashierView, { locationName: "Kassel Mitte", locale: "de", card: two(balance), onLookup: () => {}, onAward: () => {}, onRedeem: () => {}, onClear: () => {} }))
    .match(/<b data-figure="">(.*?)<\/b>/)?.[1].replace(/<[^>]+>/g, "");
  it("is the cheapest reward not reached yet, or the largest once all are reached", () => {
    expect(kasseGoal(two(2))?.cost).toBe(3);
    expect(kasseGoal(two(4))?.cost).toBe(8);
    expect(kasseGoal(two(9))?.cost).toBe(8);
    expect(kasseGoal({ balance: 9, rewards: [{ id: "one", name: "Kaffee", cost: 8, eligible: true }] })?.cost).toBe(8);
  });
  it("reads „2 von 3“, „4 von 8“ and „9 Stempel“ with rewards at 3 and 8", () => {
    expect(figure(2)).toBe("2\u00a0von 3");
    expect(figure(4)).toBe("4\u00a0von 8");
    expect(figure(9)).toBe("9\u00a0Stempel");
    // At 4 the card draws 8 dots, 4 earned; the ready 3-stamp reward stays in the list and the band.
    const out = renderToStaticMarkup(h(CashierView, { locationName: "Kassel Mitte", locale: "de", card: two(4), onLookup: () => {}, onAward: () => {}, onRedeem: () => {}, onClear: () => {} }));
    expect(out).toContain('aria-label="4\u00a0von 8\u00a0Stempeln"');
    expect(out).toContain("cashier-redeem-now");
    expect(out).toContain("<b>Kleiner Kaffee</b>");
  });
});

describe("a points card's booked line (Design, 18 Nov)", () => {
  it("reads „121 Punkte · K-…“ without a stop; the sentence and the number stay for screen readers", () => {
    const points: CashierCard = { ...card, balance: 121, rewards: [{ id: "r1", name: "Frühstück", cost: 250, eligible: false }] };
    const out = renderToStaticMarkup(h(CashierView, { locationName: "Kassel Mitte", locale: "de", onLookup: () => {}, onAward: () => {}, onRedeem: () => {}, onClear: () => {},
      booked: { tone: "success", title: "Gebucht", headline: "+16 Punkte", detail: "Neuer Stand: 121 Punkte.", meta: "K-HFC35B", card: points } }));
    expect(out).toMatch(/aria-hidden="true">121\u00a0Punkte · K-HFC35B<\/p>/);
    expect(out).toMatch(/class="[^"]*srOnly[^"]*">Neuer Stand: 121 Punkte\.<\/p>/);
  });
});

describe("the Kasse's last rulings (Design, 19 Nov)", () => {
  const stamps = { programType: "stamps" as const, balance: 4, rewards: [{ id: "r3", name: "Espresso", cost: 3, eligible: true }, { id: "r8", name: "Kaffee", cost: 8, eligible: false }] };
  const open = (props: Record<string, unknown> = {}) => renderToStaticMarkup(h(CashierView, { locationName: "Kassel", locale: "de", card: { ...card, ...stamps }, onLookup: () => {}, onAward: () => {}, onRedeem: () => {}, onClear: () => {}, ...props }));
  const button = (html: string) => html.match(/<button[^>]*cashier-award-now[^>]*>(.*?)<\/button>/)?.[1] ?? "";
  it("the award button's count is its own rolling figure, „1 Stempel vergeben“ and „1 Stempel prüfen“, with no-break spaces", () => {
    expect(button(open())).toMatch(/<span class="[^"]*">1<\/span> Stempel vergeben/);
    const offline = open({ onQueueOffline: () => {}, offlineLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString() });
    expect(button(offline)).toMatch(/<span class="[^"]*">1<\/span> Stempel prüfen/);
    expect(button(open({ locale: "fr" }))).toContain("Ajouter 1 tampon");
  });
  it("the one ready reward the band names shows its price only in the list; the others keep their row", () => {
    const html = open();
    expect(html).toContain("Espresso · Stand reicht");
    const row = (name: string) => html.match(new RegExp(`<(button|div)[^>]*data-lead="tile"[^>]*>(?:(?!</(?:button|div)>).)*<b>${name}</b>`))?.[1];
    expect(row("Espresso")).toBe("div");
    expect(row("Kaffee")).toBe("button");
    expect(html).not.toMatch(/Espresso<\/b><small>[^<]*<\/small><\/span><span[^>]*>Einlösen/);
  });
});

describe("a booking on the open card seconds ago (sales review 10)", () => {
  const warning = "Achtung: Auf dieser Karte wurde vor 9 s gebucht (1 Stempel). Nur erneut vergeben, wenn es ein neuer Kauf ist.";
  const open = (props: Record<string, unknown>) => renderToStaticMarkup(h(CashierView, { locationName: "Kassel", card, status: "pending", message: warning, onLookup: () => {}, onAward: () => {}, onRedeem: () => {}, onClear: () => {}, ...props }));

  it("is titled „Schon gebucht“, not the offline word „Ausstehend“", () => {
    const html = open({ pendingTitle: "Schon gebucht" });
    expect(html).toContain(`<strong>Schon gebucht</strong><span id="cashier-outcome-text">${warning}</span>`);
    expect(html).not.toContain("<strong>Ausstehend</strong>");
  });

  it("a really pending result keeps „Ausstehend“", () => {
    expect(open({})).toContain("<strong>Ausstehend</strong>");
  });
});

// The founder's motion layer (9 Dec): only transform, opacity, filter, clip-path and colour move, nothing loops, and
// reduced motion shows the end state at once.
describe("the Kasse's motion layer", () => {
  const css = readFileSync(join(__dirname, "cashier-view.module.css"), "utf8");
  const layer = ["stamp", "stamp-mark", "stamp-ring", "tint", "morph", "blur-out", "blur-in"];
  it("moves only transform, opacity, filter, clip-path and colour", () => {
    for (const name of layer) {
      const body = css.match(new RegExp(`@keyframes ${name} \\{([\\s\\S]*?\\})\\s*\\}`))?.[1];
      expect(body, name).toBeTruthy();
      const moved = new Set([...body!.matchAll(/([a-z-]+)\s*:/g)].map(match => match[1]));
      for (const property of moved) expect(["transform", "opacity", "filter", "clip-path", "color", "background-color", "animation-timing-function"], `${name}: ${property}`).toContain(property);
    }
    expect(css).not.toMatch(/(stamp|tint|morph|blur-in|blur-out)[^;{}]*infinite/);
  });
  it("turns the landing and the morph off under reduced motion, and keeps the tint (colour, not movement)", () => {
    const reduce = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/g)].map(match => match[1]).join("\n");
    for (const selector of [".kasse :global([data-on]) > svg", ".kasse :global([data-on])::after", ".booked[data-morph]"]) expect(reduce).toContain(selector);
    expect(css).toMatch(/--pop: calc\(1\.5 \* var\(--dur-reward\)\)/); // --dur-reward is 0 under reduced motion
    expect(css).toMatch(/\[data-booked="success"\] :global\(\[data-figure\]\) \{ animation: tint 1200ms [^}]*!important/);
    expect(reduce).toMatch(/\.morph \{ display: none; \}/);
  });
});

describe("„Gebucht“ opens out of the working button", () => {
  it("only right after that button's own booking, and only when it went through", () => {
    expect(morphsFrom({ token: 3 }, { tone: "success" }, 4)).toBe(true);
    expect(morphsFrom({ token: 2 }, { tone: "success" }, 4)).toBe(false); // an older tap never shapes a later panel
    expect(morphsFrom({ token: 3 }, { tone: "pending" }, 4)).toBe(false);
    expect(morphsFrom(undefined, { tone: "success" }, 4)).toBe(false);
  });
});

describe("the guest's first name at the till (10 Dec)", () => {
  it("titles the card with the name and keeps the K-code on its own line", () => {
    const out = view("de", { firstName: "Sara", programType: "stamps", rewards: [{ id: "r1", name: "Kaffee", cost: 8, eligible: false }] });
    expect(out).toContain("<b>Sara</b>");
    expect(out).toMatch(/<b>Sara<\/b><span class="[^"]*code[^"]*">K-7QX2MA<\/span>/);
    expect(out).toContain("Sara, K-7QX2MA");
  });
  it("names a card without a goal too, the K-code under the name", () => {
    const out = view("de", { firstName: "Zoë 🌸", rewards: [] });
    expect(out).toMatch(/id="cashier-card-title"[^>]*>Zoë 🌸<\/h2><p class="[^"]*code[^"]*">K-7QX2MA<\/p>/);
  });
  it("escapes the name", () => {
    expect(view("de", { firstName: "<img src=x>" })).not.toContain("<img src=x>");
  });
  it("looks as today without a name", () => {
    expect(view("de")).toBe(view("de", { firstName: null }));
    expect(view("de")).toContain("<b>K-7QX2MA</b>");
  });
  it("carries the lookup's name onto the card", () => {
    const lookup = { membershipId: "m1", cardLocator: "K-7QX2MA", firstName: "Sara", matchedBy: "code", balance: 0, programType: "stamp", earningMode: "manual", pointsPerCurrencyUnit: 1, currency: "EUR", ruleVersionId: "rv1", rewards: [] } satisfies CashierLookup;
    expect(cashierCard(lookup, "sc").firstName).toBe("Sara");
  });
});

describe("a long first name at the till (Design FIX 1 and 2, #487)", () => {
  const long = "Maximiliane-Annabelle Theodora Wilhelmin";
  it("marks the name to wrap in both layouts and keeps the full name for screen readers", () => {
    const goal = view("de", { firstName: long, programType: "stamps", rewards: [{ id: "r1", name: "Kaffee", cost: 8, eligible: false }] });
    expect(goal).toMatch(new RegExp(`<b>${long}</b><span class="[^"]*code`));
    expect(goal).toContain(`${long}, K-7QX2MA`);
    expect(view("de", { firstName: long, rewards: [] })).toMatch(new RegExp(`id="cashier-card-title" class="[^"]*named[^"]*">${long}</h2>`));
    expect(view("de", { rewards: [] })).not.toMatch(/class="[^"]*named/);
  });
});
