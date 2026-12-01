import { db } from "@/db";
import { demoProspectsEnabled } from "@/lib/demo-environment";
import { deleteProspect, getProspect, updateProspect } from "@/lib/demo-prospects";
import { jsonBody, requireSameOrigin, respondError, sessionUser } from "@/lib/http";
import { DomainError } from "@/lib/loyalty";
import { assertPlateOperator } from "@/lib/plates";
import { enforcePeerLimit, enforceRateLimit } from "@/lib/rate-limit";

const notFound = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
const hidden = (error: unknown) => error instanceof DomainError && (error.code === "UNAUTHENTICATED" || error.code === "FORBIDDEN" || error.code === "INVALID_ORIGIN");

/** One prospect for „Bearbeiten“. Same gate as the list. */
export async function GET(request: Request, ctx: RouteContext<"/api/operator/demo-prospects/[id]">) {
  try {
    if (!demoProspectsEnabled()) return notFound();
    const user = await sessionUser(request);
    return Response.json(await getProspect(user.id, (await ctx.params).id), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return hidden(error) ? notFound() : respondError(error);
  }
}

/** „Bearbeiten“: only the fields sent change, and they count as the operator's. The logo comes as a data URL. */
export async function PATCH(request: Request, ctx: RouteContext<"/api/operator/demo-prospects/[id]">) {
  try {
    if (!demoProspectsEnabled()) return notFound();
    requireSameOrigin(request);
    await enforcePeerLimit(request, "operator_prospect_peer", 60, 15 * 60);
    const user = await sessionUser(request);
    // Before the limiter and the body: a non-operator learns nothing from a 400 or a 429.
    await db.transaction(tx => assertPlateOperator(tx, user.id, process.env));
    await enforceRateLimit({ scope: "operator_prospect_user", identity: user.id, max: 60, windowSeconds: 15 * 60 });
    const body = await jsonBody(request) as Record<string, unknown>;
    if (!body || typeof body !== "object") throw new DomainError("INVALID_INPUT", "Bitte prüfe deine Eingaben und versuche es noch einmal.");
    return Response.json(await updateProspect(user.id, (await ctx.params).id, body), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return hidden(error) ? notFound() : respondError(error);
  }
}

/** „Löschen“ on a prospect: gone at once. Same gate as the list. */
export async function DELETE(request: Request, ctx: RouteContext<"/api/operator/demo-prospects/[id]">) {
  try {
    if (!demoProspectsEnabled()) return notFound();
    requireSameOrigin(request);
    await enforcePeerLimit(request, "operator_prospect_peer", 60, 15 * 60);
    const user = await sessionUser(request);
    // Before the limiter: a non-operator learns nothing from a 429.
    await db.transaction(tx => assertPlateOperator(tx, user.id, process.env));
    await enforceRateLimit({ scope: "operator_prospect_user", identity: user.id, max: 60, windowSeconds: 15 * 60 });
    await deleteProspect(user.id, (await ctx.params).id);
    return Response.json({ deleted: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return hidden(error) ? notFound() : respondError(error);
  }
}
