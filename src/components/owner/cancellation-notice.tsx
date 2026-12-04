"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ClientApiError, GERMAN_SERVER_TEXT, postJson } from "@/components/client-api";
import type { MeResponse } from "@/components/client-api";
import { cancellationTimeline, MIN_NOTICE_DAYS } from "@/lib/programme-end-date";
import { germanDate } from "@/lib/german-date";
import { useOwner } from "./owner-context";

/**
 * A requested or confirmed end date, on Übersicht, Geschäft and Abrechnung: the date, what works until then, and the next
 * step. Requested = provisional ("Voraussichtlich"), confirmed = the operator has set the date. Until the end everything
 * works, redemptions included. The link to „Programm beenden“ appears only where that page is offered (withheld on production).
 */
const DONE = "Kündigung zurückgenommen. Dein Programm läuft weiter.";

export function CancellationNotice({ me, now }: { me: MeResponse; now?: Date }) {
  const { locations, refresh } = useOwner();
  const [undo, setUndo] = useState<"idle" | "busy" | "failed" | "done">("idle");
  const [failure, setFailure] = useState("");
  // The undo's outcome stands in the notice's own status line and takes the focus (Design, 3 Dec), also once the notice is gone.
  const outcome = useRef<HTMLParagraphElement>(null);
  const gone = !me.cancellationEndDate;
  useEffect(() => { if (undo === "failed" || undo === "done") outcome.current?.focus(); }, [undo, gone]);
  if (!me.cancellationEndDate) return undo === "done" ? <section className="ow-card ow-next"><p ref={outcome} tabIndex={-1} role="status" className="ow-next-text">{DONE}</p></section> : null;
  const endDate = me.cancellationEndDate;
  const confirmed = me.cancellationConfirmed === true;
  const isOwner = me.role === "owner";
  const settings = isOwner && !(me.hiddenSurfaces ?? []).includes("cancellation");
  const { daysLeft, phase, exportUntil } = cancellationTimeline(endDate, now);
  const running = confirmed
    ? phase === "running" ? `Noch ${daysLeft} ${daysLeft === 1 ? "Tag" : "Tage"}. Bis dahin läuft alles normal: Deine Kunden sammeln weiter und lösen ihre Prämien ein.`
      : phase === "last-day" ? "Heute ist der letzte Tag. Bis Mitternacht läuft alles normal, auch das Einlösen von Prämien."
        : "Das Enddatum ist erreicht. Das Programm wird in Kürze beendet."
    // ENG-167: a cancellation binds from its arrival and is recorded confirmed, so the old past-due line („… bis wir das
    // Enddatum bestätigen“) can no longer arise; a date without a confirmation (only from before ENG-167) reads as pending.
    : "Wir bestätigen dir das genaue Enddatum per E-Mail. Bis dahin läuft alles normal, auch das Einlösen von Prämien.";
  async function withdraw() {
    setUndo("busy");
    try { await postJson("/api/merchant/program/cancel", { programSlug: me.programSlug, withdraw: true }); }
    // The server's own German line where it sends one (Marketing, 3 Dec); otherwise ours, which says the end date still stands.
    catch (cause) { setFailure(cause instanceof ClientApiError && cause.code && GERMAN_SERVER_TEXT.has(cause.code) ? cause.message : "Die Kündigung konnte nicht zurückgenommen werden. Versuche es noch einmal."); setUndo("failed"); return; }
    // The withdrawal stands even if the page cannot reload yet: the line says so either way.
    setUndo("done");
    await Promise.resolve(refresh()).catch(() => undefined);
  }
  return (
    <section className="ow-card ow-next" aria-labelledby="ow-ends-title" data-state={confirmed ? "confirmed" : "requested"}>
      <h2 id="ow-ends-title">Programm endet{locations.length > 1 ? ` · ${me.locationName}` : ""}</h2>
      <p className="ow-next-text">{confirmed ? `Dein Programm endet am ${germanDate(endDate)}.` : `Voraussichtlich bis zum ${germanDate(endDate)}.`}</p>
      <p className="ow-muted">{running}</p>
      {confirmed && <p className="ow-muted">{phase !== "past" && "Sag es deinen Kunden, damit sie ihre Prämien noch einlösen."}{isOwner && `${phase !== "past" ? " " : ""}Deine Daten kannst du bis zum ${germanDate(exportUntil)} herunterladen.`}</p>}
      {settings && phase !== "past" && <div className="ow-row">
        <Link className="ow-btn ow-btn--secondary" href="/merchant/settings/cancel">{confirmed ? "Text für deine Kunden" : "Kündigung ansehen"}</Link>
        {/* The end page's own action, here as well (sales review 14, Design 3 Dec): the same request, nothing else. */}
        <UndoCancellation busy={undo === "busy"} onConfirm={() => void withdraw()} />
      </div>}
      {/* Only with an outcome: an empty line would add a row to the notice's grid (Design, 3 Dec). */}
      {(undo === "failed" || undo === "done") && <p ref={outcome} tabIndex={-1} role="status" className={undo === "failed" ? "ow-error" : "ow-muted"}>{undo === "failed" ? failure : DONE}</p>}
    </section>
  );
}

/**
 * „Kündigung zurücknehmen“ with its in-place confirm (Design and Reviewer, 3 Dec): a slip would restart the notice and can
 * cost the shop a paid month. The button gives way to one sentence and „Ja, zurücknehmen“ / „Abbrechen“; „Abbrechen“ and
 * Escape bring the button back with the focus on it. Used in the end notice and on the end page alike.
 */
export function UndoCancellation({ onConfirm, busy, className = "ow-btn ow-btn--secondary" }: { onConfirm: () => void; busy: boolean; className?: string }) {
  const [asking, setAsking] = useState(false);
  const sentence = useRef<HTMLParagraphElement>(null), button = useRef<HTMLButtonElement>(null), returning = useRef(false);
  useEffect(() => {
    if (asking) sentence.current?.focus();
    else if (returning.current) { returning.current = false; button.current?.focus(); }
  }, [asking]);
  const cancel = () => { returning.current = true; setAsking(false); };
  if (!asking) return <button ref={button} type="button" className={className} onClick={() => setAsking(true)}>Kündigung zurücknehmen</button>;
  return (
    <div className="ow-undo-confirm" onKeyDown={event => { if (event.key === "Escape") cancel(); }}>
      <p ref={sentence} tabIndex={-1}>{`Dein Programm läuft dann ohne Enddatum weiter. Kündigst du später erneut, beginnt die Frist von ${MIN_NOTICE_DAYS} Tagen neu.`}</p>
      <div className="ow-row">
        <button type="button" className="ow-btn ow-btn--secondary" disabled={busy} aria-busy={busy} onClick={onConfirm}>Ja, zurücknehmen</button>
        <button type="button" className="ow-btn ow-btn--secondary" onClick={cancel}>Abbrechen</button>
      </div>
    </div>
  );
}

