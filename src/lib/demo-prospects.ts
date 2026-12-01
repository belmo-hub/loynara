import { asc, eq, lt } from "drizzle-orm";
import { db } from "@/db";
import { demoProspects } from "@/db/schema";
import { demoEnvironment, demoProspectsEnabled } from "./demo-environment";
import { DomainError } from "./loyalty";
import { assertPlateOperator } from "./plates";
import { SHOP_TEMPLATES } from "./shop-templates";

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

export async function listProspects(actorUserId: string, env: Env = process.env) {
  await guard(actorUserId, env);
  return db.select({ id: demoProspects.id, name: demoProspects.name, city: demoProspects.city, templateId: demoProspects.templateId, visitOn: demoProspects.visitOn })
    .from(demoProspects).orderBy(asc(demoProspects.visitOn), asc(demoProspects.name));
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
    .onConflictDoNothing().returning({ id: demoProspects.id, name: demoProspects.name, city: demoProspects.city, templateId: demoProspects.templateId, visitOn: demoProspects.visitOn });
  // The only unique key is lower(name), lower(city).
  if (!row) throw INVALID("Dieses Geschäft steht schon in der Liste.");
  return row;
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
