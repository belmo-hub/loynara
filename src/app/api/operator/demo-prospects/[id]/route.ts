import { db } from "@/db";
import { demoProspectsEnabled } from "@/lib/demo-environment";
import { deleteProspect } from "@/lib/demo-prospects";
import { requireSameOrigin, respondError, sessionUser } from "@/lib/http";
import { DomainError } from "@/lib/loyalty";
import { assertPlateOperator } from "@/lib/plates";
import { enforcePeerLimit, enforceRateLimit } from "@/lib/rate-limit";

const notFound = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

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
    if (error instanceof DomainError && (error.code === "UNAUTHENTICATED" || error.code === "FORBIDDEN" || error.code === "INVALID_ORIGIN")) return notFound();
    return respondError(error);
  }
}
