import { APIError } from "better-auth/api";
import { auth } from "@/lib/auth";
import { jsonBody, requireSameOrigin, respondError } from "@/lib/http";
import { enforcePeerLimit } from "@/lib/rate-limit";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * C-M7: the account-confirmation link carries its token in the fragment (/confirm-account#token=…), out of every server and
 * proxy log; that page posts it here. Better Auth checks it in-process, as its GET /verify-email does for older links.
 */
export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    await enforcePeerLimit(request, "account_verify_peer", 30, 15 * 60);
    const { token } = await jsonBody(request, 4_000) as { token?: unknown };
    if (typeof token !== "string" || !token) return Response.json({ error: "INVALID_TOKEN" }, { status: 400, headers: NO_STORE });
    try { await auth.api.verifyEmail({ query: { token }, headers: request.headers }); }
    catch (error) {
      // A 5xx from Better Auth is not a verdict on the token: answered as a 500, so the page offers a retry (Design, #443).
      if (!(error instanceof APIError) || error.statusCode >= 500) throw error;
      const code = (error.body as { code?: unknown } | undefined)?.code;
      return Response.json({ error: typeof code === "string" ? code : "INVALID_TOKEN" }, { status: 400, headers: NO_STORE });
    }
    return Response.json({ verified: true }, { headers: NO_STORE });
  } catch (error) {
    return respondError(error);
  }
}
