import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { db, pool } from "@/db";
import { demoProspects, tenants } from "@/db/schema";
import { assertDisposableDatabase } from "./disposable-test-database";

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: async () => session.userId ? { user: { id: session.userId } } : null } } }));

import { activeDemo } from "./demo";
import sharp from "sharp";
import { addProspect, deleteOldProspects, fetchProspectLogo, runQueuedImport, saveShops, updateProspect } from "./demo-prospects";
import type { OsmShop } from "./demo-prospect-osm";
import { POST as demoRoute } from "@/app/api/operator/demo/route";
import { GET as listRoute, POST as addRoute } from "@/app/api/operator/demo-prospects/route";
import { DELETE as deleteRoute, GET as getRoute, PATCH as patchRoute } from "@/app/api/operator/demo-prospects/[id]/route";
import { GET as importStatusRoute, POST as importRoute } from "@/app/api/operator/demo-prospects/import/route";
import { GET as logoRoute } from "@/app/api/operator/demo-prospects/[id]/logo/route";

if (!process.env.DATABASE_URL?.endsWith("/looplocal_test")) throw new Error("Dedicated synthetic database required");

const ORIGIN = "https://demo.example-pilot.test";
const DAY = 24 * 60 * 60_000;
const ENV_KEYS = ["DEMO_ENVIRONMENT", "DEMO_PROSPECTS_ENABLED", "PRODUCTION_ENVIRONMENT", "PLATE_OPERATOR_USER_IDS", "PUBLIC_BASE_URL"] as const;
const saved = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));

let operator: string;
const user = async (id = randomUUID()) => { await pool.query('INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, false)', [id, "Synthetic", `${id}@example.test`]); return id; };
const request = (path: string, method: string, body?: unknown) => new Request(`${ORIGIN}${path}`, { method, headers: { "Content-Type": "application/json", Origin: ORIGIN }, body: body === undefined ? undefined : JSON.stringify(body) });
const add = (body: unknown) => addRoute(request("/api/operator/demo-prospects", "POST", body));
const list = () => listRoute(request("/api/operator/demo-prospects", "GET"));
const remove = (id: string) => deleteRoute(request(`/api/operator/demo-prospects/${id}`, "DELETE"), { params: Promise.resolve({ id }) });
const startDemo = (prospectId: string, key = randomUUID()) => demoRoute(request("/api/operator/demo", "POST", { key, prospectId }));

beforeEach(async () => {
  await assertDisposableDatabase(pool);
  await pool.query('TRUNCATE TABLE tenants, "user", secure_tags, plate_link_events, demo_prospects, demo_prospect_imports, rate_limits CASCADE');
  operator = await user();
  Object.assign(process.env, { DEMO_ENVIRONMENT: "true", DEMO_PROSPECTS_ENABLED: "true", PLATE_OPERATOR_USER_IDS: operator, PUBLIC_BASE_URL: `${ORIGIN}/` });
  delete process.env.PRODUCTION_ENVIRONMENT;
  session.userId = operator;
});
afterEach(() => { for (const key of ENV_KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } });
afterAll(async () => { await pool.end(); });

