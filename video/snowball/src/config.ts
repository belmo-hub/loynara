// Every input of the video. Change a value here, run `npm test`, then `npm run render`.

/** The example calculation. All results on screen are computed from these by calc.ts. */
export const numbers = {
  newPerMonth: 20, // new cardholders per month who allow messages
  months: 6,
  messagesPerMonth: 2,
  returnShare: 0.1, // share of those cardholders who come back per message
  receiptEur: 8, // average receipt, an example
  priceEur: 49, // Loynara per month
};

/** Example Wallet messages, one shop type each. Scene 3 uses the first ones (one per message of month 1), scene 4 rotates through the rest. No "!" (house rule). */
export const offers = [
  { sender: "Ihre Pizzeria", text: "Diese Woche: ein Gratis-Getränk zu jeder Pizza." },
  { sender: "Ihr Friseursalon", text: "Diese Woche: Bartpflege gratis zum Haarschnitt." },
  { sender: "Ihr Café", text: "Heute: der zweite Kaffee gratis." },
  { sender: "Ihr Nagelstudio", text: "Nageldesign gratis zu jeder Maniküre." },
  { sender: "Ihre Bäckerei", text: "Freitag: Kuchen gratis zum Kaffee." },
  { sender: "Ihr Imbiss", text: "Heute: Pommes gratis zum Döner." },
  { sender: "Ihr Blumenladen", text: "Eine Rose gratis zum Strauß." },
];

export const fps = 30;

/** Scene lengths in frames. Scene 4 gets monthFrames for every month after the first. */
export const frames = { hook: 120, month1: 150, message: 210, monthFrames: 90, result: 240, end: 150 };

/** Reading rule the test enforces: a text stays fully visible at least 1 s plus 0.25 s per word. */
export const reading = { baseSeconds: 1, perWordSeconds: 0.25 };

export const shopName = "Ihr Geschäft";
