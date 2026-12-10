import { DomainError } from "@/lib/loyalty";
import { endedAccount } from "@/lib/programme-end";
import { getMerchantContext, setupDraft } from "@/lib/product";
import { respondError, sessionUser } from "@/lib/http";
import { selectedLocationFromRequest } from "@/lib/locations";
import { bookingStateAt } from "@/lib/booking/setup";
import { bookingAcceptance, signedUpOnline } from "@/lib/booking-avv";

const contracts = (accepted: Awaited<ReturnType<typeof bookingAcceptance>>, online: boolean) => ({ bookingContractsAcceptedAt: accepted?.acceptedAt ?? null, bookingContractsFassung: accepted ? { terms: accepted.terms, avv: accepted.avv } : null, bookingContractsAddendum: !online });
import { awaitsAbo, paymentIssue, setupAwaitsAbo } from "@/lib/billing";
import { plannedCancellationEnd } from "@/lib/contract-end";
import { surfaceHidden } from "@/lib/pilot-surfaces";
import { db } from "@/db";
import { experienceFlag } from "@/lib/experience-flags";

export async function GET(request: Request) {
  try {
    const user = await sessionUser(request);
    const publicBaseUrl = process.env.PUBLIC_BASE_URL;
    if (!publicBaseUrl || new URL(publicBaseUrl).origin !== publicBaseUrl) throw new Error("Public application origin is not configured");
    let context;
    try { context = await getMerchantContext(user.id, selectedLocationFromRequest(request, user.id)); }
    catch (error) {
      // A shop whose programme has ended can still log in: the owner area is then only the export (30 days).
      const ended = error instanceof DomainError && error.code === "PROGRAM_ENDED" ? await endedAccount(user.id) : null;
      if (!ended) throw error;
      const { tenantId, ...programEnded } = ended;
      return Response.json({ userId: user.id, tenantId, programEnded, publicBaseUrl }, { headers: { "Cache-Control": "no-store" } });
    }
    // No context: an identity-only account, or the owner of a shop the operator created, whose draft prefills the assistant.
    // The owner sees why the Tresenschild waits (founder, 2 Dec: no new cards before the Abo).
    // Before setup, whether the shop about to be created will wait (setup's last step says so, CTO 3 Dec).
    const waiting = context?.role === "owner" ? await awaitsAbo(db, context.tenantId) : context ? false : await setupAwaitsAbo(user.id);
    // The date a cancellation made now would record, so „Programm beenden“ names it from its first paint (Design FC1). Here,
    // not in the shared context: the till's routes read that context too and never need it.
    const cancellationPlannedEnd = context?.role === "owner" && context.programId && !context.cancellationEndDate && !surfaceHidden("cancellation") ? await plannedCancellationEnd(context.tenantId) : null;
    // An open payment, for the owner's notice on Übersicht only; staff never see billing.
    const paymentOpen = context?.role === "owner" ? await paymentIssue(db, context.tenantId) : null;
    return Response.json({ ...(context ? { ...context, ...await bookingStateAt(context), ...(context.role === "owner" ? contracts(await bookingAcceptance(context.tenantId), await signedUpOnline(context.tenantId)) : {}) } : { userId: user.id, tenantId: null, setupDraft: await setupDraft(user.id), setupHeadStart: experienceFlag("HEAD_START_ENABLED") }), publicBaseUrl, awaitsAbo: waiting, cancellationPlannedEnd, paymentOpen }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return respondError(error); }
}
