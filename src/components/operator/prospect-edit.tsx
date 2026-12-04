"use client";

import Image from "next/image";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiJson, ClientApiError, imageToDataUrl } from "@/components/client-api";
import { BrowserCardPreview } from "@/components/owner/card-preview";
import { Confirm, PageTitle } from "@/components/owner/owner-rows";
import { swatchName } from "@/components/owner/swatches";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { useFormCheck } from "@/components/ui/form-check";
import { Select } from "@/components/ui/select";
import { SHOP_TEMPLATES } from "@/lib/shop-templates";
import type { DemoProspect } from "./demo-mode";
import { changedFields, draftOf, refetched, type Draft } from "./prospect-view";

export type ProspectRecord = DemoProspect & { website: string | null; rewardTitle: string | null; rewardCost: number | null; colorSource: string | null; fetchStatus: string; osmId: string | null };
/** How the edit view was left: saved (the row's new values), deleted, or left (with the record as loaded, its logo
 *  perhaps fetched again, or nothing when the load failed). */
export type EditOutcome = { kind: "saved"; row: ProspectRecord } | { kind: "deleted" } | { kind: "left"; row?: ProspectRecord };

const OFFLINE = "Keine Verbindung. Bitte noch einmal tippen.";
const failure = (cause: unknown) => cause instanceof ClientApiError && cause.status !== 0 ? cause.message : OFFLINE;

/** A camera photo of the shop sign is often over the 2 MB limit: it is scaled to 1280 px as a JPEG before the usual check. */
async function pickedLogo(file: File) {
  if (file.size <= 2_000_000 || !file.type.startsWith("image/")) return imageToDataUrl(file);
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.85));
  // toBlob gives null when the phone runs out of memory for the canvas.
  if (!blob) throw new Error("Dieses Foto ist zu groß. Mach ein neues mit weniger Abstand oder wähle ein kleineres Bild.");
  return imageToDataUrl(new File([blob], "logo.jpg", { type: "image/jpeg" }));
}

/** „Bearbeiten“ for one prospect (demo prospects, PR C and Design FIX 1 Dec): the house back link and title, the form
 *  saving only what changed, „Löschen“ behind the house Confirm. Opens with its heading in view and focused. */
