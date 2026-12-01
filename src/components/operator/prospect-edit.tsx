"use client";

import Image from "next/image";
import { useEffect, useState, type FormEvent } from "react";
import { apiJson, ClientApiError, imageToDataUrl } from "@/components/client-api";
import { BrowserCardPreview } from "@/components/owner/card-preview";
import { swatchName } from "@/components/owner/swatches";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { useFormCheck } from "@/components/ui/form-check";
import { Select } from "@/components/ui/select";
import { SHOP_TEMPLATES } from "@/lib/shop-templates";
import type { DemoProspect } from "./demo-mode";

export type ProspectRecord = DemoProspect & { website: string | null; rewardTitle: string | null; rewardCost: number | null; colorSource: string | null; fetchStatus: string };
type Draft = { name: string; templateId: string; brandColor: string; rewardTitle: string; rewardCost: string; visitOn: string; website: string };

const OFFLINE = "Keine Verbindung. Bitte noch einmal tippen.";
const draftOf = (p: ProspectRecord): Draft => ({ name: p.name, templateId: p.templateId, brandColor: p.brandColor ?? "", rewardTitle: p.rewardTitle ?? "", rewardCost: p.rewardCost === null ? "" : String(p.rewardCost), visitOn: p.visitOn ?? "", website: p.website ?? "" });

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

/** „Bearbeiten“ for one prospect (demo prospects, PR C). Saves only what changed; each saved value is the operator's. */
export function ProspectEdit({ id, done }: { id: string; done: (row: DemoProspect | null) => void }) {
  const [record, setRecord] = useState<ProspectRecord | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [logoData, setLogoData] = useState<string | undefined>();
  const [busy, setBusy] = useState<string | null>(null);
  const fields = useFormCheck({ "op-prospect-edit-name": "Bitte gib den Namen des Geschäfts ein." });
  const [error, setError] = useState("");
  const [logoVersion, setLogoVersion] = useState(0);

  useEffect(() => {
    apiJson<ProspectRecord>(`/api/operator/demo-prospects/${id}`).then(row => { setRecord(row); setDraft(draftOf(row)); }, () => setError(OFFLINE));
  }, [id]);
  if (!record || !draft) return <p className="ow-muted" role="status">{error || "Wird geladen …"}</p>;

  const template = SHOP_TEMPLATES.find(t => t.id === draft.templateId)!;
  const unit = template.programType === "points" ? "Punkte" : "Stempel";
  const colours = [...new Set([...(record.brandColor ? [record.brandColor] : []), ...template.colours])];
  const edit = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const send = (key: string, body: Record<string, unknown>) => async () => {
    if (busy) return;
    setBusy(key); setError("");
    try {
      const row = await apiJson<ProspectRecord>(`/api/operator/demo-prospects/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      setRecord(row); setDraft(draftOf(row)); setLogoData(undefined); setLogoVersion(v => v + 1);
      if (key === "save") done(row);
    } catch (cause) { setError(cause instanceof ClientApiError && cause.status !== 0 ? cause.message : OFFLINE); }
    finally { setBusy(null); }
  };
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!fields.check(event.currentTarget)) return;
    const before = draftOf(record!);
    const changed = Object.fromEntries((Object.keys(draft!) as (keyof Draft)[]).filter(key => draft![key] !== before[key])
      .map(key => [key, key === "rewardCost" && /^\d+$/.test(draft!.rewardCost.trim()) ? Number(draft!.rewardCost) : draft![key].trim()]));
    void send("save", { ...changed, ...(logoData !== undefined ? { logoData } : {}) })();
  }
  async function remove() {
    if (busy) return;
    setBusy("delete");
    try { await apiJson(`/api/operator/demo-prospects/${id}`, { method: "DELETE" }); done(null); }
    catch (cause) { setError(cause instanceof ClientApiError && cause.status !== 0 ? cause.message : OFFLINE); setBusy(null); }
  }
  const logoSrc = logoData ?? (record.logoSource ? `/api/operator/demo-prospects/${id}/logo?v=${logoVersion}` : null);
  const colour = draft.brandColor || template.colours[0];

  return <form onSubmit={save} onInput={fields.onInput} noValidate className="ow-group ow-stack" aria-labelledby="op-prospect-edit">
    <h3 id="op-prospect-edit" className="ow-label">{record.name} bearbeiten</h3>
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
        {record.website ? <Button variant="quiet" loading={busy === "refetch"} onClick={send("refetch", { refetch: true })}>Logo erneut abrufen</Button> : null}
      </div>
      <span className="ow-hint">{record.logoSource === "website" ? "Automatisch von der Website, bitte prüfen. " : ""}Foto vom Schild geht auch.</span>
    </div>
    {error ? <p className="ow-error" role="alert">{error}</p> : null}
    <Button type="submit" variant="primary" block loading={busy === "save"}>Speichern</Button>
    <div className="ow-row">
      <Button variant="secondary" disabled={!!busy} onClick={() => done(record)}>Abbrechen</Button>
      <Button variant="quiet" loading={busy === "delete"} onClick={remove}>Löschen</Button>
    </div>
  </form>;
}
