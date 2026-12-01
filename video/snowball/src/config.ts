// Every input of the video. Change a value here, run `npm test`, then `npm run render`.

/** The example calculation shared by every variant. All results on screen are computed from these by calc.ts. */
export const base = {
  newPerMonth: 20, // new cardholders per month who allow messages
  months: 6,
  messagesPerMonth: 2,
  returnShare: 0.1, // share of those cardholders who come back per message
  receiptEur: 8, // average receipt, an example
  priceEur: 49, // Loynara per month
};

export type Offer = { sender: string; text: string };
const from = (sender: string, texts: string[]): Offer[] => texts.map(text => ({ sender, text }));

/**
 * One video per variant. Scene 3 shows the first offers (one per message of month 1), scene 4 rotates through the
 * rest, one per month. Scene 4 shows each for 3 s, so its offers keep to six words. No "!" (house rule).
 */
export const variants = {
  // The mixed video: a neutral shop and one shop type per message.
  allgemein: {
    shopName: "Ihr Geschäft",
    numbers: base,
    offers: [
      { sender: "Ihre Pizzeria", text: "Diese Woche: ein Gratis-Getränk zu jeder Pizza." },
      { sender: "Ihr Friseursalon", text: "Diese Woche: Bartpflege gratis zum Haarschnitt." },
      { sender: "Ihr Café", text: "Heute: der zweite Kaffee gratis." },
      { sender: "Ihr Nagelstudio", text: "Nageldesign gratis zu jeder Maniküre." },
      { sender: "Ihre Bäckerei", text: "Freitag: Kuchen gratis zum Kaffee." },
      { sender: "Ihr Imbiss", text: "Heute: Pommes gratis zum Döner." },
      { sender: "Ihr Blumenladen", text: "Eine Rose gratis zum Strauß." },
    ],
  },
  pizzeria: {
    shopName: "Ihre Pizzeria",
    numbers: { ...base, receiptEur: 12, messagesPerMonth: 2 },
    offers: from("Ihre Pizzeria", [
      "Diese Woche: ein Gratis-Getränk zu jeder Pizza.",
      "Dienstag: jede zweite Pizza zum halben Preis.",
      "Heute: Dessert gratis zur Pizza.",
      "Diese Woche: Salat gratis zur Pizza.",
    ]),
  },
  // Friseur and barbershop. One message a month: people come every few weeks, two offers would overstate it.
  friseur: {
    shopName: "Ihr Friseursalon",
    numbers: { ...base, receiptEur: 25, messagesPerMonth: 1 },
    offers: from("Ihr Friseursalon", [
      "Diese Woche: Bartpflege gratis zum Haarschnitt.",
      "Heute: Kopfmassage gratis zum Haarschnitt.",
      "Diese Woche: Haarkur gratis zum Schnitt.",
      "Diesen Monat: Konturen gratis zum Haarschnitt.",
    ]),
  },
  // One message a month, as for the Friseur.
  nagelstudio: {
    shopName: "Ihr Nagelstudio",
    numbers: { ...base, receiptEur: 40, messagesPerMonth: 1 },
    offers: from("Ihr Nagelstudio", [
      "Diese Woche: Nageldesign gratis zur Maniküre.",
      "Heute: Handmassage gratis zur Maniküre.",
      "Diese Woche: Paraffinbad gratis zur Pediküre.",
      "Freitag: Glitzerdesign gratis zum Auffüllen.",
    ]),
  },
  // Café and Bäckerei.
  cafe: {
    shopName: "Ihr Café",
    numbers: { ...base, receiptEur: 6, messagesPerMonth: 2 },
    offers: from("Ihr Café", [
      "Heute: der zweite Kaffee geht aufs Haus.",
      "Diese Woche: Croissant gratis zum Cappuccino.",
      "Freitag: Kuchen gratis zum Kaffee.",
      "Diese Woche: Kakao zum halben Preis.",
    ]),
  },
};

export type VariantId = keyof typeof variants;
export type Variant = { shopName: string; numbers: typeof base; offers: Offer[] };

export const fps = 30;

/** Scene lengths in frames. Scene 4 gets monthFrames for every month after the first. */
export const frames = { hook: 120, month1: 150, message: 210, monthFrames: 90, result: 240, end: 150 };

/** Reading rule the test enforces: a text stays fully visible at least 1 s plus 0.25 s per word. */
export const reading = { baseSeconds: 1, perWordSeconds: 0.25 };

