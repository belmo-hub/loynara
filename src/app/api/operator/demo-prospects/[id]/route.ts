import { demoProspectsEnabled } from "@/lib/demo-environment";
import { deleteProspect } from "@/lib/demo-prospects";
import { requireSameOrigin, respondError, sessionUser } from "@/lib/http";
import { DomainError } from "@/lib/loyalty";

const notFound = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

/** „Löschen“ on a prospect: gone at once. Same gate as the list. */
export async function DELETE(request: Request, ctx: RouteContext<"/api/operator/demo-prospects/[id]">) {
  try {
    if (!demoProspectsEnabled()) return notFound();
    requireSameOrigin(request);
    const user = await sessionUser(request);
    await deleteProspect(user.id, (await ctx.params).id);
    return Response.json({ deleted: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof DomainError && (error.code === "UNAUTHENTICATED" || error.code === "FORBIDDEN" || error.code === "INVALID_ORIGIN")) return notFound();
    return respondError(error);
  }
}
