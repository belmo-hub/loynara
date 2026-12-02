import { demoProspectsEnabled } from "@/lib/demo-environment";
import { importStatus, queueImport } from "@/lib/demo-prospects";
import { requireSameOrigin, respondError, sessionUser } from "@/lib/http";
import { DomainError } from "@/lib/loyalty";

const notFound = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
const hidden = (error: unknown) => error instanceof DomainError && (error.code === "UNAUTHENTICATED" || error.code === "FORBIDDEN" || error.code === "INVALID_ORIGIN");

/** „Kassel laden“: the import's status, polled by the list while the worker runs it. Same gate as the list. */
export async function GET(request: Request) {
  try {
    if (!demoProspectsEnabled()) return notFound();
    const user = await sessionUser(request);
    return Response.json(await importStatus(user.id), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return hidden(error) ? notFound() : respondError(error);
  }
}

/** Queues the import; the demo worker runs it (OpenStreetMap, about a minute). */
export async function POST(request: Request) {
  try {
    if (!demoProspectsEnabled()) return notFound();
    requireSameOrigin(request);
    const user = await sessionUser(request);
    return Response.json(await queueImport(user.id), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return hidden(error) ? notFound() : respondError(error);
  }
}
