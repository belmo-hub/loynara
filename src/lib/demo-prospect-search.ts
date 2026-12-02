/** „Geschäft suchen“ (demo prospects): runs in the browser on every key, so typing never waits for the network. */
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Every typed word in the name or the street; today's visits first; at most `limit` rows. */
export function findProspects<T extends { name: string; address: string | null; visitOn: string | null }>(rows: readonly T[], query: string, today: string, limit = 30): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const hits = words.length ? rows.filter(row => { const text = fold(`${row.name} ${row.address ?? ""}`); return words.every(word => text.includes(word)); }) : rows;
  return [...hits.filter(row => row.visitOn === today), ...hits.filter(row => row.visitOn !== today)].slice(0, limit);
}
