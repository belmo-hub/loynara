import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../../src/db/schema";
import { awardInTransaction } from "../../src/lib/loyalty";

/**
 * Puts a balance on a card before a spec opens it at the till: a synthetic seed entry, as scripts/seed.ts books, not a
 * counter booking, so the card does not open with „Schon gebucht“ (C-M1). Booked as the shop's owner at the card's
 * location, on a pool of its own: specs sharing a worker end the app's shared pool in their afterAll.
 */
export async function seedBalance(membershipId: string, quantity: number) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    const { rows: [row] } = await pool.query<{ user_id: string; location_id: string }>(`SELECT s.user_id, p.location_id FROM memberships m
      JOIN programs p ON p.tenant_id = m.tenant_id AND p.id = m.program_id
      JOIN staff_roles s ON s.tenant_id = m.tenant_id AND s.role = 'owner' AND s.active WHERE m.id = $1 LIMIT 1`, [membershipId]);
    return await drizzle({ client: pool, schema }).transaction(tx => awardInTransaction(tx, { userId: row.user_id, locationId: row.location_id, membershipId, quantity, idempotencyKey: randomUUID(), requestId: randomUUID(), source: "synthetic_seed", reason: "Synthetic spec balance" }));
  } finally {
    await pool.end();
  }
}
