"use client";

import Link from "next/link";
import type { MeResponse } from "@/components/client-api";
import { PAYMENT_OPEN, paymentOpen, type BillingOverview } from "./billing-copy";
import { CancellationNotice } from "./cancellation-notice";
import { Notice } from "./owner-ui";
import { useLoad } from "./use-load";

/**
 * A-M4: a failed or suspended payment, in Product's and Legal's words (decisions 39, 43a). Übersicht adds the way to
 * Abrechnung and no alert role: it would be read out on every visit, before the page name (Design, #444).
 */
export function PaymentNotice({ link = false }: { link?: boolean }) {
  return <Notice tone="warn" role={link ? undefined : "alert"} actions={link ? <Link className="ow-btn ow-btn--sm ow-btn--secondary" href="/merchant/billing">Zur Abrechnung</Link> : undefined}>
    {/* Two paragraphs 8 apart (Design, 7 Nov M4), not the notice's usual 4. */}
    <p><strong>{PAYMENT_OPEN[0]}</strong></p><p style={{ marginTop: "var(--space-2)" }}>{PAYMENT_OPEN[1]}</p>
  </Notice>;
}

/** Übersicht's notice: the programme's end, or else an open payment, for the owner only; the two never stack (Design 43b). */
export function DashNotice({ me }: { me: MeResponse }) {
  const asks = me.role === "owner" && !me.cancellationEndDate && !(me.hiddenSurfaces ?? []).includes("billing");
  const [billing] = useLoad<BillingOverview>(asks ? "/api/merchant/billing" : null);
  return <>
    <CancellationNotice me={me} />
    {asks && billing.state === "ok" && paymentOpen(billing.data) && <PaymentNotice link />}
  </>;
}
