"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import QRCode from "qrcode";
import { ScanLine } from "lucide-react";
import { QrScanner } from "@/components/qr-scanner";
import { ClientApiError, postJson } from "@/components/client-api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { useFormCheck } from "@/components/ui/form-check";
import { TextField } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { Select } from "@/components/ui/select";
import { Sheet } from "@/components/ui/sheet";
import { earliestEndDate, END_DATE_TOO_EARLY } from "@/lib/operator-date";
import { OWNER_AVV } from "@/lib/owner-contract";
import { germanDate } from "@/lib/programme-end-date";
import { PLANS } from "@/lib/stripe-config";
import { money } from "@/components/owner/billing-copy";
import { plateLabelFromScan } from "./plate-scan";
import { bookingSwitch } from "./booking-switch";
import { copyText } from "@/components/copy-text";
import { Notice, OwnerDialog, OwnerIcon, nf } from "@/components/owner/owner-ui";
import { NumberCard } from "@/components/owner/owner-rows";
import { handTypedPoint, pickedPoint, pointRequest, ShopSearch, type ShopPlace } from "@/components/owner/shop-search";
import fieldStyles from "@/components/ui/field.module.css";
import { DemoMode, type DemoProspect, type DemoRunning, type ProspectImport } from "./demo-mode";

type Row = { bookingEnabled: boolean; guestNames: boolean; latitude: number | null; longitude: number | null; walletTemplate: { templateId: string; source: "table" | "env" } | null; googleClass: { status: string; lastError: string | null } | null; walletMessages: { messages: number; sent: number; removed: number; warn: boolean } | null; tenantId: string; tenant: string; weeklyReport: boolean; locationId: string; location: string; city: string; programId: string; programme: string; status: string; tapMode: string; cards: number; lastAward: Date | string | null; endDate: string | null; confirmed: boolean; requestedDays: number | null; cancellationHistory: { action: string; by: string; at: Date | string; oldEndDate: string | null; newEndDate: string | null }[] };
type Plate = { plateLabel: string | null; status: string; everTapped: boolean; code: "none" | "open" | "locked" | "used"; alertedAt: Date | string | null; programId: string | null; merchant: string | null; location: string | null; programme: string | null };
type Shop = { merchant: string; location: string; programme: string } | null;
type EndPreview = { result: string; end: string | null; endDate?: string };
type Preview = { result: string; plateLabel: string; from: Shop; to: Shop };
type TemplatePreview = { result: string; from: string | null; to: string; ready: boolean };
type Awaiting = { tenantId: string; tenant: string; location: string; city: string; inviteId: string; email: string; expiresAt: Date | string; status: "pending" | "accepted" | "revoked" | "expired" };
type Invitation = { tenant: string; email: string; link: string; qr: string; expiresAt: string };
const INVITE_STATUS = { pending: "Einladung offen", accepted: "Konto angelegt, Einrichtung offen", revoked: "Einladung widerrufen", expired: "Einladung abgelaufen" } as const;
type Billing = { tenantId: string; tenant: string; status: string; currency: string; started: boolean; cancelling: boolean; checkoutFirst: boolean; lastFreeDay: string | null; ownerName: string | null; ownerEmail: string | null; city: string | null };
type FreeMonth = { tenantId: string; shop: string; locations: string[]; lastFreeDay: string; sent: boolean };
type Contract = { tenantId: string; tenant: string; ownerEmail: string | null; acceptedAt: string; endDate: string | null; addresses: string[] };
type Numbers = { shops: number; live: number; freeMonth: number; paying: number; failed: number; open: number; ended: number; newThisWeek: number; monthlyMinor: number };
type Guarantee = { locationId: string; tenant: string; location: string; customers: number | null; outcome: string | null; credited: boolean; decidedAt: Date | string | null };

const shopText = (shop: Shop) => shop ? `${shop.merchant} · ${shop.location} · ${shop.programme}` : "frei";
// Each shop's rows on its clock (time-zone rule, 22 Nov); the console's rows carry no zone and every shop is German, so Berlin.
const date = (value: Date | string | null) => value ? new Date(value).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" }) : "noch keine";
const STEP: Record<string, string> = { request: "Kündigung angefragt", withdraw: "zurückgezogen", schedule: "Datum gesetzt", confirm: "bestätigt", end: "beendet" };
const when = (value: Date | string) => new Date(value).toLocaleString("de-DE", { timeZone: "Europe/Berlin", dateStyle: "short", timeStyle: "short" });
const GOOGLE_CLASS: Record<string, string> = { pending: "wird angelegt", under_review: "wird von Google geprüft", approved: "freigegeben", rejected: "von Google abgelehnt" };
// Tabular figures for the points only; addresses and postcodes keep their own spacing.
const FIGURES = { fontVariantNumeric: "tabular-nums" } as const;
// One precision on the coordinates sheet: five decimals, about a metre, like the field and its placeholder.
const point5 = (p: { latitude: number | null; longitude: number | null }) => `${p.latitude?.toFixed(5)}, ${p.longitude?.toFixed(5)}`;
const mapsUrl = (p: { latitude: number | null; longitude: number | null }) => `https://www.google.com/maps?q=${p.latitude},${p.longitude}`;
const templateText = (t: Row["walletTemplate"]) => t ? `${t.templateId} (${t.source === "table" ? "Datenbank" : "Umgebungsvariable"})` : "keine";
const STATUS: Record<string, string> = { unlinked: "frei", active: "verknüpft", revoked: "gesperrt", replaced: "ersetzt" };
const CODE = { none: "kein Code", open: "Code offen", locked: "Code offen, ein Konto gesperrt", used: "Code benutzt" } as const;

// „erreicht“: the location reached the start target, no credit. „nicht erreicht“: the month-2 credit is owed or issued.
const GUARANTEE_TEXT = (g: Guarantee) => g.outcome === "credit" ? (g.credited ? "Startgarantie nicht erreicht: Monat 2 kostenlos, Gutschrift erteilt" : "Startgarantie nicht erreicht: Gutschrift noch offen")
  : g.outcome === "reached" ? "Startgarantie erreicht" : g.outcome === "late" ? "Startgarantie zu spät entschieden, keine Gutschrift" : "Startgarantie entfällt (gekündigt, nicht bezahlt oder Vertrag nach Stichtag)";
