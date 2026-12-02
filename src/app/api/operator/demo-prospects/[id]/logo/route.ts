import { demoProspectsEnabled } from "@/lib/demo-environment";
import { prospectLogo } from "@/lib/demo-prospects";
import { respondError, sessionUser } from "@/lib/http";
import { DomainError } from "@/lib/loyalty";

const notFound = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

/** A prospect's stored logo for the list's thumbnail (only the rows on screen load it). Same gate as the list. */
export async function GET(request: Request, ctx: RouteContext<"/api/operator/demo-prospects/[id]/logo">) {
  try {
    if (!demoProspectsEnabled()) return notFound();
    const user = await sessionUser(request);
    const png = await prospectLogo(user.id, (await ctx.params).id);
    if (!png) return notFound();
    return new Response(new Uint8Array(png), { headers: { "Content-Type": "image/png", "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff" } });
  } catch (error) {
    if (error instanceof DomainError && (error.code === "UNAUTHENTICATED" || error.code === "FORBIDDEN")) return notFound();
    return respondError(error);
  }
}
