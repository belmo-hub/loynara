import { and, asc, eq, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { demoProspectImports, demoProspects } from "@/db/schema";
import { logoColour, websiteLogo, type Transport } from "./demo-prospect-fetch";
import { fetchKasselShops, type OsmShop } from "./demo-prospect-osm";
import { demoEnvironment, demoProspectsEnabled } from "./demo-environment";
import { DomainError } from "./loyalty";
import { assertPlateOperator } from "./plates";
import { SHOP_TEMPLATES } from "./shop-templates";
import { logoBytes } from "./wallet/logo-process";

/**
 * Demo prospects (design 1 Dec 2026): the shops on the operator's visit list, each the saved inputs of „Demo starten“.
 * Demo environment with DEMO_PROSPECTS_ENABLED only; elsewhere every function refuses like a non-operator (404).
 */
type Env = Record<string, string | undefined>;

const DAY = 24 * 60 * 60_000;
const INVALID = (text: string) => new DomainError("INVALID_INPUT", text);
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GONE = () => new DomainError("NOT_FOUND", "Dieses Geschäft gibt es nicht mehr.");
/** A calendar day as the date input sends it; 2026-02-30 is not one. */
const isDay = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);

async function guard(actorUserId: string, env: Env) {
  if (!demoProspectsEnabled(env)) throw new DomainError("FORBIDDEN", "Die Interessenten gibt es nur in der Demo-Umgebung.");
  await db.transaction(tx => assertPlateOperator(tx, actorUserId, env));
}

const ROW = { id: demoProspects.id, name: demoProspects.name, city: demoProspects.city, address: demoProspects.address, templateId: demoProspects.templateId, visitOn: demoProspects.visitOn, logoSource: demoProspects.logoSource, brandColor: demoProspects.brandColor };

export async function listProspects(actorUserId: string, env: Env = process.env) {
  await guard(actorUserId, env);
  return db.select(ROW).from(demoProspects).orderBy(asc(demoProspects.name));
}

export async function addProspect(actorUserId: string, raw: { name?: unknown; city?: unknown; templateId?: unknown; visitOn?: unknown }, env: Env = process.env) {
  await guard(actorUserId, env);
  const name = text(raw.name), city = text(raw.city);
  if (name.length < 2 || name.length > 180) throw INVALID("Bitte gib den Namen des Geschäfts ein.");
  if (city.length < 2 || city.length > 120) throw INVALID("Bitte gib den Ort ein.");
  const templateId = raw.templateId === undefined || raw.templateId === "" ? null : raw.templateId;
  if (templateId !== null && !SHOP_TEMPLATES.some(t => t.id === templateId)) throw INVALID("Bitte wähle die Art des Geschäfts.");
  const visitOn = raw.visitOn === undefined || raw.visitOn === "" ? null : raw.visitOn;
  if (visitOn !== null && !isDay(visitOn)) throw INVALID("Bitte gib ein gültiges Datum ein.");
  const [row] = await db.insert(demoProspects).values({ name, city, createdBy: actorUserId, visitOn: visitOn as string | null, ...(templateId ? { templateId: templateId as string, templateSource: "manual" } : {}) })
    .onConflictDoNothing().returning(ROW);
  // The only unique key is lower(name), lower(city).
  if (!row) throw INVALID("Dieses Geschäft steht schon in der Liste.");
  return row;
}

/** The stored logo's PNG bytes for the list's thumbnail, or null. */
export async function prospectLogo(actorUserId: string, id: string, env: Env = process.env) {
  await guard(actorUserId, env);
  const [row] = UUID.test(id) ? await db.select({ logoData: demoProspects.logoData }).from(demoProspects).where(eq(demoProspects.id, id)) : [];
  return logoBytes(row?.logoData);
}

export async function deleteProspect(actorUserId: string, id: string, env: Env = process.env) {
  await guard(actorUserId, env);
  if (!UUID.test(id)) throw GONE();
  const gone = await db.delete(demoProspects).where(eq(demoProspects.id, id)).returning({ id: demoProspects.id });
  if (!gone.length) throw GONE();
}

