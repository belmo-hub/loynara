import { db } from "@/db";
import { jsonBody, requireSameOrigin, respondError, sessionUser } from "@/lib/http";
import { DomainError } from "@/lib/loyalty";
import { setGuestNamesEnabled } from "@/lib/operator";
import { assertPlateOperator } from "@/lib/plates";
import { enforcePeerLimit, enforceRateLimit } from "@/lib/rate-limit";

const notFound = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

/** Guest first names on or off for one shop on a paper contract (Legal, 10 Dec). Same gate as the booking route. */
export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    await enforcePeerLimit(request, "operator_guest_names_peer", 60, 15 * 60);
    const user = await sessionUser(request);
    // Before the limiter and the body: a non-operator learns nothing from a 400 or a 429.
    await db.transaction(tx => assertPlateOperator(tx, user.id, process.env));
    await enforceRateLimit({ scope: "operator_guest_names_user", identity: user.id, max: 60, windowSeconds: 15 * 60 });
    const body = await jsonBody(request, 500) as { tenantId?: unknown; enabled?: unknown };
    if (typeof body.tenantId !== "string" || typeof body.enabled !== "boolean") throw new DomainError("INVALID_INPUT", "Die Eingabe stimmt nicht.");
    return Response.json(await setGuestNamesEnabled({ actorUserId: user.id, env: process.env, tenantId: body.tenantId, enabled: body.enabled }), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof DomainError && (error.code === "UNAUTHENTICATED" || error.code === "FORBIDDEN" || error.code === "INVALID_ORIGIN")) return notFound();
    return respondError(error);
  }
}
