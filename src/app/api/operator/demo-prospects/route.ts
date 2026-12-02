import { db } from "@/db";
import { demoProspectsEnabled } from "@/lib/demo-environment";
import { addProspect, listProspects } from "@/lib/demo-prospects";
import { jsonBody, requireSameOrigin, respondError, sessionUser } from "@/lib/http";
import { DomainError } from "@/lib/loyalty";
import { assertPlateOperator } from "@/lib/plates";
import { enforcePeerLimit, enforceRateLimit } from "@/lib/rate-limit";

const notFound = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
const hidden = (error: unknown) => error instanceof DomainError && (error.code === "UNAUTHENTICATED" || error.code === "FORBIDDEN" || error.code === "INVALID_ORIGIN");

/** The prospect list on /operator (demo prospects design). Same gate as the demo route; with the flag off it does not exist. */
export async function GET(request: Request) {
  try {
    if (!demoProspectsEnabled()) return notFound();
    const user = await sessionUser(request);
    return Response.json(await listProspects(user.id), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return hidden(error) ? notFound() : respondError(error);
  }
}

export async function POST(request: Request) {
  try {
    if (!demoProspectsEnabled()) return notFound();
    requireSameOrigin(request);
    await enforcePeerLimit(request, "operator_prospect_peer", 60, 15 * 60);
    const user = await sessionUser(request);
    // Before the limiter and the body: a non-operator learns nothing from a 400 or a 429.
    await db.transaction(tx => assertPlateOperator(tx, user.id, process.env));
    await enforceRateLimit({ scope: "operator_prospect_user", identity: user.id, max: 60, windowSeconds: 15 * 60 });
    const body = await jsonBody(request, 4_000) as Record<string, unknown>;
    if (!body || typeof body !== "object") throw new DomainError("INVALID_INPUT", "Bitte prüfe deine Eingaben und versuche es noch einmal.");
    return Response.json(await addProspect(user.id, body), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return hidden(error) ? notFound() : respondError(error);
  }
}
