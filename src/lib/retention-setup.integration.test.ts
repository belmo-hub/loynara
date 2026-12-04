import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, pool } from "@/db";
import { programs, tenants } from "@/db/schema";
import { createMerchant } from "./product";

if (!process.env.DATABASE_URL?.endsWith("/looplocal_test")) throw new Error("Integration tests require looplocal_test");

const before = process.env.HEAD_START_ENABLED;
beforeEach(async () => {
  delete process.env.HEAD_START_ENABLED;
  await pool.query('TRUNCATE TABLE tenants, "user", rate_limits CASCADE');
});
afterEach(() => { if (before === undefined) delete process.env.HEAD_START_ENABLED; else process.env.HEAD_START_ENABLED = before; });
afterAll(async () => { await pool.end(); });

async function user() {
  const id = randomUUID();
  await pool.query('INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, false)', [id, "Synthetic owner", `${id}@example.test`]);
  return id;
}
type Extras = Parameters<typeof createMerchant>[0]["extras"];
const setup = async (extras?: Extras, programType: "stamp" | "points" = "stamp", rewardCost = programType === "stamp" ? 10 : 100) => createMerchant({ userId: await user(),
  businessName: `Synthetic Return Café ${randomUUID().replace(/\d/g, "").slice(0, 6)}`, city: "Kassel", country: "DE", timezone: "Europe/Berlin", locale: "de", currency: "EUR",
  programName: "Kaffeekarte", programType, rulesText: programType === "stamp" ? "Ein Stempel pro Kaffee." : "Ein Punkt pro Kaffee, bitte an der Kasse sagen.", rewardTitle: "Kaffee gratis", rewardCost, ...(extras ? { extras } : {}) });
const stored = async (programId: string) => (await db.select().from(programs).where(eq(programs.id, programId)))[0];
const shops = async () => (await db.select({ id: tenants.id }).from(tenants)).length;

// Sales review 3, founder's yes and the CTO's D1–D5 (3 Dec): setup proposes the extras; only what the owner sends is saved.
describe("the retention extras chosen in setup", () => {
  it("leaves every extra as today when the setup sends none", async () => {
    const p = await stored((await setup()).programId);
    expect(p).toMatchObject({ welcomeBonus: 0, welcomeBonusAt: "first_award", winbackEnabled: false, almostEnabled: false });
  });

  it("saves the accepted proposal with the programme: Startbonus with the first booking, win-back 30 days +1, the reminder", async () => {
    const p = await stored((await setup({ welcomeBonus: 1, winback: true, almost: true })).programId);
    expect(p).toMatchObject({ welcomeBonus: 1, welcomeBonusAt: "first_award", winbackEnabled: true, winbackDays: 30, winbackBonus: 1, almostEnabled: true });
  });

  it("keeps each extra the owner switched off", async () => {
    const p = await stored((await setup({ welcomeBonus: 0, winback: false, almost: false })).programId);
    expect(p).toMatchObject({ welcomeBonus: 0, winbackEnabled: false, almostEnabled: false });
  });

  it("gives a points programme its win-back bonus at the cap, a quarter of the reward", async () => {
    const p = await stored((await setup({ welcomeBonus: 10, winback: true, almost: true }, "points", 100)).programId);
    expect(p).toMatchObject({ welcomeBonus: 10, winbackEnabled: true, winbackBonus: 25 });
  });

  // Reviewer #406 N-1: a quarter of a large points reward is over what the win-back column takes (10 000).
  it("sets up a points shop with a large reward, the win-back bonus held at 10 000", async () => {
    for (const cost of [40_004, 100_000]) {
      const p = await stored((await setup({ welcomeBonus: 0, winback: false, almost: false }, "points", cost)).programId);
      expect(p).toMatchObject({ winbackEnabled: false, winbackBonus: 10_000 });
      const on = await stored((await setup({ welcomeBonus: 10, winback: true, almost: true }, "points", cost)).programId);
      expect(on).toMatchObject({ welcomeBonus: 10, winbackEnabled: true, winbackBonus: 10_000, almostEnabled: true });
    }
  });

  it("refuses a Startbonus over the programme's limit and creates no shop", async () => {
    await expect(setup({ welcomeBonus: 4, winback: false, almost: false })).rejects.toMatchObject({ code: "INVALID_WELCOME_BONUS" });
    await expect(setup({ welcomeBonus: 51, winback: false, almost: false }, "points")).rejects.toMatchObject({ code: "INVALID_WELCOME_BONUS" });
    expect(await shops()).toBe(0);
  });

  it("takes the Startbonus at sign-up only with the switch on, and only within a quarter of the reward", async () => {
    await expect(setup({ welcomeBonus: 1, welcomeBonusAt: "enrollment", winback: false, almost: false })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    process.env.HEAD_START_ENABLED = "true";
    await expect(setup({ welcomeBonus: 3, welcomeBonusAt: "enrollment", winback: false, almost: false })).rejects.toMatchObject({ code: "INVALID_HEAD_START" });
    expect(await shops()).toBe(0);
    const p = await stored((await setup({ welcomeBonus: 1, welcomeBonusAt: "enrollment", winback: true, almost: true })).programId);
    expect(p).toMatchObject({ welcomeBonus: 1, welcomeBonusAt: "enrollment" });
  });
});
