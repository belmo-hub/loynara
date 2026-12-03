"use client";

import { ScanLine, Users } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { postJson } from "@/components/client-api";
import { CopyLabel, useCopy } from "@/components/copy-text";
import { useDirtyGuard, useOwner } from "@/components/owner/owner-context";
import { inviteCreateMessage } from "@/components/owner/owner-errors";
import { PageTitle } from "@/components/owner/owner-rows";
import { ErrorNotice, Notice } from "@/components/owner/owner-ui";
import { Choices, FieldError } from "@/components/owner/question-form";
import { cashierHint, ROLE_HINT } from "@/components/owner/staff-data";
import { useLoad } from "@/components/owner/use-load";
import { useFormCheck } from "@/components/ui/form-check";
import { germanDate } from "@/lib/german-date";

type InviteResult = { id: string; token: string; expiresAt: string; email: string; role: "manager" | "cashier" };
const BACK = { href: "/merchant/staff", label: "Team" };

/** „Person einladen“ (ENG-122c, screen 16) as one question; the link shows once on this page afterwards and is never sent. */
export default function InvitePage() {
  const { me, locations } = useOwner();
  const owner = me?.role === "owner";
  const roles = [{ value: "cashier", label: "Kasse", sub: cashierHint(me?.programType, me?.earningMode), icon: ScanLine }, { value: "manager", label: "Leitung", sub: ROLE_HINT.manager, icon: Users }];
  const [staff] = useLoad<{ accountCreation?: "public" | "invite" | "operator" }>(owner ? "/api/staff" : null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"manager" | "cashier">("cashier");
  const [chosenLocation, setChosenLocation] = useState("");
  const draftRevision = useRef(0);
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState<InviteResult | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const fields = useFormCheck({ "st-email": "Bitte gib die E-Mail-Adresse der Person ein." });
  const { copied, copy: copyLink } = useCopy();
  useDirtyGuard("staff-invite", email.trim().length > 0);
  // The result replaces the form and its title takes the focus; „Weitere Person einladen“ brings the form back with the
  // focus in its first field (Design, 3 Dec).
  const page = useRef<HTMLDivElement>(null);
  const shown = invite !== null;
  const opened = useRef(false);
  useEffect(() => {
    if (!opened.current) { opened.current = true; return; }
    const target = shown ? page.current?.querySelector<HTMLElement>("h1") : page.current?.querySelector<HTMLElement>("#st-email");
    if (target && shown) target.tabIndex = -1;
    target?.focus();
  }, [shown]);
  if (!me) return null;
  // Heading and note: copy-rest R16 FINAL.
  // An owner of several locations picks where the access applies (fault 18); the active one is preselected.
  const locationId = chosenLocation || me.locationId;
  const locationName = locations.find(location => location.id === locationId)?.name ?? me.locationName;
  const head = <PageTitle back={BACK} title={invite ? "Einladungslink ist fertig" : "Wen lädst du ein?"} lead={invite ? undefined : `Zugriff gilt für ${locationName}.`} />;
  if (!owner) return <div className="ow-page">{head}<Notice>Nur die Inhaberin oder der Inhaber kann Teamzugänge verwalten.</Notice></div>;
  const inviteUrl = invite && me.publicBaseUrl ? new URL(`/invite/${encodeURIComponent(invite.token)}`, me.publicBaseUrl).toString() : "";

  async function create() {
    if (!locationId || busy) return;
    const submitted = { email: email.trim(), role, revision: draftRevision.current };
    setBusy(true); setError(""); setMessage(""); setInvite(null);
    try {
      setInvite(await postJson<InviteResult>("/api/staff/invite", { locationId, email: submitted.email, role: submitted.role }));
      if (draftRevision.current === submitted.revision) setEmail("");
    } catch (cause) { setError(inviteCreateMessage(cause, submitted.email)); }
    finally { setBusy(false); }
  }
  async function copy() {
    if (await copyLink(inviteUrl)) { setMessage("Link kopiert. Er wurde nicht versendet."); setError(""); }
    else setError("Kopieren nicht möglich. Bitte markiere den Link manuell.");
  }

  if (invite) return (
    <div ref={page} className="ow-page ow-qpage">
      {head}
      <div className="ow-q">
        <div className="ow-qpanel ow-stack">
          <p>Für {invite.email}. Schick ihn nur an diese Person, zum Beispiel per WhatsApp. Er gilt bis {germanDate(invite.expiresAt)}.</p>
          {staff.state === "ok" && <p className="ow-hint">{staff.data.accountCreation === "operator" ? "Konten werden derzeit vom Loynara-Betreiber angelegt. Die Person nimmt die Einladung an, sobald ihr Konto für genau diese Adresse besteht." : staff.data.accountCreation === "invite" ? "Die Person legt über den Link ihr eigenes Konto für genau diese Adresse an und ist danach sofort an der Kasse." : "Die Person kann über den Link ein Konto erstellen und die Einladung annehmen."}</p>}
          <code style={{ overflowWrap: "anywhere", fontSize: "var(--text-14)" }}>{inviteUrl}</code>
        </div>
        {error && <ErrorNotice message={error} />}
        <div className="ow-invite-actions">
          <button type="button" className="ow-btn ow-btn--primary" onClick={() => void copy()}><CopyLabel copied={copied} label="Link kopieren" /></button>
          <button type="button" className="ow-btn ow-btn--secondary" onClick={() => { setInvite(null); setMessage(""); setError(""); }}>Weitere Person einladen</button>
        </div>
        <p className="ow-hint" role="status">{message}</p>
      </div>
    </div>
  );

  return (
    <div ref={page} className="ow-page ow-qpage">
      {head}
      <form className="ow-q" noValidate onInput={fields.onInput} onSubmit={event => { event.preventDefault(); if (fields.check(event.currentTarget)) void create(); }}>
        <div className="ow-qpanel ow-field"><label htmlFor="st-email">E-Mail-Adresse</label><input id="st-email" {...fields.aria("st-email")} className="ow-input" type="email" value={email} onChange={event => { draftRevision.current++; setEmail(event.target.value); }} autoComplete="email" required placeholder="team@geschaeft.de" /><FieldError id="st-email-error">{fields.error("st-email") ?? ""}</FieldError></div>
        <h2 className="ow-qlabel">Rolle</h2>
        <Choices name="st-role" label="Rolle" options={roles} value={role} saved={role} onChange={value => { draftRevision.current++; setRole(value as "manager" | "cashier"); }} />
        {locations.length > 1 && <>
          <h2 className="ow-qlabel">Standort</h2>
          <Choices name="st-location" label="Standort" options={locations.map(location => ({ value: location.id, label: location.name, sub: "" }))} value={locationId} saved={locationId} onChange={value => { draftRevision.current++; setChosenLocation(value); }} />
        </>}
        <p className="ow-hint ow-qnote">Der Link wird nicht versendet. Du gibst ihn der Person selbst.</p>
        {error && <ErrorNotice message={error} />}
        <div className="ow-qsave"><button type="submit" className="ow-btn ow-btn--primary" disabled={busy} aria-busy={busy}>Einladungslink erstellen</button></div>
      </form>
    </div>
  );
}
