import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { locations, memberships, programs, tenants } from "@/db/schema";
import { validCardToken } from "./card-lifecycle";
import { cardQrSrc } from "./card-qr";
import { enforcePeerLimit, enforceRateLimit } from "./rate-limit";

/**
 * Web audit finding 1, option C (CTO, 22 Nov): the server names the card's QR, its largest element, in the first HTML
 * (a high-priority preload), so the image loads while the page's script and its read still run. B-M2 (audit 5 Dec): it
 * also gives the shop's name and colour, so a card whose read fails keeps the shop's frame. Only what the card read
 * itself exposes; balance, rewards, moment and Wallet stay with that read, which stays authoritative. Its own limits,
 * as strict as the card read's. Any refusal or failure, and an unknown, closed or reissued link, give null: the page
 * then renders exactly as before.
 */
export async function cardShell(token: string, request: Request): Promise<{ qr: string; shop: { name: string; brandColor: string } } | null> {
  try {
    if (!validCardToken(token)) return null;
    await enforcePeerLimit(request, "card_shell_peer", 240, 15 * 60);
    await enforceRateLimit({ scope: "card_shell_token", identity: token, max: 90, windowSeconds: 15 * 60 });
    const [row] = await db.select({ scanCode: memberships.scanCode, name: tenants.name, brandColor: locations.brandColor }).from(memberships)
      .innerJoin(programs, and(eq(programs.id, memberships.programId), eq(programs.tenantId, memberships.tenantId)))
      .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
      .innerJoin(locations, and(eq(locations.id, programs.locationId), eq(locations.tenantId, programs.tenantId)))
      .where(and(eq(memberships.cardToken, token), isNull(memberships.closedAt))).limit(1);
    return row ? { qr: cardQrSrc(row.scanCode), shop: { name: row.name, brandColor: row.brandColor } } : null;
  } catch { return null; }
}