export function ProspectEdit({ id, name, done }: { id: string; name: string; done: (outcome: EditOutcome) => void }) {
  const [record, setRecord] = useState<ProspectRecord | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [logoData, setLogoData] = useState<string | undefined>();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [logoVersion, setLogoVersion] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const fields = useFormCheck({ "op-prospect-edit-name": "Bitte gib den Namen des Geschäfts ein." });
  const leave = () => done({ kind: "left", row: record ?? undefined });

  useEffect(() => {
    apiJson<ProspectRecord>(`/api/operator/demo-prospects/${id}`).then(row => { setRecord(row); setDraft(draftOf(row)); }, () => setLoadFailed(true));
  }, [id, attempt]);
  // On open, and back from the Confirm: the back link and heading come into view and the heading takes the focus.
  useEffect(() => {
    if (confirming) return;
    const heading = top.current?.querySelector<HTMLElement>("h1");
    heading?.setAttribute("tabindex", "-1");
    top.current?.scrollIntoView({ block: "start" }); // the back link above the heading stays in view
    heading?.focus({ preventScroll: true });
  }, [confirming]);

  if (confirming && record) return <Confirm title={`„${record.name}“ löschen?`} back="Bearbeiten" action="Löschen" busyAction="Wird gelöscht …" busy={busy === "delete"} inline
    onCancel={() => setConfirming(false)} onConfirm={async () => {
      setBusy("delete");
      try { await apiJson(`/api/operator/demo-prospects/${id}`, { method: "DELETE" }); done({ kind: "deleted" }); }
      catch (cause) { setError(failure(cause)); setBusy(null); setConfirming(false); }
    }}>
    <p>Das Geschäft verschwindet aus der Liste.{record.osmId ? " Beim nächsten „Kassel laden“ kommt es aus OpenStreetMap wieder." : ""}</p>
  </Confirm>;

  const title = <PageTitle back={{ label: "Interessenten", onClick: leave }} title={record?.name ?? name} />;
  if (!record || !draft) return <div ref={top} className="ow-stack">
    {title}
    {loadFailed ? <><p className="ow-error" role="alert">{OFFLINE}</p><Button variant="secondary" onClick={() => { setLoadFailed(false); setAttempt(n => n + 1); }}>Erneut laden</Button></> : <p className="ow-muted" role="status">Wird geladen …</p>}
  </div>;

  const template = SHOP_TEMPLATES.find(t => t.id === draft.templateId)!;
  const unit = template.programType === "points" ? "Punkte" : "Stempel";
  const colours = [...new Set([...(record.brandColor ? [record.brandColor] : []), ...template.colours])];
  const edit = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const patch = (body: Record<string, unknown>) => apiJson<ProspectRecord>(`/api/operator/demo-prospects/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  async function act(key: string, work: () => Promise<void>) {
    if (busy) return;
    setBusy(key); setError("");
    try { await work(); } catch (cause) { setError(failure(cause)); } finally { setBusy(null); }
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!fields.check(event.currentTarget)) return;
    void act("save", async () => done({ kind: "saved", row: await patch({ ...changedFields(record!, draft!), ...(logoData !== undefined ? { logoData } : {}) }) }));
  }
  // Only the logo changes: what is typed but not saved stays in the form.
  const refetch = () => act("refetch", async () => { const row = await patch({ refetch: true }); setRecord(current => current && refetched(current, row)); setLogoVersion(v => v + 1); });
  const logoSrc = logoData ?? (record.logoSource ? `/api/operator/demo-prospects/${id}/logo?v=${logoVersion}` : null);
  const colour = draft.brandColor || template.colours[0];

  return <div ref={top} className="ow-stack">
    {title}
    <form onSubmit={save} onInput={fields.onInput} noValidate className="ow-stack" aria-label={`${record.name} bearbeiten`}>
      <BrowserCardPreview businessName={draft.name} locationName="" brandColor={colour} programType={template.programType} rewardTitle={draft.rewardTitle || template.rewardTitle} rewardCost={Number(draft.rewardCost) || template.cost} balance={3} showCode={false} />
      <p className="ow-hint">Vorschau ohne Logo. Das Logo zeigt die Demo selbst.</p>
      <TextField id="op-prospect-edit-name" error={fields.error("op-prospect-edit-name")} label="Name des Geschäfts" value={draft.name} onChange={event => edit({ name: event.target.value })} required minLength={2} maxLength={180} autoComplete="off" />
      <Select label="Art des Geschäfts" value={draft.templateId} onChange={event => edit({ templateId: event.target.value })}>
        {SHOP_TEMPLATES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
      </Select>
      <div className="ow-field">
        <span className="ow-label" id="op-prospect-colour">Farbe</span>
        <div className="ow-swatches" role="group" aria-labelledby="op-prospect-colour">{colours.map(hex => <button key={hex} type="button" className="ow-swatch" style={{ backgroundColor: hex }} aria-label={swatchName(hex) ?? hex} aria-pressed={colour === hex} onClick={() => edit({ brandColor: hex })} />)}</div>
      </div>
      <TextField label="Prämie" value={draft.rewardTitle} placeholder={template.rewardTitle} onChange={event => edit({ rewardTitle: event.target.value })} maxLength={180} autoComplete="off" hint="Leer lassen für den Vorschlag der Vorlage." />
      <TextField label={`${unit} bis zur Prämie`} value={draft.rewardCost} placeholder={String(template.cost)} inputMode="numeric" onChange={event => edit({ rewardCost: event.target.value })} autoComplete="off" />
      <TextField label="Besuch am" type="date" value={draft.visitOn} onChange={event => edit({ visitOn: event.target.value })} />
      <TextField label="Website" type="url" inputMode="url" value={draft.website} onChange={event => edit({ website: event.target.value })} autoComplete="off" placeholder="www.beispiel.de" />
      <div className="ow-field">
        <span className="ow-label">Logo</span>
        <div className="ow-logo-row">
          {logoSrc ? <Image unoptimized className="ow-logo-thumb" src={logoSrc} width={112} height={35} alt="Logo des Geschäfts" style={{ backgroundColor: colour }} /> : null}
          <label htmlFor="op-prospect-logo" className="ow-btn ow-btn--secondary ow-filebtn">{logoSrc ? "Anderes Logo" : "Logo wählen"}<input id="op-prospect-logo" className="ow-sr" type="file" accept="image/png,image/jpeg,image/webp" capture="environment" onChange={event => { const file = event.target.files?.[0]; if (file) pickedLogo(file).then(setLogoData, (cause: Error) => setError(cause.message)); }} /></label>
          {record.website ? <Button variant="quiet" loading={busy === "refetch"} onClick={refetch}>Logo erneut abrufen</Button> : null}
        </div>
        <span className="ow-hint">{record.logoSource === "website" ? "Automatisch von der Website, bitte prüfen. " : ""}Foto vom Schild geht auch.</span>
      </div>
      {error ? <p className="ow-error" role="alert">{error}</p> : null}
      <Button type="submit" variant="primary" block loading={busy === "save"}>Speichern</Button>
      <div className="ow-row"><Button variant="secondary" disabled={!!busy} onClick={leave}>Abbrechen</Button></div>
      {/* The closing row, 24 under „Abbrechen“: it deletes the page's prospect, after its own confirm. */}
      <button type="button" className="ow-qlink" data-danger style={{ marginTop: "var(--space-2)" }} disabled={!!busy} onClick={() => setConfirming(true)}>Löschen</button>
    </form>
  </div>;
}
