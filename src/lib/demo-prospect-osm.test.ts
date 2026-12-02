import { describe, expect, it, vi } from "vitest";
import { fetchKasselShops, KASSEL_QUERY, osmShops, OVERPASS_URLS, rewardFor, templateFor } from "./demo-prospect-osm";
import { findProspects } from "./demo-prospect-search";
import { SHOP_TEMPLATES } from "./shop-templates";

describe("OSM tags to shop template (scope change 1 Dec 2026)", () => {
  it.each([
    [{ shop: "hairdresser" }, "barber"],
    [{ shop: "hairdresser", name: "Hair & Nails" }, "barber"],
    [{ shop: "beauty", beauty: "nails" }, "nails"],
    [{ shop: "beauty", beauty: "cosmetics;nails" }, "nails"],
    [{ shop: "beauty", name: "Nagelstudio Lina" }, "nails"],
    [{ shop: "beauty", name: "Lux Nails" }, "nails"],
    [{ shop: "beauty" }, "other"],
    [{ amenity: "fast_food" }, "pizzeria"],
    [{ amenity: "restaurant", cuisine: "italian" }, "pizzeria"],
    [{ amenity: "cafe", cuisine: "kebab" }, "pizzeria"],
    [{ shop: "deli", cuisine: "pizza;italian" }, "pizzeria"],
    [{ amenity: "cafe" }, "cafe"],
    [{ amenity: "ice_cream" }, "cafe"],
    [{ shop: "bakery" }, "cafe"],
    [{ shop: "pastry" }, "cafe"],
    [{ shop: "confectionery" }, "cafe"],
    [{ shop: "florist" }, "other"],
    [{ amenity: "bar" }, "other"],
    [{ amenity: "pub" }, "other"],
    [{}, "other"],
  ])("%j → %s", (tags, template) => {
    expect(templateFor(tags)).toBe(template);
    expect(SHOP_TEMPLATES.map(t => t.id)).toContain(template);
  });
});

describe("OSM tags to a fitting reward (founder, 2 Dec: not „Pizza aufs Haus“ everywhere)", () => {
  it.each([
    [{ amenity: "restaurant", name: "Pizzeria Roma" }, undefined],
    [{ amenity: "fast_food", cuisine: "pizza;kebab" }, undefined],
    [{ amenity: "fast_food", cuisine: "kebab" }, "Döner aufs Haus"],
    [{ amenity: "fast_food", name: "Bosporus Döner" }, "Döner aufs Haus"],
    [{ amenity: "cafe", cuisine: "turkish" }, "Döner aufs Haus"],
    [{ amenity: "fast_food", cuisine: "burger" }, "Burger aufs Haus"],
    [{ amenity: "fast_food", cuisine: "falafel" }, "Falafel aufs Haus"],
    [{ amenity: "restaurant", cuisine: "sushi;japanese" }, "Sushi aufs Haus"],
    [{ amenity: "restaurant", cuisine: "greek" }, "Hauptgericht aufs Haus"],
    [{ amenity: "fast_food", cuisine: "asian" }, "Menü aufs Haus"],
    [{ amenity: "ice_cream" }, "Eisbecher aufs Haus"],
    [{ shop: "pastry" }, "Stück Kuchen aufs Haus"],
    [{ amenity: "pub" }, "Getränk aufs Haus"],
    [{ shop: "kiosk" }, "Getränk aufs Haus"],
    [{ shop: "florist" }, "Blumenstrauß gratis"],
    [{ amenity: "cafe" }, undefined],
    [{ shop: "hairdresser" }, undefined],
    [{ shop: "clothes" }, undefined],
  ])("%j → %s", (tags, reward) => {
    expect(rewardFor(tags)).toBe(reward);
    // Every reward fits the field the demo checks (2 to 180 characters).
    if (reward) expect(reward.length).toBeGreaterThanOrEqual(2);
  });
});