describe("Demo prospects (design 1 Dec 2026, PR 1)", () => {
  it("starts a demo from a prospect with its name, colour and template; a new key makes a new shop", async () => {
    const added = await add({ name: "Pizzeria Roma", city: "Kassel", templateId: "pizzeria", visitOn: "2026-12-03" });
    expect(added.status).toBe(200);
    const prospect = await added.json();
    expect(prospect).toMatchObject({ name: "Pizzeria Roma", city: "Kassel", templateId: "pizzeria", visitOn: "2026-12-03" });
    await pool.query("UPDATE demo_prospects SET brand_color = '#123456' WHERE id = $1", [prospect.id]);
    expect(await (await list()).json()).toEqual([{ ...prospect, brandColor: "#123456" }]);

    const started = await startDemo(prospect.id);
    expect(await started.json()).toEqual({ name: "Pizzeria Roma", hoursLeft: 24 });
    const first = (await activeDemo())!;
    const shop = (await pool.query("SELECT l.brand_color, p.type FROM programs p JOIN locations l ON l.id = p.location_id WHERE p.id = $1", [first.programId])).rows[0];
    expect(shop).toMatchObject({ brand_color: "#123456", type: "points" });

    await new Promise(resolve => setTimeout(resolve, 5));
    expect((await startDemo(prospect.id)).status).toBe(200); // „Zurücksetzen“: same prospect, new key
    const second = (await activeDemo())!;
    expect(second.tenantId).not.toBe(first.tenantId);
    expect(second.name).toBe("Pizzeria Roma");
    expect(await db.select().from(tenants)).toHaveLength(2);
  });

  it("a prospect without a template or colour starts with the defaults of „Anderes Geschäft“; the form path is unchanged", async () => {
    const prospect = await (await add({ name: "Laden Eck", city: "Kassel" })).json();
    expect(prospect.templateId).toBe("other");
    expect((await startDemo(prospect.id)).status).toBe(200);
    const demo = (await activeDemo())!;
    expect((await pool.query("SELECT brand_color FROM locations WHERE id = $1", [demo.locationId])).rows[0].brand_color).toBe("#1F4A3A");
    const form = await demoRoute(request("/api/operator/demo", "POST", { key: randomUUID(), templateId: "barber", businessName: "Salon Aziz" }));
    expect(await form.json()).toEqual({ name: "Salon Aziz", hoursLeft: 24 });
  });

  it("refuses a second prospect with the same name and city, whatever the case, and bad input", async () => {
    expect((await add({ name: "Salon Aziz", city: "Kassel" })).status).toBe(200);
    const twice = await add({ name: "salon aziz", city: " KASSEL " });
    expect(twice.status).toBe(400);
    expect(await twice.json()).toMatchObject({ code: "INVALID_INPUT", error: "Dieses Geschäft steht schon in der Liste." });
    expect((await add({ name: "Salon Aziz", city: "Göttingen" })).status).toBe(200);
    for (const body of [{ name: "", city: "Kassel" }, { name: "Neu", city: "" }, { name: "Neu", city: "Kassel", templateId: "zoo" }, { name: "Neu", city: "Kassel", visitOn: "2026-02-30" }]) expect((await add(body)).status, JSON.stringify(body)).toBe(400);
    expect(await db.select().from(demoProspects)).toHaveLength(2);
  });

  it("deletes one prospect at once", async () => {
    const prospect = await (await add({ name: "Salon Aziz", city: "Kassel" })).json();
    expect((await remove(prospect.id)).status).toBe(200);
    expect(await db.select().from(demoProspects)).toHaveLength(0);
    expect((await remove(prospect.id)).status).toBe(404);
    expect((await startDemo(prospect.id)).status).toBe(404);
  });

  it("every route answers 404 to a non-operator, with the flag off and outside the demo environment", async () => {
    const prospect = await (await add({ name: "Salon Aziz", city: "Kassel" })).json();
    const all = async () => [(await list()).status, (await add({ name: "Neu", city: "Kassel" })).status, (await remove(prospect.id)).status, (await startDemo(prospect.id)).status];
    session.userId = await user();
    expect(await all()).toEqual([404, 404, 404, 404]);
    session.userId = null;
    expect(await all()).toEqual([404, 404, 404, 404]);
    session.userId = operator;
    for (const off of [{ DEMO_PROSPECTS_ENABLED: "false" }, { DEMO_PROSPECTS_ENABLED: "TRUE" }, { DEMO_ENVIRONMENT: "false" }, { PRODUCTION_ENVIRONMENT: "loynara-production" }]) {
      Object.assign(process.env, off);
      expect(await all(), JSON.stringify(off)).toEqual([404, 404, 404, 404]);
      Object.assign(process.env, { DEMO_ENVIRONMENT: "true", DEMO_PROSPECTS_ENABLED: "true" }); delete process.env.PRODUCTION_ENVIRONMENT;
    }
    expect(await db.select().from(demoProspects)).toHaveLength(1);
    expect(await db.select().from(tenants)).toHaveLength(0);
  });

  it("the worker deletes prospects added more than 90 days ago, only in the demo environment", async () => {
    const env = { ...process.env };
    const old = await addProspect(operator, { name: "Alt", city: "Kassel" }, env);
    const recent = await addProspect(operator, { name: "Neu", city: "Kassel" }, env);
    await pool.query("UPDATE demo_prospects SET created_at = now() - interval '91 days' WHERE id = $1", [old.id]);
    await pool.query("UPDATE demo_prospects SET created_at = now() - interval '89 days' WHERE id = $1", [recent.id]);
    expect(await deleteOldProspects({ DEMO_ENVIRONMENT: "false" })).toBe(0);
    expect(await db.select().from(demoProspects)).toHaveLength(2);
    expect(await deleteOldProspects({ DEMO_ENVIRONMENT: "true" }, new Date(Date.now() + DAY / 24))).toBe(1);
    expect((await db.select({ id: demoProspects.id }).from(demoProspects))).toEqual([{ id: recent.id }]);
  });
});

