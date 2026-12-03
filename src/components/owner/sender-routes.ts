// Geschäft's sender screens (ENG-164): no client code, so the route and the screens share one list.
export type SenderQuestion = "anschrift" | "kontakt" | "vertretung" | "register";
export const SENDER_QUESTIONS: readonly SenderQuestion[] = ["anschrift", "kontakt", "vertretung", "register"];
export const isSenderQuestion = (value: string): value is SenderQuestion => (SENDER_QUESTIONS as readonly string[]).includes(value);
export const senderHref = (question: SenderQuestion) => `/merchant/settings/absender/${question}`;

/**
 * A sender row's chip: the active location's own gap, else the other locations lacking the part. Neutral, not warn
 * (Design and Marketing, 3 Dec): a missing part blocks nothing until a send, where the message screen says so.
 */
export function senderChip(lacking: Array<{ id: string; name: string }>, activeId: string): { label: string; tone: "neutral" } | undefined {
  if (!lacking.length) return undefined;
  const label = lacking.some(location => location.id === activeId) ? "Offen" : lacking.length === 1 ? `Offen für ${lacking[0].name}` : `Offen an ${lacking.length} Standorten`;
  return { label, tone: "neutral" };
}
