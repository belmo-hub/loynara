import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { db, pool } from "@/db";
import { demoProspects, tenants } from "@/db/schema";
import { assertDisposableDatabase } from "./disposable-test-database";

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: async () => session.userId ? { user: { id: session.userId } } : null } } }));

import { activeDemo } from "./demo";
import { addProspect, deleteOldProspects } from "./demo-prospects";
import { POST as demoRoute } from "@/app/api/operator/demo/route";
import { GET as listRoute, POST as addRoute } from "@/app/api/operator/demo-prospects/route";
import { DELETE as deleteRoute } from "@/app/api/operator/demo-prospects/[id]/route";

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
  await pool.query('TRUNCATE TABLE tenants, "user", secure_tags, plate_link_events, demo_prospects, rate_limits CASCADE');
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
    expect(await (await list()).json()).toEqual([prospect]);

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