const BILLING_STATUS: Record<string, string> = { manual_pending: "kein Abo", pending_checkout: "Checkout offen", active: "Abo aktiv", past_due: "Zahlung offen", suspended: "Abo ausgesetzt", cancelled: "Abo beendet" };

export function OperatorClient({ numbers, rows, plates, awaiting, billing, guarantees, freeMonths, contracts, demo, placeSearch = false }: { placeSearch?: boolean; numbers: Numbers; rows: Row[]; plates: Plate[]; awaiting: Awaiting[]; billing: Billing[]; guarantees: Guarantee[]; freeMonths: FreeMonth[]; contracts: Contract[]; demo?: { running: DemoRunning | null; prospects?: DemoProspect[]; prospectImport?: ProspectImport | null } }) {
  const router = useRouter();
  const [label, setLabel] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [scanning, setScanning] = useState(false);
  const [programId, setProgramId] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [prog, setProg] = useState<Row | null>(null);
  const [endDate, setEndDate] = useState("");
  const [endPreview, setEndPreview] = useState<EndPreview | null>(null);
  const [tplRow, setTplRow] = useState<Row | null>(null);
  const [templateId, setTemplateId] = useState("");
  const [tplPreview, setTplPreview] = useState<TemplatePreview | null>(null);
  const [pointRow, setPointRow] = useState<Row | null>(null);
  const [coordinates, setCoordinates] = useState("");
  const [place, setPlace] = useState<ShopPlace | null>(null); // the shop search's pick (ENG-331); typing a point by hand drops it
  const [pointPreview, setPointPreview] = useState<{ latitude: number; longitude: number; changed: boolean } | null>(null);
  const [shopError, setShopError] = useState("");
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [copied, setCopied] = useState("");
  const [revoking, setRevoking] = useState<Awaiting | null>(null);
  const [codes, setCodes] = useState<Array<{ plateLabel: string; code: string }> | null>(null);
  const plate = plates.find(p => p.plateLabel === label);
  const withoutCode = plates.filter(p => p.status === "unlinked" && p.code === "none").map(p => p.plateLabel!);
  // Only programmes a plate may be linked to (the server enforces the same rule).
  const linkable = rows.filter(r => r.status === "active" && r.tapMode === "staff_confirmed");

  function open(raw: string) {
    const found = plateLabelFromScan(raw);
    setScanning(false); setPreview(null); setProgramId(""); setTyped("");
    if (!found || !plates.some(p => p.plateLabel === found)) { setLabel(null); setError(found ? `Platte ${found} gibt es nicht.` : "Das ist kein Plattencode."); return; }
    setError(""); setLabel(found);
  }
  async function send(target: string | null, execute: boolean) {
    setBusy(true); setError("");
    try {
      const result = await postJson<Preview>("/api/operator/plate", { plateLabel: label, programId: target, execute });
      if (execute) { setLabel(null); setPreview(null); router.refresh(); } else setPreview(result);
    } catch (cause) { setError(cause instanceof ClientApiError ? cause.message : "Das hat nicht geklappt."); }
    finally { setBusy(false); }
  }
  async function sendEnd(execute: boolean) {
    if (endDate < earliestEndDate(new Date())) { setError(END_DATE_TOO_EARLY); return; }
    setBusy(true); setError("");
    try {
      const result = await postJson<EndPreview>("/api/operator/programme", { programId: prog!.programId, endDate, execute });
      if (execute) { setProg(null); setEndPreview(null); router.refresh(); } else setEndPreview(result);
    } catch (cause) { setError(cause instanceof ClientApiError ? cause.message : "Das hat nicht geklappt."); }
    finally { setBusy(false); }
  }
  async function sendTemplate(execute: boolean) {
    setBusy(true); setError("");
    try {
      const result = await postJson<TemplatePreview>("/api/operator/wallet-template", { tenantId: tplRow!.tenantId, locationId: tplRow!.locationId, templateId, execute });
      if (execute) { setTplRow(null); setTplPreview(null); router.refresh(); } else setTplPreview(result);
    } catch (cause) { setError(cause instanceof ClientApiError ? cause.message : "Das hat nicht geklappt."); }
    finally { setBusy(false); }
  }
  async function sendPoint(execute: boolean) {
    setBusy(true); setError("");
    try {
      const result = await postJson<NonNullable<typeof pointPreview>>("/api/operator/location-coordinates", pointRequest(pointRow!, coordinates, place, execute));
      if (execute) { closePoint(); router.refresh(); } else setPointPreview(result);
    } catch (cause) {
      if (!execute) setPointPreview(null); // a failed check shows only its error; a failed Speichern keeps the preview for a retry
      setError(cause instanceof ClientApiError ? cause.message : "Das hat nicht geklappt.");
    }
    finally { setBusy(false); }
  }
  const openPoint = (row: Row) => { setPointRow(row); setCoordinates(""); setPlace(null); setPointPreview(null); setError(""); };
  const closePoint = () => { setPointRow(null); setPointPreview(null); setError(""); };
  const openTemplate = (row: Row) => { setTplRow(row); setTemplateId(""); setTplPreview(null); setError(""); };
  const closeTemplate = () => { setTplRow(null); setTplPreview(null); setError(""); };
  const openEnd = (row: Row) => { setProg(row); setEndDate(row.endDate ?? ""); setEndPreview(null); setError(""); };
  const closeEnd = () => { setProg(null); setEndPreview(null); setError(""); };
  // Unconfirmed first (a request nobody has answered), then by end date.
  const cancellations = rows.filter(r => r.status === "active" && r.endDate).sort((a, b) => Number(a.confirmed) - Number(b.confirmed) || a.endDate!.localeCompare(b.endDate!));
  const endText = (r: Row) => r.endDate ? `${r.confirmed ? "bestätigt" : "vorläufig"} bis ${germanDate(r.endDate)}` : "keine Kündigung";
  const origin = (r: Row) => r.requestedDays !== null ? `angefragt vor ${r.requestedDays} ${r.requestedDays === 1 ? "Tag" : "Tagen"}` : "vom Operator geplant";
  const close = () => { setLabel(null); setPreview(null); setError(""); };
  // Go-live starts the paid contract's free first month (ENG-123): a second click confirms it.
  const [startFor, setStartFor] = useState<string | null>(null);
  // § 14 UStG: the invoice recipient's full name and address, recorded at go-live and sent to Stripe.
  const fields = useFormCheck();
  const [recipient, setRecipient] = useState({ name: "", line1: "", postalCode: "", city: "", email: "" });
  const openStart = (b: Billing) => { setStartFor(b.tenantId); setRecipient({ name: b.ownerName ?? "", line1: "", postalCode: "", city: b.city ?? "", email: b.ownerEmail ?? "" }); setError(""); };
  async function startBilling(tenantId: string) {
    setBusy(true); setError("");
    try { await postJson("/api/operator/billing-start", { tenantId, billing: recipient }); setStartFor(null); router.refresh(); }
    catch (cause) { setError(cause instanceof ClientApiError ? cause.message : "Das hat nicht geklappt."); }
    finally { setBusy(false); }
  }
  // § 2 (3): an owner who cancels in the free month owes nothing; the subscription must end before its first invoice.
  const [endFor, setEndFor] = useState<string | null>(null);
  async function endFreeMonth(tenantId: string) {
    setBusy(true); setError("");
    try { await postJson("/api/operator/billing-free-month-end", { tenantId }); setEndFor(null); router.refresh(); }
    catch (cause) { setError(cause instanceof ClientApiError ? cause.message : "Das hat nicht geklappt."); }
    finally { setBusy(false); }
  }
  const [bookingError, setBookingError] = useState<{ locationId: string; text: string } | null>(null);
  // A-H1: the box only asks; nothing changes until the dialog's „Einschalten“ or „Ausschalten“.
  const [bookingAsk, setBookingAsk] = useState<{ row: Row; enabled: boolean } | null>(null);
  const [askError, setAskError] = useState("");
  const closeAsk = () => { setBookingAsk(null); setAskError(""); };
  // Design r1: the dialog stays open, busy, until the answer, so focus returns to the box once it closes.
  async function setBooking(row: Row, enabled: boolean) {
    setBusy(true); setError(""); setBookingError(null); setAskError("");
    try {
      const { stripeSynced } = await postJson<{ stripeSynced: boolean }>("/api/operator/booking", { tenantId: row.tenantId, locationId: row.locationId, enabled });
      closeAsk();
      // CTO, 3 Dec: the switch stands, but the price change did not reach Stripe yet; the daily job retries.
      if (!stripeSynced) setBookingError({ locationId: row.locationId, text: "Stripe noch nicht aktualisiert, nächster Versuch morgen." });
      router.refresh();
    }
    catch (cause) {
      // Design r2: the AVV refusal belongs on this shop's row, in words, with where the owner accepts (A-H2).
      if (cause instanceof ClientApiError && cause.code === "AVV_NOT_ACCEPTED") { closeAsk(); setBookingError({ locationId: row.locationId, text: "Dieses Geschäft hat die Vertragsbedingungen und die Auftragsverarbeitung mit Termin + Treue noch nicht angenommen. Das Inhaberkonto nimmt sie unter Einstellungen › Geschäft › Verträge an. Online-Termine bleiben bis dahin aus." }); }
      else setAskError(cause instanceof ClientApiError ? cause.message : "Das hat nicht geklappt. Versuch es noch einmal.");
    }
    finally { setBusy(false); }
  }

  async function setGuestNames(row: Row, enabled: boolean) {
    setBusy(true); setError("");
    try { await postJson("/api/operator/guest-names", { tenantId: row.tenantId, enabled }); router.refresh(); }
    catch (cause) { setError(cause instanceof ClientApiError ? cause.message : "Das hat nicht geklappt."); }
    finally { setBusy(false); }
  }

  // Codes are shown once, for printing the box cards: the server keeps only their hashes.
  async function sendCodes(body: Record<string, unknown>) {
    setBusy(true); setError("");
    try {
      if (body.action === "issue") setCodes((await postJson<{ codes: Array<{ plateLabel: string; code: string }> }>("/api/operator/plate-codes", body)).codes);
      else await postJson("/api/operator/plate-codes", body);
      setLabel(null); router.refresh();
    } catch (cause) { setError(cause instanceof ClientApiError ? cause.message : "Das hat nicht geklappt."); }
    finally { setBusy(false); }
  }

  // The link is shown once, here: the server keeps only its hash.
  async function shop(body: Record<string, unknown>, tenant: string) {
    setBusy(true); setShopError(""); setCopied("");
    try {
      if (body.action === "revoke") await postJson("/api/operator/shop", body);
      else {
        const result = await postJson<{ link: string; email: string; expiresAt: string }>("/api/operator/shop", body);
        setInvitation({ tenant, email: result.email, link: result.link, expiresAt: result.expiresAt, qr: await QRCode.toDataURL(result.link, { margin: 1, width: 240, errorCorrectionLevel: "M" }) });
      }
      router.refresh();
      return true;
    } catch (cause) { setShopError(cause instanceof ClientApiError ? cause.message : "Das hat nicht geklappt."); return false; }
    finally { setBusy(false); }
  }
  async function createShop(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!fields.check(event.currentTarget)) return;
    const element = event.currentTarget, form = new FormData(element);
    const text = (key: string) => String(form.get(key) ?? "").trim();
    if (await shop({ action: "create", businessName: text("businessName"), ...(text("locationName") ? { locationName: text("locationName") } : {}), city: text("city"), country: text("country"), timezone: text("timezone"), ownerEmail: text("ownerEmail") }, text("businessName"))) element.reset();
  }

  const ask = bookingAsk ? bookingSwitch(bookingAsk.row, bookingAsk.enabled) : null;
  return <main className="ow-page" id="ow-main">
    <PageHeader title="Operator" description="Platten und Geschäfte. Nur für dich sichtbar." />
    {/* ENG-384: at a glance, how many shops there are and whether they pay. Demo shops and erased shops do not count. */}
    {/* The five states add up to the total; the figures after them are not parts of it (Design, #376). */}
    <NumberCard label="Zahlen" className="ow-numcard--wide" value={nf.format(numbers.shops)} unit={numbers.shops === 1 ? "Geschäft" : "Geschäfte"} facts={[
      ["noch kein Abo", nf.format(numbers.open)],
      ["im Gratismonat", nf.format(numbers.freeMonth)],
      ["zahlend", nf.format(numbers.paying)],
      ["Zahlung fehlgeschlagen oder ausgesetzt", nf.format(numbers.failed)],
      ["beendet", nf.format(numbers.ended)],
    ]}>
      <dl className="ow-numcard-facts">
        {([["mit laufendem Programm", nf.format(numbers.live)], ["neu in den letzten 7\u00a0Tagen", nf.format(numbers.newThisWeek)], ["pro Monat von zahlenden Geschäften", money(numbers.monthlyMinor, "EUR")]] as const)
          .map(([term, detail]) => <div key={term}><dt>{term}</dt><dd>{detail}</dd></div>)}
      </dl>
    </NumberCard>
    {error && !label ? <p role="alert">{error}</p> : null}
    {demo ? <DemoMode running={demo.running} prospects={demo.prospects} prospectImport={demo.prospectImport} /> : null}

    <Card as="section" aria-labelledby="op-new">
      <CardHeader id="op-new" title="Neues Geschäft" description="Legt Geschäft und Standort an und erstellt eine Einladung für die Inhaberin oder den Inhaber. Sie gilt 7 Tage und nur einmal. Das Passwort wählt die Person selbst." />
      <form onSubmit={createShop} onInput={fields.onInput} noValidate style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 8 }}>
        <TextField id="op-1" error={fields.error("op-1")} label="Geschäftsname" name="businessName" required minLength={2} maxLength={180} autoComplete="off" />
        <TextField id="op-2" error={fields.error("op-2")} label="Standort (optional)" name="locationName" minLength={2} maxLength={180} autoComplete="off" hint="Leer lassen: wie die Stadt." />
        <TextField id="op-3" error={fields.error("op-3")} label="Stadt" name="city" required minLength={2} maxLength={120} autoComplete="off" />
        <input type="hidden" name="country" value="DE" /><input type="hidden" name="timezone" value="Europe/Berlin" />
        <TextField id="op-4" error={fields.error("op-4")} label="E-Mail der Inhaberin oder des Inhabers" name="ownerEmail" type="email" required maxLength={320} autoComplete="off" hint="Die Einladung gilt nur für diese Adresse." />
        {shopError && !invitation ? <p role="alert">{shopError}</p> : null}
        <Button type="submit" block loading={busy}>Geschäft anlegen und einladen</Button>
      </form>
      {awaiting.length ? <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }} aria-label="Geschäfte ohne Programm">
        {awaiting.map(a => <li key={a.tenantId} style={{ display: "grid", gap: 4, paddingTop: 8, borderTop: "1px solid var(--color-line, currentColor)" }}>
          <span><strong>{a.tenant}</strong> · {a.location} ({a.city})</span>
          <span className="ow-muted" style={{ overflowWrap: "anywhere" }}>{INVITE_STATUS[a.status]} · {a.email}{a.status === "pending" ? ` · gültig bis ${date(a.expiresAt)}` : ""}</span>
          {a.status === "pending" ? <div><Button variant="quiet" onClick={() => setRevoking(a)}>Einladung widerrufen</Button></div>
            : a.status !== "accepted" ? <Button variant="secondary" block style={{ overflowWrap: "anywhere" }} loading={busy} onClick={() => void shop({ action: "reissue", tenantId: a.tenantId, ownerEmail: a.email }, a.tenant)}>Neue Einladung an {a.email}</Button> : null}
        </li>)}
      </ul> : null}
    </Card>

    {cancellations.length ? <Card as="section" aria-labelledby="op-cancel">
      <CardHeader id="op-cancel" title="Kündigungen" description="Vorläufige Termine zuerst. Ohne Bestätigung endet nichts." />
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
        {cancellations.map(r => <li key={r.programId} style={{ display: "grid", gap: 4 }}>
          <span><strong>{r.tenant}</strong> · {r.location} · {r.programme}</span>
          <span className="ow-muted">{origin(r)} · <Badge tone={r.confirmed ? "success" : "warning"}>{endText(r)}</Badge></span>
          <Button variant={r.confirmed ? "secondary" : "primary"} onClick={() => openEnd(r)}>{r.confirmed ? "Datum ändern" : "Datum bestätigen"}</Button>
        </li>)}
      </ul>
    </Card> : null}

    {guarantees.length ? <Card as="section" aria-labelledby="op-guarantee">
      <CardHeader id="op-guarantee" title="Startgarantie" description="Je Standort einmal entschieden, mit der Rechnung für Monat 2. Kund:innen = mit bestätigter Gutschrift im ersten Monat." />
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
        {guarantees.map(g => <li key={g.locationId} role={g.outcome === "credit" && !g.credited ? "alert" : "status"}><strong>{g.tenant}</strong> · {g.location} · <Badge tone={g.outcome === "credit" ? (g.credited ? "success" : "warning") : "neutral"}>{GUARANTEE_TEXT(g)}</Badge> · {g.customers} Kund:innen · entschieden am {date(g.decidedAt)}</li>)}
      </ul>
    </Card> : null}

    <Card as="section" aria-labelledby="op-billing">
      <CardHeader id="op-billing" title="Abrechnung" description={`Jedes Geschäft zahlt ${money(PLANS.list.priceMinor, "EUR")} je Standort und Monat, mit Termin + Treue ${money(PLANS.termin.priceMinor, "EUR")}. Neue Geschäfte, auch von dir angelegte, schließen das Abo vor dem Go-live im Inhaberbereich ab. Ältere Geschäfte: am Go-live-Tag die Abrechnung starten, ihr erster Monat ist kostenlos.`} />
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
        {billing.filter(b => b.currency === "EUR").map(b => <li key={b.tenantId} style={{ display: "grid", gap: 4 }}>
          <span><strong>{b.tenant}</strong> · <Badge tone={b.status === "active" ? "success" : "neutral"}>{BILLING_STATUS[b.status] ?? b.status}</Badge></span>
          {b.lastFreeDay ? <div style={{ display: "grid", gap: 4 }}><span className="ow-muted">Kostenlos bis {b.lastFreeDay}{b.cancelling ? " · gekündigt, keine Rechnung" : ""}</span>
            {b.status === "active" && !b.cancelling ? (endFor === b.tenantId
              ? <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}><Button variant="danger" loading={busy} onClick={() => void endFreeMonth(b.tenantId)}>Vertrag zum {b.lastFreeDay} beenden, ohne Rechnung</Button><Button variant="secondary" onClick={() => setEndFor(null)}>Zurück</Button></div>
              : <div><Button variant="quiet" onClick={() => setEndFor(b.tenantId)}>Gekündigt im kostenlosen Monat</Button></div>) : null}</div>
            : b.started ? null
              : b.checkoutFirst ? <span className="ow-muted">Abo noch nicht abgeschlossen: Der Inhaber schließt es vor dem Go-live im Inhaberbereich ab.</span>
              : startFor === b.tenantId
                ? <form style={{ display: "grid", gap: 8 }} onInput={fields.onInput} noValidate onSubmit={event => { event.preventDefault(); if (fields.check(event.currentTarget)) void startBilling(b.tenantId); }}>
                  <p className="ow-muted">Rechnungsempfänger (wie in der Pilotvereinbarung):</p>
                  <TextField id="op-5" error={fields.error("op-5")} label="Name" value={recipient.name} onChange={event => setRecipient(r => ({ ...r, name: event.target.value }))} required autoComplete="off" />
                  <TextField id="op-6" error={fields.error("op-6")} label="Straße und Hausnummer" value={recipient.line1} onChange={event => setRecipient(r => ({ ...r, line1: event.target.value }))} required autoComplete="off" />
                  <TextField id="op-7" error={fields.error("op-7")} label="Postleitzahl" value={recipient.postalCode} onChange={event => setRecipient(r => ({ ...r, postalCode: event.target.value }))} required inputMode="numeric" pattern="\d{5}" autoComplete="off" />
                  <TextField id="op-8" error={fields.error("op-8")} label="Ort" value={recipient.city} onChange={event => setRecipient(r => ({ ...r, city: event.target.value }))} required autoComplete="off" />
                  <TextField id="op-9" error={fields.error("op-9")} label="E-Mail für Rechnungen" type="email" value={recipient.email} onChange={event => setRecipient(r => ({ ...r, email: event.target.value }))} required autoComplete="off" />
                  {error ? <p role="alert">{error}</p> : null}
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}><Button type="submit" loading={busy}>Heute starten bestätigen</Button><Button type="button" variant="secondary" onClick={() => setStartFor(null)}>Zurück</Button></div>
                </form>
                : <div><Button variant="secondary" onClick={() => openStart(b)}>Abrechnung starten (Go-live)</Button></div>}
        </li>)}
      </ul>
    </Card>

    <Card as="section" aria-labelledby="op-contracts">
      <CardHeader id="op-contracts" title="Verträge" description="Jedes Geschäft, das den Vertrag online angenommen hat, für das Verzeichnis nach Art. 30 Abs. 2 DSGVO. Nur Lesen." />
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
        {contracts.map(c => <li key={c.tenantId} style={{ display: "grid", gap: 4, paddingTop: 8, borderTop: "1px solid var(--color-line, currentColor)" }}>
          <strong>{c.tenant}</strong>
          <span className="ow-muted" style={{ overflowWrap: "anywhere" }}>{c.ownerEmail ?? "keine E-Mail"}</span>
          {c.addresses.map((a, i) => <span key={i} className="ow-muted">{a}</span>)}
          <span className="ow-muted">Vertrag seit {new Date(c.acceptedAt).toLocaleString("de-DE", { timeZone: "Europe/Berlin", dateStyle: "medium", timeStyle: "short" })} · {c.endDate ? `Vertrag bis ${germanDate(c.endDate)}` : <span style={{ whiteSpace: "nowrap" }}>kein Vertragsende</span>}</span>
        </li>)}
        {contracts.length === 0 ? <li className="ow-muted">Noch kein Geschäft hat den Vertrag online angenommen.</li> : null}
      </ul>
    </Card>

    {freeMonths.length ? <Card as="section" aria-labelledby="op-free-month">
      <CardHeader id="op-free-month" title="Kostenloser Monat endet bald" description="Die Erinnerung geht 7 Tage vorher per E-Mail raus. Steht hier „nicht gesendet“, bitte selbst von support@ schicken." />
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
        {freeMonths.map(f => <li key={f.tenantId} role={f.sent ? "status" : "alert"}><strong>{f.shop}</strong> · {f.locations.join(", ")} · letzter freier Tag {f.lastFreeDay} · <Badge tone={f.sent ? "success" : "warning"}>{f.sent ? "Erinnerung gesendet" : "nicht gesendet"}</Badge></li>)}
      </ul>
    </Card> : null}

    <Card as="section" aria-labelledby="op-plates">
      <CardHeader id="op-plates" title="Platten" action={<Button icon={<ScanLine size={20} />} onClick={() => setScanning(s => !s)}>Platte scannen</Button>} />
      {withoutCode.length ? <Button variant="secondary" block loading={busy} onClick={() => void sendCodes({ action: "issue", plateLabels: withoutCode })}>Aktivierungscodes für {withoutCode.length} freie {withoutCode.length === 1 ? "Platte" : "Platten"} erzeugen</Button> : null}
      {scanning ? <QrScanner onDetected={open} onClose={() => setScanning(false)} /> : null}
      <form noValidate onSubmit={event => { event.preventDefault(); open(typed); }} style={{ display: "flex", gap: 8, alignItems: "end" }}>
        <TextField label="Plattenname" placeholder="P-007" value={typed} onChange={event => setTyped(event.target.value)} autoCapitalize="characters" autoComplete="off" style={{ flex: 1 }} />
        <Button type="submit" variant="secondary">Öffnen</Button>
      </form>
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
        {plates.map(p => <li key={p.plateLabel}>
          <button type="button" onClick={() => open(p.plateLabel!)} style={{ width: "100%", minHeight: 56, textAlign: "left", display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 8, alignItems: "center", padding: "8px 12px", background: "transparent", border: "1px solid var(--color-line, currentColor)", borderRadius: "var(--radius-md)", color: "inherit", font: "inherit" }}>
            <span style={{ minWidth: 0 }}><strong style={{ whiteSpace: "nowrap" }}>{p.plateLabel}</strong><br /><span className="ow-muted">{p.programId ? shopText({ merchant: p.merchant!, location: p.location!, programme: p.programme! }) : "frei"}</span></span>
            <span style={{ display: "flex", gap: 4, flexWrap: "wrap", justifyContent: "flex-end" }}>
              <Badge tone={p.status === "active" ? "success" : "neutral"}>{STATUS[p.status] ?? p.status}</Badge>
              <Badge>{p.everTapped ? "getippt" : "nie getippt"}</Badge>
              {p.status === "unlinked" || p.code !== "none" ? <Badge tone={p.code === "locked" ? "warning" : "neutral"}>{CODE[p.code]}</Badge> : null}
              {p.alertedAt ? <Badge tone="warning">viele Versuche am {date(p.alertedAt)}</Badge> : null}
            </span>
          </button>
        </li>)}
        {plates.length === 0 ? <li className="ow-muted">Noch keine Platten.</li> : null}
      </ul>
    </Card>

    <Card as="section" aria-labelledby="op-shops">
      <CardHeader id="op-shops" title="Geschäfte" description="Koordinaten je Standort für den Wallet-Hinweis in der Nähe. Sonst nur Lesen." />
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
        {rows.map((r, index) => <li key={r.programId} style={{ padding: "8px 0", borderTop: "1px solid var(--color-line, currentColor)" }}>
          <strong>{r.tenant}</strong> · {r.location} ({r.city})<br />
          <span className="ow-muted">{r.programme} · {r.status === "active" ? "aktiv" : "archiviert"} · {r.cards} Karten · letzte Gutschrift: {date(r.lastAward)} · Wochenbericht {r.weeklyReport ? "an" : "aus"}{r.endDate ? ` · Kündigung ${origin(r)}, ${endText(r)}` : ""}</span>
          {r.googleClass ? <><br /><span className={r.googleClass.status === "rejected" || r.googleClass.lastError ? undefined : "ow-muted"} role={r.googleClass.status === "rejected" || r.googleClass.lastError ? "alert" : undefined}>Google-Wallet-Klasse: {GOOGLE_CLASS[r.googleClass.status] ?? r.googleClass.status}{r.googleClass.lastError ? ` (letzter Versuch fehlgeschlagen: ${r.googleClass.lastError})` : ""}</span></> : null}
          {r.walletMessages ? <><br /><span className={r.walletMessages.warn ? undefined : "ow-muted"} role={r.walletMessages.warn ? "alert" : undefined}>Wallet-Nachrichten (30 Tage): {r.walletMessages.messages} gesendet an {r.walletMessages.sent} Karten · Karten entfernt innerhalb von 48 Stunden (nur Apple Wallet): {r.walletMessages.removed}{r.walletMessages.warn ? " · Warnung: mehr Karten entfernt als erwartet" : ""}</span></> : null}
          {r.cancellationHistory.length ? <details><summary className="ow-muted">Kündigungsverlauf ({r.cancellationHistory.length})</summary>
            <ol className="ow-muted">{r.cancellationHistory.map((e, i) => <li key={i}>{when(e.at)} · {e.by}: {STEP[e.action] ?? e.action} · {e.oldEndDate ? germanDate(e.oldEndDate) : "kein Datum"} → {e.newEndDate ? germanDate(e.newEndDate) : "kein Datum"}</li>)}</ol>
          </details> : null}
          <Checkbox checked={r.bookingEnabled} disabled={busy} onChange={event => setBookingAsk({ row: r, enabled: event.target.checked })}>Termin + Treue (Online-Buchung für {r.location})</Checkbox>
          {/* Legal § 8 (3 Dec): § 3 (5) keeps Termin + Treue to the end of the month the shop paid the Termin + Treue price for. */}
          {r.bookingEnabled && <p className="ow-muted">Erst zum Ende des Abrechnungszeitraums ausschalten (Vertragsbedingungen § 3 Abs. 5).</p>}
          {bookingError?.locationId === r.locationId && <p role="alert">{bookingError.text}</p>}
          {/* Guest first names are per shop (Legal, 10 Dec): only its first row carries the switch; never a name here (condition 3). */}
          {rows.findIndex(other => other.tenantId === r.tenantId) === index ? <>
            <Checkbox checked={r.guestNames} disabled={busy} onChange={event => void setGuestNames(r, event.target.checked)}>Vornamen der Gäste (Papiervertrag)</Checkbox>
            <p className="ow-muted">Nur einschalten, wenn das Geschäft einen Vertrag zur Auftragsverarbeitung angenommen hat, der den Vornamen der Kundschaft nennt: online ab der Fassung vom {OWNER_AVV.stand}, auf Papier laut Vertragsregister. Ausschalten löscht die gespeicherten Vornamen.</p>
          </> : null}
          {/* H0: the row's text actions in one stack, 12 under the block above (the hint, or the checkbox's 44 box when no hint shows), 24 between them; „Keine Koordinaten“ 12 above its action. */}
          {r.status === "active" || rows.findIndex(other => other.locationId === r.locationId) === index ? <div style={{ display: "grid", justifyItems: "start", rowGap: "var(--space-6)", marginTop: "var(--space-3)" }}>
            {r.status === "active" ? <Button variant="quiet" onClick={() => openEnd(r)}>{r.endDate ? "Enddatum ändern" : "Enddatum setzen"}</Button> : null}
            {/* Rows are per programme, the point per location: only its first row carries it. */}
            {rows.findIndex(other => other.locationId === r.locationId) === index ? <div style={{ display: "grid", justifyItems: "start", rowGap: r.latitude !== null ? "var(--space-6)" : "var(--space-3)" }}>
              {r.latitude !== null ? <a className="ow-link ow-link--block" href={mapsUrl(r)} target="_blank" rel="noopener noreferrer">{r.latitude}, {r.longitude}</a> : <span className="ow-muted">Keine Koordinaten</span>}
              <Button variant="quiet" onClick={() => openPoint(r)}>{r.latitude !== null ? "Koordinaten ändern" : "Koordinaten setzen"}</Button>
            </div> : null}
          </div> : null}
        </li>)}
      </ul>
    </Card>

    {bookingAsk && ask ? <OwnerDialog title={ask.title} onClose={() => { if (!busy) closeAsk(); }} tone={bookingAsk.enabled ? "default" : "danger"}
      actions={<><button type="button" className="ow-btn ow-btn--secondary" onClick={closeAsk} disabled={busy} data-autofocus>Abbrechen</button><button type="button" className={`ow-btn ow-btn--${bookingAsk.enabled ? "primary" : "danger"}`} onClick={() => void setBooking(bookingAsk.row, bookingAsk.enabled)} disabled={busy} aria-busy={busy}>{ask.confirm}</button></>}>
      {ask.lead ? <p><strong>{ask.lead}</strong></p> : null}
      {ask.lines.map(line => <p key={line}>{line}</p>)}
      {askError ? <Notice tone="danger" role="alert">{askError}</Notice> : null}
    </OwnerDialog> : null}

    <Sheet open={!!revoking} onClose={() => setRevoking(null)} title="Einladung widerrufen?"
      footer={revoking ? <><Button variant="secondary" onClick={() => setRevoking(null)}>Abbrechen</Button><Button variant="danger" loading={busy} onClick={() => void shop({ action: "revoke", inviteId: revoking.inviteId }, revoking.tenant).then(() => setRevoking(null))}>Widerrufen</Button></> : null}>
      {revoking ? <p>Der Link für <strong>{revoking.email}</strong> ({revoking.tenant}) funktioniert danach nicht mehr. Du kannst eine neue Einladung schicken.</p> : null}
    </Sheet>

    <Sheet open={!!invitation} onClose={() => setInvitation(null)} title="Einladung">
      {invitation ? <div style={{ display: "grid", gap: 12 }}>
        <p><strong>{invitation.tenant}</strong> · für {invitation.email} · gültig bis {date(invitation.expiresAt)}</p>
        <Image unoptimized src={invitation.qr} alt={`QR-Code der Einladung für ${invitation.tenant}`} width={240} height={240} style={{ justifySelf: "center" }} />
        <p style={{ wordBreak: "break-all" }}>{invitation.link}</p>
        <Button variant="secondary" onClick={() => { void copyText(invitation.link).then(ok => setCopied(ok ? "Link kopiert." : "Kopieren nicht möglich.")); }}>Link kopieren</Button>
        {copied ? <p role="status">{copied}</p> : null}
        <p className="ow-muted">Der Link wird nur jetzt angezeigt. Geht er verloren: widerrufen und neu einladen.</p>
      </div> : null}
    </Sheet>

    <Sheet open={!!codes} onClose={() => setCodes(null)} title="Aktivierungscodes">
      {codes ? <div style={{ display: "grid", gap: 12 }}>
        <p className="ow-muted">Nur jetzt sichtbar. Auf die Karten für die Boxen drucken; verloren: neuen Code erzeugen.</p>
        <table><thead><tr><th scope="col" style={{ textAlign: "left" }}>Platte</th><th scope="col" style={{ textAlign: "left" }}>Code</th></tr></thead>
          <tbody>{codes.map(c => <tr key={c.plateLabel}><td>{c.plateLabel}</td><td style={{ fontFamily: "ui-monospace, monospace", letterSpacing: ".05em" }}>{c.code}</td></tr>)}</tbody></table>
        <Button variant="secondary" onClick={() => window.print()}>Drucken</Button>
      </div> : null}
    </Sheet>

    <Sheet open={!!prog} onClose={closeEnd} title="Enddatum">
      {prog ? <div style={{ display: "grid", gap: 12 }}>
        <p><strong>{prog.tenant}</strong> · {prog.location} · {prog.programme}</p>
        <p>Jetzt: <strong>{endText(prog)}</strong></p>
        <TextField label="Letzter Tag" type="date" min={earliestEndDate(new Date())} value={endDate} onChange={event => { setEndDate(event.target.value); setEndPreview(null); }} />
        {endPreview ? <p role="status">Von <strong>{endText(prog)}</strong> zu <strong>bestätigt bis {germanDate(endPreview.endDate ?? endDate)}</strong></p> : null}
        {error ? <p role="alert">{error}</p> : null}
        {endPreview ? <Button loading={busy} onClick={() => sendEnd(true)}>Bestätigen</Button>
          : <Button loading={busy} disabled={!endDate} onClick={() => sendEnd(false)}>Prüfen</Button>}
      </div> : null}
    </Sheet>

    <Sheet open={!!pointRow} onClose={closePoint} title="Koordinaten" keepHeight>
      {pointRow ? <div style={{ display: "grid", gap: 12 }}>
        <p><strong>{pointRow.tenant}</strong> · {pointRow.location} ({pointRow.city})</p>
        {pointRow.latitude !== null ? <p>Jetzt: <strong style={FIGURES}>{point5(pointRow)}</strong></p> : null}
        {placeSearch ? <div style={{ paddingBottom: 8 }}><ShopSearch label="Geschäft suchen" pickedLabel="Gewählter Ort" fallback="Gib die Koordinaten unten ein." inputClassName={fieldStyles.input} value={place} onChange={picked => { const next = pickedPoint(picked); setPlace(next.place); setCoordinates(next.coordinates); setPointPreview(null); setError(""); }} /></div> : null}
        {/* While a pick stands the point is Google's: shown as text, no input, and „Ändern“ above is the way out (Design, ENG-331). */}
        {place ? <div className={fieldStyles.field}>
          <span className={fieldStyles.label}>Koordinaten</span>
          <p style={{ margin: 0, ...FIGURES }}>{coordinates}</p>
          <p className={fieldStyles.hint}>Der Punkt kommt aus der Suche. Loynara frischt ihn regelmäßig bei Google auf.</p>
          {error ? <p className={fieldStyles.error} aria-live="polite"><span className="ow-qerror"><OwnerIcon name="alert" size={20} />{error}</span></p> : null}
        </div> : <TextField label="Koordinaten" hint="Nimm nur Werte, die das Geschäft nennt oder die du vor Ort misst. Kopier sie nie aus Google Maps." placeholder="z. B. 51.31270, 9.47970" error={error ? <span className="ow-qerror"><OwnerIcon name="alert" size={20} />{error}</span> : undefined} readOnly={busy} style={FIGURES} value={coordinates} onChange={event => { const next = handTypedPoint(event.target.value); setPlace(next.place); setCoordinates(next.coordinates); setPointPreview(null); setError(""); }} autoComplete="off" spellCheck={false} />}
        {pointPreview ? <p role="status"><a className="ow-link" style={FIGURES} href={mapsUrl(pointPreview)} target="_blank" rel="noopener noreferrer">{point5(pointPreview)} in Google Maps prüfen</a>{pointPreview.changed ? "" : " (keine Änderung)"}</p> : null}
        {pointPreview?.changed
          ? <Button loading={busy} onClick={() => sendPoint(true)}>Speichern</Button>
          : <Button loading={busy} disabled={!coordinates.trim()} onClick={() => sendPoint(false)}>Prüfen</Button>}
      </div> : null}
    </Sheet>

    <Sheet open={!!tplRow} onClose={closeTemplate} title="Apple-Wallet-Vorlage">
      {tplRow ? <div style={{ display: "grid", gap: 12 }}>
        <p><strong>{tplRow.tenant}</strong> · {tplRow.location}</p>
        <p>Jetzt: <strong>{templateText(tplRow.walletTemplate)}</strong></p>
        <TextField label="Vorlagen-ID aus PassFast (veröffentlicht)" placeholder="00000000-0000-4000-8000-000000000000" value={templateId} onChange={event => { setTemplateId(event.target.value); setTplPreview(null); }} autoComplete="off" spellCheck={false} />
        {tplRow.walletTemplate ? <p className="ow-muted">Wallet-Karten, die mit der alten Vorlage ausgestellt wurden, bekommen nach der Änderung keine Aktualisierung mehr (Stempel, Prämien, Nachrichten). Das ist wie bisher bei einer Änderung in Railway.</p> : null}
        {tplPreview ? <p role="status">Von <strong>{tplPreview.from ?? "keine"}</strong> zu <strong>{tplPreview.to}</strong>{tplPreview.result === "unchanged" ? " (keine Änderung)" : ""} · Apple Wallet {tplPreview.ready ? "bereit" : "noch nicht bereit (PassFast aus oder unvollständig)"}</p> : null}
        {error ? <p role="alert">{error}</p> : null}
        {tplPreview && tplPreview.result !== "unchanged"
          ? <Button loading={busy} onClick={() => sendTemplate(true)}>Bestätigen</Button>
          : <Button loading={busy} disabled={!templateId.trim()} onClick={() => sendTemplate(false)}>Prüfen</Button>}
      </div> : null}
    </Sheet>

    <Sheet open={!!plate} onClose={close} title={`Platte ${label ?? ""}`}>
      {plate ? <div style={{ display: "grid", gap: 12 }}>
        <p>Jetzt: <strong>{plate.programId ? shopText({ merchant: plate.merchant!, location: plate.location!, programme: plate.programme! }) : "frei"}</strong></p>
        {plate.status === "unlinked" || plate.status === "active" ? <>
          <Select label="Programm" value={programId} onChange={event => { setProgramId(event.target.value); setPreview(null); }}>
            <option value="">Bitte wählen</option>
            {linkable.map(r => <option key={r.programId} value={r.programId}>{r.tenant} · {r.location} · {r.programme}</option>)}
          </Select>
          {preview ? <p role="status">Von <strong>{shopText(preview.from)}</strong> zu <strong>{shopText(preview.to)}</strong>{preview.result === "unchanged" ? " (keine Änderung)" : ""}</p> : null}
          {error ? <p role="alert">{error}</p> : null}
          {preview && preview.result !== "unchanged"
            ? <Button loading={busy} onClick={() => send(preview.to ? programId : null, true)}>Bestätigen</Button>
            : <Button loading={busy} disabled={!programId} onClick={() => send(programId, false)}>{plate.programId ? "Neu verknüpfen" : "Verknüpfen"}</Button>}
          {plate.programId && !preview ? <Button variant="danger" loading={busy} onClick={() => { setProgramId(""); send(null, false); }}>Verknüpfung lösen</Button> : null}
        </> : <p className="ow-muted">Diese Platte ist {STATUS[plate.status] ?? plate.status} und kann nicht verknüpft werden.</p>}
        {plate.status === "unlinked" ? <>
          <p>Aktivierungscode: <strong>{CODE[plate.code]}</strong></p>
          {plate.alertedAt ? <p role="status">Am {date(plate.alertedAt)} kamen mehr als 50 Versuche in einer Stunde, von mehreren Konten. Nichts ist gesperrt; im Zweifel einen neuen Code erzeugen.</p> : null}
          {plate.code === "locked" ? <Button variant="secondary" loading={busy} onClick={() => void sendCodes({ action: "unlock", plateLabel: plate.plateLabel })}>Sperre aufheben</Button> : null}
          <Button variant="quiet" loading={busy} onClick={() => void sendCodes({ action: "issue", plateLabels: [plate.plateLabel] })}>{plate.code === "none" ? "Code erzeugen" : "Neuen Code erzeugen (alter gilt nicht mehr)"}</Button>
        </> : null}
      </div> : null}
    </Sheet>
  </main>;
}
