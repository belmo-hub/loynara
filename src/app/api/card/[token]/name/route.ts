import { z } from "zod";
import { deleteFirstName, setFirstName, skipFirstName } from "@/lib/guest-name";
import { jsonBody, requireSameOrigin, respondError } from "@/lib/http";
import { enforcePeerLimit, enforceRateLimit } from "@/lib/rate-limit";

type Context = { params: Promise<{ token: string }> };
const privateHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const input = z.union([z.object({ firstName: z.string().max(200) }).strict(), z.object({ skip: z.literal(true) }).strict()]);

// Same scoping as the birthday: the private card link is the credential.
async function limited(request: Request, context: Context) {
  requireSameOrigin(request);
  await enforcePeerLimit(request, "card_name_peer", 60, 60 * 60);
  const { token } = await context.params;
  await enforceRateLimit({ scope: "card_name_token", identity: token, max: 30, windowSeconds: 60 * 60 });
  return token;
}

/** `{ firstName }` saves the name, `{ skip: true }` is „Später“. */
export async function POST(request: Request, context: Context) {
  try {
    const token = await limited(request, context);
    const body = input.parse(await jsonBody(request, 1000));
    return Response.json(await ("skip" in body ? skipFirstName(token) : setFirstName(token, body.firstName)), { headers: privateHeaders });
  } catch (error) { return respondError(error); }
}

export async function DELETE(request: Request, context: Context) {
  try { return Response.json(await deleteFirstName(await limited(request, context)), { headers: privateHeaders }); }
  catch (error) { return respondError(error); }
}
