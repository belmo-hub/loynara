"use client";

import Link from "next/link";
import type { MeResponse } from "@/components/client-api";
import { PAYMENT_OPEN } from "./billing-copy";
import { CancellationNotice } from "./cancellation-notice";
import { Notice } from "./owner-ui";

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

/**
 * Übersicht's notice: the programme's end, or else an open payment, for the owner only; the two never stack (Design 43b).
 * The payment state rides on /api/me, so Übersicht spends none of Abrechnung's billing read budget (CTO, 6 Dec).
 */
export function DashNotice({ me }: { me: MeResponse }) {
  const shows = me.role === "owner" && me.paymentOpen === true && !me.cancellationEndDate && !(me.hiddenSurfaces ?? []).includes("billing");
  return <>
    <CancellationNotice me={me} />
    {shows && <PaymentNotice link />}
  </>;
}