describe("Overpass answer", () => {
  const element = (id: number, tags: Record<string, string>, type = "node") => ({ type, id, tags });

  it("keeps named shops with address and website, skips chains and unnamed ones", () => {
    expect(osmShops({ elements: [
      element(1, { name: " Salon Aziz ", shop: "hairdresser", "addr:street": "Friedrich-Ebert-Straße", "addr:housenumber": "12", website: "www.salon-aziz.de" }),
      element(2, { name: "Pizzeria Roma", amenity: "restaurant", "contact:website": "http://roma.example/menu" }, "way"),
      element(3, { name: "Backkette", shop: "bakery", brand: "Backkette" }),
      element(4, { name: "Kette", amenity: "fast_food", "brand:wikidata": "Q1" }),
      element(5, { shop: "kiosk" }),
      element(6, { name: "Café Ohne", amenity: "cafe", website: "mailto:x@example.test" }, "relation"),
      { type: "area", id: 7, tags: { name: "Kassel" } },
    ] })).toEqual([
      { osmId: "node/1", name: "Salon Aziz", address: "Friedrich-Ebert-Straße 12", website: "https://www.salon-aziz.de/", templateId: "barber" },
      { osmId: "way/2", name: "Pizzeria Roma", address: null, website: "http://roma.example/menu", templateId: "pizzeria" },
      { osmId: "relation/6", name: "Café Ohne", address: null, website: null, templateId: "cafe" },
    ]);
  });

  it("refuses an answer without elements and a partial answer after a server error", () => {
    expect(() => osmShops({})).toThrow();
    expect(() => osmShops(null)).toThrow();
    expect(() => osmShops({ elements: [element(1, { name: "Teil", shop: "bakery" })], remark: "runtime error: Query timed out in \"query\" at line 1 after 56 seconds." })).toThrow(/incomplete/);
  });

  it("asks Overpass for the city of Kassel and falls back to the mirror", async () => {
    expect(KASSEL_QUERY).toContain('["admin_level"="6"]["name"="Kassel"]');
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("busy", { status: 504 }))
      .mockResolvedValueOnce(Response.json({ elements: [element(9, { name: "Eiscafé", amenity: "ice_cream" })] }));
    expect(await fetchKasselShops(fetcher, 0)).toEqual([{ osmId: "node/9", name: "Eiscafé", address: null, website: null, templateId: "cafe", rewardTitle: "Eisbecher aufs Haus" }]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(OVERPASS_URLS[0]);
    expect(fetcher.mock.calls[1][0]).toBe(OVERPASS_URLS[1]);
    expect(String(init?.body)).toContain("data=");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("fails when every server fails", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));
    await expect(fetchKasselShops(fetcher, 0)).rejects.toThrow("fetch failed");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe("„Geschäft suchen“", () => {
  const row = (name: string, address: string | null, visitOn: string | null = null) => ({ name, address, visitOn });
  const rows = [row("Café Müller", "Königsstraße 3"), row("Salon Aziz", "Friedrich-Ebert-Straße 12"), row("Pizzeria Roma", "Wilhelmshöher Allee 1", "2026-12-01"), row("Bäckerei Schäfer", null)];

  it("filters by every word in name or street, ignoring case and accents", () => {
    expect(findProspects(rows, "cafe", "2026-12-01").map(r => r.name)).toEqual(["Café Müller"]);
    expect(findProspects(rows, "KÖNIGS", "2026-12-01").map(r => r.name)).toEqual(["Café Müller"]);
    expect(findProspects(rows, "aziz ebert", "2026-12-01").map(r => r.name)).toEqual(["Salon Aziz"]);
    expect(findProspects(rows, "aziz königs", "2026-12-01")).toEqual([]);
  });

  it("puts today's visits first, also before typing, and shows at most 30", () => {
    expect(findProspects(rows, "", "2026-12-01")[0].name).toBe("Pizzeria Roma");
    expect(findProspects(rows, "  ", "2026-12-02")[0].name).toBe("Café Müller");
    const many = Array.from({ length: 100 }, (_, i) => row(`Laden ${i}`, null, i === 99 ? "2026-12-01" : null));
    const found = findProspects(many, "laden", "2026-12-01");
    expect(found).toHaveLength(30);
    expect(found[0].name).toBe("Laden 99");
  });
});