/** The createDemo fields of one prospect; a null column leaves the template's default. */
export async function prospectDemoInput(actorUserId: string, id: unknown, env: Env = process.env) {
  await guard(actorUserId, env);
  const [row] = typeof id === "string" && UUID.test(id) ? await db.select().from(demoProspects).where(eq(demoProspects.id, id)) : [];
  if (!row) throw GONE();
  return { templateId: row.templateId, businessName: row.name, logoData: row.logoData ?? undefined, brandColor: row.brandColor ?? undefined, rewardTitle: row.rewardTitle ?? undefined, rewardCost: row.rewardCost ?? undefined };
}

/** Worker, daily, demo environment only: a prospect added more than 90 days ago is deleted, also with the flag off again. */
export async function deleteOldProspects(env: Env = process.env, now = new Date()) {
  if (!demoEnvironment(env)) return 0;
  return (await db.delete(demoProspects).where(lt(demoProspects.createdAt, new Date(now.getTime() - 90 * DAY))).returning({ id: demoProspects.id })).length;
}

/** „Kassel laden“ (scope change 1 Dec 2026): one import per city, run by the demo worker. */
export const IMPORT_CITY = "Kassel";
const STATUS = { status: demoProspectImports.status, loadedAt: demoProspectImports.loadedAt, loadedCount: demoProspectImports.loadedCount };

export async function importStatus(actorUserId: string, env: Env = process.env) {
  await guard(actorUserId, env);
  const [row] = await db.select(STATUS).from(demoProspectImports).where(eq(demoProspectImports.city, IMPORT_CITY));
  return row ?? null;
}

/** Queues the import; a second tap while one is queued or running changes nothing. */
export async function queueImport(actorUserId: string, env: Env = process.env) {
  await guard(actorUserId, env);
  await db.insert(demoProspectImports).values({ city: IMPORT_CITY, status: "queued", requestedBy: actorUserId })
    .onConflictDoUpdate({ target: demoProspectImports.city, set: { status: "queued", requestedBy: actorUserId, requestedAt: sql`now()` }, setWhere: sql`${demoProspectImports.status} NOT IN ('queued', 'running')` });
  return importStatus(actorUserId, env);
}

/** Worker, demo environment with the flag: claims the queued import (or one stuck running for 10 minutes) and runs it. */
export async function runQueuedImport(env: Env = process.env, fetchShops: () => Promise<OsmShop[]> = fetchKasselShops) {
  if (!demoProspectsEnabled(env)) return null;
  const imports = demoProspectImports;
  const [job] = await db.update(imports).set({ status: "running", startedAt: sql`now()` })
    .where(or(eq(imports.status, "queued"), and(eq(imports.status, "running"), lt(imports.startedAt, sql`now() - interval '10 minutes'`)))).returning();
  if (!job) return null;
  try {
    // Fetched in full before anything is written: a failed or partial answer leaves the list as it was.
    const count = await saveShops(await fetchShops(), job.requestedBy, job.city);
    await db.update(imports).set({ status: "done", loadedAt: sql`now()`, loadedCount: count, lastError: null }).where(eq(imports.city, job.city));
    return { status: "done" as const, count };
  } catch (error) {
    const reason = (error instanceof Error ? error.message : "error").slice(0, 200);
    await db.update(imports).set({ status: "failed", lastError: reason }).where(eq(imports.city, job.city));
    return { status: "failed" as const, reason };
  }
}

/**
 * Upsert by osm_id, in one transaction. Never overwrites the operator: a row with source 'manual' keeps its name,
 * address and website (only empty ones are filled), and a template chosen by hand stays. A manual row of the same
 * name is linked to the map instead of doubled; a second branch of the same name is skipped (one row per name and city).
 */
