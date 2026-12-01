import type { numbers as defaults } from "./config";

export type Numbers = typeof defaults;

export type Month = { month: number; cardholders: number; visits: number; revenue: number; cumulative: number };

export function calc(n: Numbers) {
  let cumulative = 0;
  const rows: Month[] = Array.from({ length: n.months }, (_, i) => {
    const month = i + 1;
    const cardholders = n.newPerMonth * month;
    // Whole people: a visit is a person walking in.
    const visits = Math.round(cardholders * n.messagesPerMonth * n.returnShare);
    const revenue = visits * n.receiptEur;
    cumulative += revenue;
    return { month, cardholders, visits, revenue, cumulative };
  });
  return { rows, totalRevenue: cumulative, totalCost: n.priceEur * n.months };
}

/** Splits a month's visits over its messages: 4 over 2 gives [2, 2], 5 gives [2, 3]. */
export function visitsPerMessage(visits: number, messages: number) {
  return Array.from({ length: messages }, (_, i) => Math.floor((visits * (i + 1)) / messages) - Math.floor((visits * i) / messages));
}

/** German euro amount: 1.234 € with a no-break space. */
export const eur = (value: number) => `${value.toLocaleString("de-DE")} €`;
