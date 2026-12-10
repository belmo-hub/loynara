"use client";

import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { useParams } from "next/navigation";
import { useState } from "react";
import { postJson } from "@/components/client-api";
import { ErrorNotice, LoadingBlock, PageHead, BusyLabel } from "@/components/owner/owner-ui";
import { useLoad } from "@/components/owner/use-load";

type Handoff = { id: string; status: "pending" | "complete"; amountMinor: number; currency: "EUR" | "MAD" };

export default function BillingFixturePage() {
  const { id } = useParams<{ id: string }>();
  const [handoff, reload] = useLoad<Handoff>(`/api/merchant/billing/fixture/${encodeURIComponent(id)}`);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  async function complete() {
    setBusy(true); setError("");
    try { await postJson(`/api/merchant/billing/fixture/${encodeURIComponent(id)}/complete`, {}); setDone(true); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Testbuchung nicht möglich."); }
    finally { setBusy(false); }
  }
  const h = handoff.state === "ok" ? handoff.data : null;
  const amount = h ? new Intl.NumberFormat("de-DE", { style: "currency", currency: h.currency }).format(h.amountMinor / 100) : "";
  return (
    <div className="ow-page ow-column">
      <PageHead back={<Link href="/merchant/billing" className="ow-back"><ChevronLeft size={20} aria-hidden="true" />Abrechnung</Link>} title="Zahlungsübergabe prüfen" lead="Nur eine Vorschau. Es wird kein Geld bewegt." />
      {handoff.state === "loading" && <LoadingBlock rows={1} />}
      {handoff.state === "error" && <ErrorNotice message={handoff.message} onRetry={reload} />}
      {h && (
        <section className="ow-card ow-stack">
          <h2>{done ? "Lokale Testbuchung erfasst." : h.status === "complete" ? "Bereits als Test erfasst" : "Testbetrag bestätigen"}</h2>
          <p><strong>{amount}</strong> für eine Monatsperiode. Steuerberechnung, externe Zahlung und gültige Rechnung sind nicht Teil dieser Vorschau.</p>
          {error && <ErrorNotice message={error} />}
          <div className="ow-row">
            {h.status === "pending" && !done && <button type="button" className="ow-btn ow-btn--primary" disabled={busy} aria-busy={busy} onClick={() => void complete()}><BusyLabel busy={busy} label="Testbuchung bestätigen" busyLabel="Wird geprüft …" /></button>}
            <Link href="/merchant/billing" className="ow-btn ow-btn--secondary">Zur Abrechnung</Link>
          </div>
        </section>
      )}
    </div>
  );
}