describe("„Kassel laden“ (scope change 1 Dec 2026: all Kassel shops from OpenStreetMap)", () => {
  const shop = (id: number, name: string, extra: Partial<OsmShop> = {}): OsmShop => ({ osmId: `node/${id}`, name, address: `Königsstraße ${id}`, website: null, templateId: "cafe", ...extra });
  const queue = () => importRoute(request("/api/operator/demo-prospects/import", "POST", {}));
  const status = async () => (await importStatusRoute(request("/api/operator/demo-prospects/import", "GET"))).json();
  const load = async (shops: OsmShop[] | Error) => { expect((await queue()).status).toBe(200); return runQueuedImport(process.env, async () => { if (shops instanceof Error) throw shops; return shops; }); };
  const rows = async () => (await pool.query("SELECT name, address, website, template_id, template_source, source, osm_id FROM demo_prospects ORDER BY name")).rows;

  it("queues once, the worker loads the shops, and the status says how many and when", async () => {
    expect(await status()).toBeNull();
    expect(await runQueuedImport(process.env, async () => { throw new Error("not queued"); })).toBeNull();
    expect(await (await queue()).json()).toMatchObject({ status: "queued" });
    expect((await queue()).status).toBe(200); // a second tap while queued changes nothing
    expect(await runQueuedImport(process.env, async () => [shop(1, "Café Müller"), shop(2, "Salon Aziz", { templateId: "barber", website: "https://aziz.example/" })])).toEqual({ status: "done", count: 2 });
    expect(await status()).toMatchObject({ status: "done", loadedCount: 2, loadedAt: expect.any(String) });
    expect(await rows()).toEqual([
      { name: "Café Müller", address: "Königsstraße 1", website: null, template_id: "cafe", template_source: "osm", source: "osm", osm_id: "node/1" },
      { name: "Salon Aziz", address: "Königsstraße 2", website: "https://aziz.example/", template_id: "barber", template_source: "osm", source: "osm", osm_id: "node/2" },
    ]);
    expect((await (await list()).json())[1]).toMatchObject({ name: "Salon Aziz", city: "Kassel", address: "Königsstraße 2", templateId: "barber" });
    expect(await runQueuedImport(process.env, async () => [])).toBeNull(); // nothing queued any more
  });

  it("a re-import is idempotent, follows the map for its own rows and never overwrites the operator's values", async () => {
    const manual = await addProspect(operator, { name: "Pizzeria Roma", city: "kassel", templateId: "barber" });
    await addProspect(operator, { name: "Laden Eck", city: "Kassel" });
    const first = [shop(1, "Café Müller"), shop(2, "pizzeria roma", { templateId: "pizzeria", website: "https://roma.example/" }), shop(3, "Laden Eck", { templateId: "other" }), shop(4, "café müller")];
    expect(await load(first)).toEqual({ status: "done", count: 3 }); // node/4 is a second branch of the same name: skipped
    const once = await rows();
    expect(once).toEqual([
      { name: "Café Müller", address: "Königsstraße 1", website: null, template_id: "cafe", template_source: "osm", source: "osm", osm_id: "node/1" },
      { name: "Laden Eck", address: "Königsstraße 3", website: null, template_id: "other", template_source: "osm", source: "manual", osm_id: "node/3" },
      // the hand-added row is linked, keeps its name and its chosen template, and gets the empty address and website
      { name: "Pizzeria Roma", address: "Königsstraße 2", website: "https://roma.example/", template_id: "barber", template_source: "manual", source: "manual", osm_id: "node/2" },
    ]);
    expect(await load(first)).toEqual({ status: "done", count: 3 });
    expect(await rows()).toEqual(once);
    const ids = (await pool.query("SELECT id FROM demo_prospects ORDER BY id")).rows;

    await pool.query("UPDATE demo_prospects SET address = 'Von Hand 1' WHERE id = $1", [manual.id]);
    await load([shop(1, "Café Müller am Markt", { address: "Markt 1", templateId: "pizzeria" }), shop(2, "Pizzeria Roma", { address: "Neu 2", website: "https://other.example/" }), shop(3, "Laden Eck")]);
    expect(await rows()).toEqual([
      { name: "Café Müller am Markt", address: "Markt 1", website: null, template_id: "pizzeria", template_source: "osm", source: "osm", osm_id: "node/1" },
      { name: "Laden Eck", address: "Königsstraße 3", website: null, template_id: "cafe", template_source: "osm", source: "manual", osm_id: "node/3" },
      { name: "Pizzeria Roma", address: "Von Hand 1", website: "https://roma.example/", template_id: "barber", template_source: "manual", source: "manual", osm_id: "node/2" },
    ]);
    expect((await pool.query("SELECT id FROM demo_prospects ORDER BY id")).rows).toEqual(ids);
  });

  it("a failed Overpass answer leaves the list untouched and is reported", async () => {
    await load([shop(1, "Café Müller")]);
    const before = await rows();
    expect(await load(new Error("Overpass answered 504"))).toEqual({ status: "failed", reason: "Overpass answered 504" });
    expect(await rows()).toEqual(before);
    expect(await status()).toMatchObject({ status: "failed", loadedCount: 1, loadedAt: expect.any(String) });
    expect((await pool.query("SELECT last_error FROM demo_prospect_imports")).rows).toEqual([{ last_error: "Overpass answered 504" }]);
  });

  it("a shop deleted after 90 days comes back with the next import, and is deleted again 90 days later", async () => {
    await load([shop(1, "Café Müller")]);
    await pool.query("UPDATE demo_prospects SET created_at = now() - interval '91 days'");
    expect(await deleteOldProspects(process.env)).toBe(1);
    expect(await load([shop(1, "Café Müller")])).toEqual({ status: "done", count: 1 });
    expect(await rows()).toHaveLength(1);
    expect(await deleteOldProspects(process.env)).toBe(0);
  });

  it("the import routes answer 404 to a non-operator, with the flag off and outside the demo environment; the worker does nothing", async () => {
    const both = async () => [(await queue()).status, (await importStatusRoute(request("/api/operator/demo-prospects/import", "GET"))).status];
    session.userId = await user();
    expect(await both()).toEqual([404, 404]);
    session.userId = null;
    expect(await both()).toEqual([404, 404]);
    session.userId = operator;
    expect((await importRoute(new Request(`${ORIGIN}/api/operator/demo-prospects/import`, { method: "POST", headers: { Origin: "https://elsewhere.test" } }))).status).toBe(404);
    expect((await queue()).status).toBe(200); // queued while on, so the worker below has something to leave alone
    for (const off of [{ DEMO_PROSPECTS_ENABLED: "false" }, { DEMO_ENVIRONMENT: "false" }, { PRODUCTION_ENVIRONMENT: "loynara-production" }]) {
      Object.assign(process.env, off);
      expect(await both(), JSON.stringify(off)).toEqual([404, 404]);
      expect(await runQueuedImport(process.env, async () => [shop(1, "Café Müller")])).toBeNull();
      Object.assign(process.env, { DEMO_ENVIRONMENT: "true", DEMO_PROSPECTS_ENABLED: "true" }); delete process.env.PRODUCTION_ENVIRONMENT;
    }
    expect((await pool.query("SELECT status FROM demo_prospect_imports")).rows).toEqual([{ status: "queued" }]);
    expect(await rows()).toEqual([]);
  });

  it("an OSM rename onto another row's name keeps the old name instead of failing the import", async () => {
    expect(await load([shop(1, "Café A"), shop(2, "Café B")])).toEqual({ status: "done", count: 2 });
    expect(await load([shop(1, "Café B"), shop(2, "Café B")])).toEqual({ status: "done", count: 2 });
    expect((await rows()).map(row => [row.osm_id, row.name])).toEqual([["node/1", "Café A"], ["node/2", "Café B"]]);
  });

  it("an import left running by a restart is claimed again after 10 minutes, not before", async () => {
    expect((await queue()).status).toBe(200);
    await pool.query("UPDATE demo_prospect_imports SET status = 'running', started_at = now() - interval '9 minutes'");
    expect(await runQueuedImport(process.env, async () => [shop(1, "Café A")])).toBeNull();
    await pool.query("UPDATE demo_prospect_imports SET started_at = now() - interval '11 minutes'");
    expect(await runQueuedImport(process.env, async () => [shop(1, "Café A")])).toEqual({ status: "done", count: 1 });
  });

  it("a tap while an import runs does not queue a second one", async () => {
    expect((await queue()).status).toBe(200);
    await pool.query("UPDATE demo_prospect_imports SET status = 'running', started_at = now()");
    expect(await (await queue()).json()).toMatchObject({ status: "running" });
    expect(await runQueuedImport(process.env, async () => [shop(1, "Café A")])).toBeNull();
  });
});