export async function saveShops(shops: readonly OsmShop[], createdBy: string, city = IMPORT_CITY) {
  return db.transaction(async tx => {
    const existing = await tx.select({ id: demoProspects.id, osmId: demoProspects.osmId, name: demoProspects.name, source: demoProspects.source, templateSource: demoProspects.templateSource, address: demoProspects.address, website: demoProspects.website })
      .from(demoProspects).where(sql`lower(${demoProspects.city}) = lower(${city})`);
    type Row = (typeof existing)[number];
    const byOsm = new Map(existing.filter(row => row.osmId).map(row => [row.osmId!, row]));
    const byName = new Map<string, Row>(existing.map(row => [row.name.toLowerCase(), row]));
    let count = 0;
    for (const shop of [...shops].sort((a, b) => a.osmId.localeCompare(b.osmId))) {
      const key = shop.name.toLowerCase(), named = byName.get(key);
      const row = byOsm.get(shop.osmId) ?? (named && !named.osmId ? named : undefined);
      if (!row) {
        if (named) continue;
        const [added] = await tx.insert(demoProspects).values({ name: shop.name, city, address: shop.address, website: shop.website, osmId: shop.osmId, source: "osm", templateId: shop.templateId, templateSource: "osm", createdBy })
          .onConflictDoNothing().returning({ id: demoProspects.id });
        if (!added) continue;
        const saved = { id: added.id, osmId: shop.osmId, name: shop.name, source: "osm", templateSource: "osm", address: shop.address, website: shop.website };
        byOsm.set(shop.osmId, saved); byName.set(key, saved); count++;
        continue;
      }
      const fromMap = row.source === "osm";
      const rename = fromMap && shop.name !== row.name && (!named || named === row);
      await tx.update(demoProspects).set({
        osmId: shop.osmId,
        ...(fromMap ? { address: shop.address, website: shop.website, ...(rename ? { name: shop.name } : {}) } : { address: row.address ?? shop.address, website: row.website ?? shop.website }),
        ...(row.templateSource === "default" || row.templateSource === "osm" ? { templateId: shop.templateId, templateSource: "osm" } : {}),
      }).where(eq(demoProspects.id, row.id));
      if (rename) { byName.delete(row.name.toLowerCase()); row.name = shop.name; byName.set(key, row); }
      byOsm.set(shop.osmId, row); count++;
    }
    return count;
  });
}

/**
 * PR B: logo and colour from the shop's own website, one prospect at a time. No website, or a logo set by hand:
 * 'skipped'. Page unreachable or refused: 'failed'. Page read: 'done', with or without a usable logo. A value
 * the operator set by hand is never overwritten (the *_source columns), also when the fetch runs again.
 */
export async function fetchProspectLogo(id: string, transport?: Transport) {
  const [row] = await db.select({ website: demoProspects.website, logoSource: demoProspects.logoSource, colorSource: demoProspects.colorSource }).from(demoProspects).where(eq(demoProspects.id, id));
  if (!row) return null;
  const set = async (values: Partial<typeof demoProspects.$inferInsert>) => { await db.update(demoProspects).set(values).where(eq(demoProspects.id, id)); return values.fetchStatus; };
  if (!row.website || row.logoSource === "manual") return set({ fetchStatus: "skipped" });
  let logo: string | null;
  try { logo = await websiteLogo(row.website, transport); } catch { return set({ fetchStatus: "failed" }); }
  const colour = logo && row.colorSource !== "manual" ? await logoColour(logo) : null;
  return set({ fetchStatus: "done", logoData: logo, logoSource: logo ? "website" : null, ...(row.colorSource === "manual" ? {} : { brandColor: colour, colorSource: colour ? "logo" : null }) });
}

/** Worker, demo environment with the flag: rows without a website are marked at once; then one prospect with a website. */
export async function fetchNextLogo(env: Env = process.env, transport?: Transport) {
  if (!demoProspectsEnabled(env)) return null;
  await db.update(demoProspects).set({ fetchStatus: "skipped" }).where(and(eq(demoProspects.fetchStatus, "pending"), sql`${demoProspects.website} IS NULL`));
  const [next] = await db.select({ id: demoProspects.id }).from(demoProspects).where(eq(demoProspects.fetchStatus, "pending")).orderBy(asc(demoProspects.visitOn), asc(demoProspects.createdAt)).limit(1);
  return next ? fetchProspectLogo(next.id, transport) : null;
}
