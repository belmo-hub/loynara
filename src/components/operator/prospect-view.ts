/** The Interessenten screens' rules, kept pure so they are tested without a browser (demo prospects, Design FIX 1 Dec). */

export type Draft = { name: string; templateId: string; brandColor: string; rewardTitle: string; rewardCost: string; visitOn: string; website: string };
type Saved = { name: string; templateId: string; brandColor?: string | null; rewardTitle: string | null; rewardCost: number | null; visitOn: string | null; website: string | null };

export const draftOf = (p: Saved): Draft => ({ name: p.name, templateId: p.templateId, brandColor: p.brandColor ?? "", rewardTitle: p.rewardTitle ?? "",
  rewardCost: p.rewardCost === null ? "" : String(p.rewardCost), visitOn: p.visitOn ?? "", website: p.website ?? "" });

/** Only what the operator changed is sent: each sent field becomes his and a later import or fetch leaves it alone. */
export function changedFields(saved: Saved, draft: Draft) {
  const before = draftOf(saved);
  return Object.fromEntries((Object.keys(draft) as (keyof Draft)[]).filter(key => draft[key] !== before[key])
    .map(key => [key, key === "rewardCost" && /^\d+$/.test(draft.rewardCost.trim()) ? Number(draft.rewardCost) : draft[key].trim()]));
}

/** „Logo erneut abrufen“ takes only the logo from the answer; the rest of the record stays as loaded, so the unsaved
 *  form (name, colour, a sign photo) is neither reset nor counted as saved. */
export function refetched<T extends { logoSource?: string | null; fetchStatus: string }>(record: T, answer: T): T {
  return { ...record, logoSource: answer.logoSource, fetchStatus: answer.fetchStatus };
}

/** No search hit: the typed name to offer „„<name>“ hinzufügen“ with, or null. */
export function noHitName(query: string, hits: number) {
  const name = query.trim();
  return hits === 0 && name.length >= 2 ? name.slice(0, 180) : null;
}

/** The row's short shop type, first on its second line („Pizzeria · Königsstraße 17“; Design round 2). */
const SHORT_TYPE: Record<string, string> = { barber: "Friseur", nails: "Nagelstudio", pizzeria: "Pizzeria", cafe: "Café", other: "Laden" };
export const rowDetail = (row: { templateId: string; address: string | null }) => [SHORT_TYPE[row.templateId] ?? "Laden", row.address].filter(Boolean).join(" · ");
