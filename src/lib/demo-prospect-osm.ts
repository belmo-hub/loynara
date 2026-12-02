/**
 * Scope change 1 Dec 2026: every owner-run shop in Kassel from OpenStreetMap (Overpass API). OSM data is ODbL and may
 * be stored with attribution („© OpenStreetMap-Mitwirkende“ under the list); Google's Places policy forbids saving names
 * and addresses, so the list does not come from Places.
 */
/** The main public server first, then a mirror: on 2 Dec the main one answered 502 while the mirror served Kassel. */
export const OVERPASS_URLS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"];
// A browser-style product token first: several shop hosts (Jimdo among them) answer 403 to a bare client name.
export const USER_AGENT = "Mozilla/5.0 (compatible; Loynara-Demo/1.0; +https://getloynara.com)";

const SHOPS = "hairdresser|beauty|cosmetics|massage|tattoo|bakery|pastry|confectionery|chocolate|ice_cream|coffee|tea|deli|butcher|greengrocer|beverages|wine|kiosk|convenience|tobacco|florist|clothes|shoes|gift|jewelry";
const AMENITIES = "cafe|fast_food|restaurant|ice_cream|bar|pub";
/** The city of Kassel (kreisfreie Stadt, admin level 6), not the Landkreis. */
export const KASSEL_QUERY = `[out:json][timeout:55];area["boundary"="administrative"]["admin_level"="6"]["name"="Kassel"]->.city;`
  + `(nwr["shop"~"^(${SHOPS})$"]["name"](area.city);nwr["amenity"~"^(${AMENITIES})$"]["name"](area.city););out tags;`;

type Tags = Record<string, string | undefined>;
export type OsmShop = { osmId: string; name: string; address: string | null; website: string | null; templateId: string; rewardTitle?: string };

const list = (value: string | undefined) => (value ?? "").toLowerCase().split(";").map(part => part.trim());
const FAST_FOOD = ["pizza", "kebab", "doner", "döner", "burger", "falafel", "turkish"];

/** OSM tags → shop template id (`src/content/shop-templates.json`); the template carries the industry's reward. */
export function templateFor(tags: Tags): string {
  const { shop, amenity } = tags;
  if (shop === "hairdresser") return "barber";
  if ((shop === "beauty" && list(tags.beauty).includes("nails")) || /nagel|nails/i.test(tags.name ?? "")) return "nails";
  if (amenity === "fast_food" || amenity === "restaurant" || list(tags.cuisine).some(c => FAST_FOOD.includes(c))) return "pizzeria";
  if (amenity === "cafe" || amenity === "ice_cream" || ["bakery", "pastry", "confectionery", "ice_cream"].includes(shop ?? "")) return "cafe";
  return "other";
}

const DRINKS = ["kiosk", "convenience", "beverages", "tobacco"];

/**
 * A reward that fits the kitchen or the counter, so a döner shop is not offered „Pizza aufs Haus“ (founder, 2 Dec).
 * Undefined keeps the template's own reward (pizza, coffee, haircut, nails, „Dankeschön“).
 */
export function rewardFor(tags: Tags): string | undefined {
  const { shop, amenity } = tags, name = tags.name ?? "", cuisine = list(tags.cuisine);
  if (cuisine.includes("pizza") || /pizz/i.test(name)) return undefined;
  if (cuisine.some(c => ["kebab", "doner", "döner", "turkish"].includes(c)) || /d[öo]ner|kebab/i.test(name)) return "Döner aufs Haus";
  if (cuisine.includes("burger")) return "Burger aufs Haus";
  if (cuisine.includes("falafel")) return "Falafel aufs Haus";
  if (cuisine.includes("sushi")) return "Sushi aufs Haus";
  if (amenity === "restaurant") return "Hauptgericht aufs Haus";
  if (amenity === "fast_food") return "Menü aufs Haus";
  if (amenity === "ice_cream" || shop === "ice_cream") return "Eisbecher aufs Haus";
  if (shop === "pastry" || shop === "confectionery") return "Stück Kuchen aufs Haus";
  if (amenity === "bar" || amenity === "pub" || DRINKS.includes(shop ?? "")) return "Getränk aufs Haus";
  if (shop === "florist") return "Blumenstrauß gratis";
  return undefined;
}

/** A website as typed in OSM („www.x.de“ too); anything that is not an http(s) address is dropped. */
function website(value: string | undefined) {
  const raw = value?.trim();
  if (!raw) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    // „mailto:x@y“ without a scheme would read as a login on y: an address with a login is no website.
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && url.hostname.includes(".") ? url.href.slice(0, 500) : null;
  } catch { return null; }
}

/** The Overpass answer → shops. A chain (OSM `brand` or `brand:wikidata`) is skipped; a partial answer is a failure. */
export function osmShops(body: unknown): OsmShop[] {
  const answer = body as { elements?: unknown; remark?: unknown } | null;
  if (!answer || typeof answer !== "object" || !Array.isArray(answer.elements)) throw new Error("Overpass answer without elements");
  // Overpass answers 200 with a remark and part of the data when the query ran out of time or memory.
  if (typeof answer.remark === "string" && /error/i.test(answer.remark)) throw new Error("Overpass answer incomplete");
  const shops: OsmShop[] = [];
  for (const element of answer.elements as { type?: unknown; id?: unknown; tags?: Tags }[]) {
    const tags = element.tags ?? {};
    const name = tags.name?.trim().slice(0, 180);
    if (!["node", "way", "relation"].includes(String(element.type)) || !Number.isInteger(element.id) || !name || name.length < 2) continue;
    if (tags.brand || tags["brand:wikidata"]) continue;
    const street = tags["addr:street"]?.trim();
    shops.push({ osmId: `${element.type}/${element.id}`, name, address: street ? `${street} ${tags["addr:housenumber"]?.trim() ?? ""}`.trim() : null,
      website: website(tags.website ?? tags["contact:website"]), templateId: templateFor(tags), rewardTitle: rewardFor(tags) });
  }
  return shops;
}

/** One query, 60 s per server; on a failure (often 502/504 when busy) it tries the next server after a pause. */
export async function fetchKasselShops(fetcher: typeof fetch = fetch, retryDelayMs = 10_000): Promise<OsmShop[]> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetcher(OVERPASS_URLS[attempt], { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": USER_AGENT },
        body: new URLSearchParams({ data: KASSEL_QUERY }), signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new Error(`Overpass answered ${response.status}`);
      return osmShops(await response.json());
    } catch (error) {
      if (attempt + 1 >= OVERPASS_URLS.length) throw error;
      await new Promise(resolve => setTimeout(resolve, retryDelayMs));
    }
  }
}