describe("Logo thumbnail (PR B)", () => {
  it("serves the stored logo to the operator only, and 404 without one", async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    const prospect = await addProspect(operator, { name: "Salon Aziz", city: "Kassel" });
    const logo = (id: string) => logoRoute(request(`/api/operator/demo-prospects/${id}/logo`, "GET"), { params: Promise.resolve({ id }) });
    expect((await logo(prospect.id)).status).toBe(404);
    await pool.query("UPDATE demo_prospects SET logo_data = $2, logo_source = 'website' WHERE id = $1", [prospect.id, `data:image/png;base64,${png}`]);
    const served = await logo(prospect.id);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await served.arrayBuffer()).toString("base64")).toBe(png);
    expect((await (await list()).json())[0]).toMatchObject({ logoSource: "website" });
    expect((await logo("not-a-uuid")).status).toBe(404);
    session.userId = await user();
    expect((await logo(prospect.id)).status).toBe(404);
    session.userId = operator;
    process.env.DEMO_PROSPECTS_ENABLED = "false";
    expect((await logo(prospect.id)).status).toBe(404);
  });
});

describe("„Bearbeiten“ (PR C)", () => {
  const patch = (id: string, body: unknown) => patchRoute(request(`/api/operator/demo-prospects/${id}`, "PATCH", body), { params: Promise.resolve({ id }) });
  const get = (id: string) => getRoute(request(`/api/operator/demo-prospects/${id}`, "GET"), { params: Promise.resolve({ id }) });
  const sources = async (id: string) => (await pool.query("SELECT name, template_id, template_source, brand_color, color_source, reward_title, reward_cost, visit_on::text, website, source, logo_source, fetch_status, logo_data IS NOT NULL AS has_logo FROM demo_prospects WHERE id = $1", [id])).rows[0];
  const offline = { resolve: async () => { throw Object.assign(new Error("not found"), { code: "ENOTFOUND" }); }, request: (() => { throw new Error("no request"); }) as never };

  it("saves only the fields sent, marks them as the operator's, and a re-import or fetch leaves them alone", async () => {
    await saveShops([{ osmId: "node/1", name: "Pizzeria Roma", address: "Markt 1", website: null, templateId: "pizzeria" }], operator);
    const [{ id }] = (await pool.query("SELECT id FROM demo_prospects")).rows;
    const saved = await patch(id, { name: "Pizzeria Roma Kassel", templateId: "cafe", brandColor: "#1f4a3a", rewardTitle: "Espresso gratis", rewardCost: 8, visitOn: "2026-12-03", website: "roma.example.de" });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ name: "Pizzeria Roma Kassel", templateId: "cafe", brandColor: "#1F4A3A", rewardTitle: "Espresso gratis", rewardCost: 8, visitOn: "2026-12-03", website: "https://roma.example.de/", address: "Markt 1" });
    expect(await sources(id)).toMatchObject({ template_source: "manual", color_source: "manual", source: "manual", fetch_status: "pending" });

    await saveShops([{ osmId: "node/1", name: "Pizzeria Roma", address: "Markt 1", website: "https://osm.example/", templateId: "pizzeria" }], operator);
    expect(await sources(id)).toMatchObject({ name: "Pizzeria Roma Kassel", template_id: "cafe", website: "https://roma.example.de/" });
    expect(await (await get(id)).json()).toMatchObject({ name: "Pizzeria Roma Kassel", rewardCost: 8, colorSource: "manual" });

    // Only the reward sent: the rest stays; empty goes back to the template's default.
    expect((await patch(id, { rewardTitle: "", rewardCost: null, brandColor: null })).status).toBe(200);
    expect(await sources(id)).toMatchObject({ name: "Pizzeria Roma Kassel", reward_title: null, reward_cost: null, brand_color: null, color_source: "manual", visit_on: "2026-12-03" });
    const started = await startDemo(id);
    expect(await started.json()).toEqual({ name: "Pizzeria Roma Kassel", hoursLeft: 24 });
  });

  it("takes the map's reward on import and on a later import of an older row, but never over one the operator typed", async () => {
    await saveShops([{ osmId: "node/1", name: "Bosporus", address: null, website: null, templateId: "pizzeria", rewardTitle: "Döner aufs Haus" }, { osmId: "node/2", name: "Alte Bar", address: null, website: null, templateId: "other" }], operator);
    const ids = Object.fromEntries((await pool.query("SELECT name, id FROM demo_prospects")).rows.map(r => [r.name, r.id]));
    expect(await sources(ids.Bosporus)).toMatchObject({ reward_title: "Döner aufs Haus" });
    expect(await sources(ids["Alte Bar"])).toMatchObject({ reward_title: null });
    await saveShops([{ osmId: "node/2", name: "Alte Bar", address: null, website: null, templateId: "other", rewardTitle: "Getränk aufs Haus" }], operator);
    expect(await sources(ids["Alte Bar"])).toMatchObject({ reward_title: "Getränk aufs Haus" });
    expect((await patch(ids.Bosporus, { rewardTitle: "Dürüm gratis" })).status).toBe(200);
    await saveShops([{ osmId: "node/1", name: "Bosporus", address: null, website: null, templateId: "pizzeria", rewardTitle: "Döner aufs Haus" }], operator);
    expect(await sources(ids.Bosporus)).toMatchObject({ reward_title: "Dürüm gratis" });
    // Emptied by the operator: the template's reward stays through the next import.
    expect((await patch(ids.Bosporus, { rewardTitle: "" })).status).toBe(200);
    await saveShops([{ osmId: "node/1", name: "Bosporus", address: null, website: null, templateId: "pizzeria", rewardTitle: "Döner aufs Haus" }], operator);
    expect(await sources(ids.Bosporus)).toMatchObject({ reward_title: null, template_id: "pizzeria" });
  });

  it("a name-only edit keeps the name through the next import; a new website queues the logo fetch again", async () => {
    await saveShops([{ osmId: "node/1", name: "Pizzeria Roma", address: "Markt 1", website: "https://roma.example/", templateId: "pizzeria" }], operator);
    const [{ id }] = (await pool.query("SELECT id FROM demo_prospects")).rows;
    expect((await patch(id, { name: "Roma am Markt" })).status).toBe(200);
    await saveShops([{ osmId: "node/1", name: "Pizzeria Roma", address: "Markt 2", website: "https://roma.example/", templateId: "pizzeria" }], operator);
    expect(await sources(id)).toMatchObject({ name: "Roma am Markt", source: "manual", template_id: "pizzeria", template_source: "osm" });

    await pool.query("UPDATE demo_prospects SET fetch_status = 'done' WHERE id = $1", [id]);
    expect((await patch(id, { rewardCost: 5 })).status).toBe(200);
    expect((await sources(id)).fetch_status).toBe("done");
    expect((await patch(id, { website: "https://roma-neu.example/" })).status).toBe(200);
    expect(await sources(id)).toMatchObject({ website: "https://roma-neu.example/", fetch_status: "pending" });
  });

  it("refuses bad input and changes nothing", async () => {
    const prospect = await addProspect(operator, { name: "Salon Aziz", city: "Kassel" });
    await addProspect(operator, { name: "Café Müller", city: "Kassel" });
    const before = await sources(prospect.id);
    for (const body of [{ name: "A" }, { templateId: "zoo" }, { brandColor: "red" }, { brandColor: "#12345" }, { rewardTitle: "x" }, { rewardCost: 0 }, { rewardCost: 1.5 }, { rewardCost: "abc" }, { rewardCost: 100_001 },
      { visitOn: "2026-02-30" }, { website: "ftp://salon.example" }, { website: "localhost" }, { website: "https://10.0.0.1/" }, { logoData: "data:image/png;base64,AAAA" }, { logoData: 5 }]) {
      const response = await patch(prospect.id, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    const clash = await patch(prospect.id, { name: "café müller" });
    expect(await clash.json()).toMatchObject({ error: "Dieses Geschäft steht schon in der Liste." });
    expect(await sources(prospect.id)).toEqual(before);
    expect((await patch(randomUUID(), { name: "Neu" })).status).toBe(404);
  });

  it("a logo from the camera is the operator's: the fetch keeps it, „Logo erneut abrufen“ replaces it", async () => {
    const prospect = await addProspect(operator, { name: "Salon Aziz", city: "Kassel" });
    const photo = (await sharp({ create: { width: 400, height: 300, channels: 3, background: "#2B4A66" } }).jpeg().toBuffer()).toString("base64");
    expect((await patch(prospect.id, { logoData: `data:image/jpeg;base64,${photo}`, website: "https://salon.example/" })).status).toBe(200);
    expect(await sources(prospect.id)).toMatchObject({ logo_source: "manual", has_logo: true, fetch_status: "pending" });
    expect(await fetchProspectLogo(prospect.id, offline)).toBe("skipped");
    expect(await sources(prospect.id)).toMatchObject({ logo_source: "manual", has_logo: true });
    expect(await updateProspect(operator, prospect.id, { refetch: true }, process.env, offline)).toMatchObject({ logoSource: null, fetchStatus: "failed" });
    expect(await sources(prospect.id)).toMatchObject({ has_logo: false });
  });

  it("GET and PATCH answer 404 to a non-operator, with the flag off and from another origin", async () => {
    const prospect = await addProspect(operator, { name: "Salon Aziz", city: "Kassel" });
    const both = async () => [(await get(prospect.id)).status, (await patch(prospect.id, { name: "Neu Name" })).status];
    session.userId = await user();
    expect(await both()).toEqual([404, 404]);
    session.userId = null;
    expect(await both()).toEqual([404, 404]);
    session.userId = operator;
    expect((await patchRoute(new Request(`${ORIGIN}/x`, { method: "PATCH", headers: { "Content-Type": "application/json", Origin: "https://elsewhere.test" }, body: "{}" }), { params: Promise.resolve({ id: prospect.id }) })).status).toBe(404);
    process.env.DEMO_PROSPECTS_ENABLED = "false";
    expect(await both()).toEqual([404, 404]);
    expect((await pool.query("SELECT name FROM demo_prospects")).rows).toEqual([{ name: "Salon Aziz" }]);
  });
});
