"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useReducer, useRef, useState, type FormEvent } from "react";
import { apiJson, ClientApiError, imageToDataUrl, newRequestId, postJson } from "@/components/client-api";
import { FieldError } from "@/components/owner/question-form";
import { MoreInfo } from "@/components/owner/owner-ui";
import { swatchName } from "@/components/owner/swatches";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { TextField } from "@/components/ui/field";
import { useFormCheck } from "@/components/ui/form-check";
import { Select } from "@/components/ui/select";
import { findProspects } from "@/lib/demo-prospect-search";
import { germanDate, zoneDay } from "@/lib/german-date";
import { SHOP_TEMPLATES } from "@/lib/shop-templates";
import { costProblem, demoForm, initialDemoForm } from "./demo-form";
import { ProspectEdit, type EditOutcome } from "./prospect-edit";
import { noHitName } from "./prospect-view";

export type DemoRunning = { name: string; hoursLeft: number };
export type DemoProspect = { id: string; name: string; city: string; address: string | null; templateId: string; visitOn: string | null; logoSource?: string | null; brandColor?: string | null };
export type ProspectImport = { status: string; loadedAt: string | Date | null; loadedCount: number | null };

const OFFLINE = "Keine Verbindung. Bitte noch einmal tippen.";
const NBSP = " ";
const runningText = (running: DemoRunning) => `Demo läuft: ${running.name}, noch ${running.hoursLeft}${NBSP}Std.`;

/** Demo-Modus on /operator, demo environment only (design v3 and section 6). One column, built for the phone. */
export function DemoMode({ running: initial, prospects, prospectImport }: { running: DemoRunning | null; prospects?: DemoProspect[]; prospectImport?: ProspectImport | null }) {
  const router = useRouter();
  const [running, setRunning] = useState(initial);
  const [formOpen, setFormOpen] = useState(!initial);
  const [f, dispatch] = useReducer(demoForm, undefined, initialDemoForm);
  const [costError, setCostError] = useState("");
  const [error, setError] = useState("");
  const [announced, setAnnounced] = useState("");
  const statusLine = useRef<HTMLParagraphElement>(null);
  const logoPick = useRef(0);
  const fields = useFormCheck({ "op-demo-name": "Bitte gib den Namen des Geschäfts ein.", "op-demo-reward": "Bitte gib die Prämie ein." });
  const template = SHOP_TEMPLATES.find(t => t.id === f.templateId)!;
  const unit = template.programType === "points" ? "Punkte" : "Stempel";
  const busy = f.sending || f.logoBusy;

  const pickLogo = (file: File | undefined) => {
    const pick = ++logoPick.current;
    if (!file) { dispatch({ type: "logo" }); return; }
    dispatch({ type: "logo", logoData: f.logoData, logoBusy: true });
    imageToDataUrl(file).then(logoData => pick === logoPick.current && dispatch({ type: "logo", logoData }), (cause: Error) => pick === logoPick.current && dispatch({ type: "logo", logoError: cause.message }));
  };

  // „Neue Demo“: the form opens where the next choice is, the pressed type chip.
  const openForm = () => {
    setFormOpen(true);
    requestAnimationFrame(() => (document.querySelector<HTMLElement>('#op-demo-types [aria-pressed="true"]') ?? document.getElementById("op-demo-name"))?.focus());
  };

  function started(result: DemoRunning) {
    setRunning(result); setFormOpen(false); setAnnounced(runningText(result));
    requestAnimationFrame(() => { statusLine.current?.focus(); statusLine.current?.scrollIntoView({ block: "start" }); });
    router.refresh();
  }

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A second tap while a start is on its way, or while the logo is read, does nothing: no second shop.
    if (busy) return;
    setError("");
    const checked = fields.check(event.currentTarget);
    const cost = costProblem(f.cost);
    setCostError(cost);
    if (checked && cost) document.getElementById("op-demo-cost")?.focus();
    if (!checked || cost) return;
    const key = f.key ?? newRequestId();
    dispatch({ type: "send", key });
    try {
      started(await postJson<DemoRunning>("/api/operator/demo", { key, templateId: f.templateId, businessName: f.name.trim(), logoData: f.logoData, brandColor: f.colour, rewardTitle: f.reward.trim(), rewardCost: Number(f.cost) }));
      dispatch({ type: "started" }); logoPick.current++;
    } catch (cause) {
      dispatch({ type: "failed" });
      setError(cause instanceof ClientApiError && cause.status !== 0 ? cause.message : OFFLINE);
    }
  }

  const manual = <form onSubmit={start} onInput={fields.onInput} noValidate className="ow-group ow-stack" aria-labelledby={running ? "op-demo-next" : undefined}>
        {running ? <h3 id="op-demo-next" className="ow-label">Neue Demo</h3> : null}
        <div className="ow-field">
          <span className="ow-label" id="op-demo-type">Art des Geschäfts</span>
          <div id="op-demo-types" className="ow-seg ow-seg--chips" role="group" aria-labelledby="op-demo-type">
            {SHOP_TEMPLATES.map(t => <button key={t.id} type="button" aria-pressed={t.id === f.templateId} onClick={() => dispatch({ type: "template", id: t.id })}>{t.label}</button>)}
          </div>
        </div>
        <div className="ow-field">
          <label htmlFor="op-demo-name">Name des Geschäfts</label>
          <input id="op-demo-name" className="ow-input" value={f.name} required minLength={2} maxLength={180} autoComplete="off" enterKeyHint="go" {...fields.aria("op-demo-name")} onChange={event => dispatch({ type: "edit", patch: { name: event.target.value } })} />
          <FieldError id="op-demo-name-error">{fields.error("op-demo-name") ?? ""}</FieldError>
        </div>
        <div className="ow-field">
          <span className="ow-label" id="op-demo-colour">Farbe</span>
          <div className="ow-swatches" role="group" aria-labelledby="op-demo-colour">{template.colours.map(hex => <button key={hex} type="button" className="ow-swatch" style={{ backgroundColor: hex }} aria-label={swatchName(hex) ?? hex} aria-pressed={f.colour === hex} onClick={() => dispatch({ type: "edit", patch: { colour: hex } })} />)}</div>
        </div>
        <div className="ow-field">
          <span className="ow-label">Logo (optional)</span>
          <div className="ow-logo-row">
            {f.logoData && <Image unoptimized className="ow-logo-thumb" src={f.logoData} width={112} height={35} alt="Ausgewähltes Logo" style={{ backgroundColor: f.colour }} />}
            <label htmlFor="op-demo-logo" className="ow-btn ow-btn--secondary ow-filebtn">{f.logoData ? "Anderes Logo wählen" : "Logo wählen"}<input id="op-demo-logo" className="ow-sr" type="file" accept="image/png,image/jpeg,image/webp" onChange={event => pickLogo(event.target.files?.[0])} /></label>
            {f.logoData && <button type="button" className="ow-btn ow-btn--ghost ow-btn--sm" onClick={() => pickLogo(undefined)}>Logo entfernen</button>}
          </div>
          <span className="ow-hint">Foto vom Schild oder ein Bild aus Instagram.</span>
          {f.logoError && <span className="ow-error" role="alert">{f.logoError}</span>}
        </div>
        <div className="ow-field">
          <label htmlFor="op-demo-reward">Prämie</label>
          <input id="op-demo-reward" className="ow-input" value={f.reward} required minLength={2} maxLength={180} autoComplete="off" {...fields.aria("op-demo-reward")} onChange={event => dispatch({ type: "edit", patch: { reward: event.target.value } })} />
          <FieldError id="op-demo-reward-error">{fields.error("op-demo-reward") ?? ""}</FieldError>
        </div>
        <div className="ow-field">
          <label htmlFor="op-demo-cost">{unit} bis zur Prämie</label>
          <input id="op-demo-cost" className="ow-input" value={f.cost} inputMode="numeric" autoComplete="off" aria-invalid={costError ? true : undefined} aria-describedby={costError ? "op-demo-cost-error" : undefined} onChange={event => { setCostError(""); dispatch({ type: "edit", patch: { cost: event.target.value } }); }} />
          <FieldError id="op-demo-cost-error">{costError}</FieldError>
        </div>
        {error ? <p className="ow-error" role="alert">{error}</p> : null}
        <Button type="submit" variant={running ? "secondary" : "primary"} block loading={busy}>{running ? "Neu starten" : "Demo starten"}</Button>
      </form>;

  return <Card as="section" aria-labelledby="op-demo">
    <CardHeader id="op-demo" title="Demo-Modus" description="Ein Geschäft für 24 Stunden, mit Karte im Wallet. Danach wird alles gelöscht." />
    {/* Always rendered: iOS announces a live region reliably only when it exists before its text changes. */}
    <p className="ow-sr" role="status">{announced}</p>
    <div className="ow-stack">
      {running ? <div className="ow-group ow-stack ow-stack--tight">
        <p ref={statusLine} tabIndex={-1} className="ow-label">{runningText(running)}</p>
        <a className={buttonClassName({ variant: "primary", block: true })} href="/cashier">Kasse öffnen</a>
        <a className={buttonClassName({ variant: "secondary", block: true })} href="/merchant">App des Geschäfts öffnen</a>
        {!formOpen && !prospects ? <Button variant="quiet" block onClick={openForm}>Neue Demo</Button> : null}
      </div> : null}
      {prospects ? <>
        <Prospects initial={prospects} initialImport={prospectImport ?? null} started={started} />
        {/* Design FIX 1 Dec: the list leads; a demo without a listed shop stays one tap away. */}
        <MoreInfo summary="Ohne Liste starten">{manual}</MoreInfo>
      </> : formOpen ? manual : null}
    </div>
  </Card>;
}

/** A small logo, or the name's initials on the shop's colour. */
function ProspectMark({ row }: { row: DemoProspect }) {
  const colour = row.brandColor ?? SHOP_TEMPLATES.find(t => t.id === row.templateId)?.colours[0];
  if (row.logoSource) return <Image unoptimized className="ow-prospect-mark" src={`/api/operator/demo-prospects/${row.id}/logo`} width={40} height={40} alt="" style={{ backgroundColor: colour }} />;
  const initials = row.name.split(/\s+/).slice(0, 2).map(word => Array.from(word)[0] ?? "").join("").toUpperCase();
  return <span className="ow-prospect-mark" style={{ backgroundColor: colour }} aria-hidden="true">{initials}</span>;
}

const rowId = (id: string) => `op-prospect-${id}`;
const loading = (state: ProspectImport | null) => state?.status === "queued" || state?.status === "running";
function importLine(rows: number, state: ProspectImport | null) {
  if (loading(state)) return "Kassel wird geladen. Das dauert etwa eine Minute.";
  const count = `${rows}${NBSP}${rows === 1 ? "Geschäft" : "Geschäfte"}`;
  const failed = state?.status === "failed" ? " Das letzte Laden hat nicht geklappt, bitte später noch einmal." : "";
  return `${count}${state?.loadedAt ? `, zuletzt geladen ${germanDate(state.loadedAt, "feed")}` : ""}.${failed}`;
}

/** „Interessenten“ (demo prospects design; scope change 1 Dec: all Kassel shops from OpenStreetMap; Design FIX 1 Dec).
 *  Search first: the whole list comes with the page and „Geschäft suchen“ filters it in the browser. One compact row per
 *  shop: tapping it opens „Bearbeiten“, „Demo starten“ runs the demo with its saved values. Loading and adding at the foot. */
function Prospects({ initial, initialImport, started }: { initial: DemoProspect[]; initialImport: ProspectImport | null; started: (result: DemoRunning) => void }) {
  const [rows, setRows] = useState(initial);
  const [query, setQuery] = useState("");
  const [imported, setImported] = useState(initialImport);
  const [editing, setEditing] = useState<DemoProspect | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  // After the edit view or an add: where the focus goes once the list is back (a row's id, or the search field).
  const focusTo = useRef<string | null>(null);
  const shown = findProspects(rows, query, zoneDay(new Date()));
  const addName = noHitName(query, shown.length);
  // A retry after a lost answer sends the same key, so it finds the demo the first try made instead of a second one.
  const pending = useRef<{ id: string; key: string } | null>(null);
  const fields = useFormCheck({ "op-prospect-name": "Bitte gib den Namen des Geschäfts ein.", "op-prospect-city": "Bitte gib den Ort ein." });

  useEffect(() => {
    if (editing || !focusTo.current) return;
    const target = document.getElementById(focusTo.current);
    focusTo.current = null;
    target?.scrollIntoView({ block: "center" });
    target?.focus({ preventScroll: true });
  }, [editing, rows]);

  async function run(id: string, act: () => Promise<void>) {
    if (busy) return;
    setBusy(id); setError("");
    try { await act(); } catch (cause) { setError(cause instanceof ClientApiError && cause.status !== 0 ? cause.message : OFFLINE); } finally { setBusy(null); }
  }
  const startDemo = (row: DemoProspect) => run(row.id, async () => {
    if (pending.current?.id !== row.id) pending.current = { id: row.id, key: newRequestId() };
    started(await postJson<DemoRunning>("/api/operator/demo", { key: pending.current.key, prospectId: row.id }));
    pending.current = null;
  });
  const load = () => run("import", async () => setImported(await postJson<ProspectImport>("/api/operator/demo-prospects/import", {})));
  // While the worker loads, the status is asked every 5 seconds; when it is done the list is fetched again.
  const isLoading = loading(imported);
  useEffect(() => {
    if (!isLoading) return;
    const timer = setInterval(async () => {
      const state = await apiJson<ProspectImport | null>("/api/operator/demo-prospects/import").catch(() => undefined);
      if (state === undefined || loading(state)) return;
      const list = state?.status === "done" ? await apiJson<DemoProspect[]>("/api/operator/demo-prospects").catch(() => null) : null;
      if (list) setRows(list);
      setImported(state);
    }, 5000);
    return () => clearInterval(timer);
  }, [isLoading]);
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!fields.check(event.currentTarget)) return;
    const form = new FormData(event.currentTarget);
    const value = (key: string) => String(form.get(key) ?? "").trim();
    void run("add", async () => {
      const row = await postJson<DemoProspect>("/api/operator/demo-prospects", { name: value("name"), city: value("city"), templateId: value("templateId"), visitOn: value("visitOn") });
      setRows(list => [...list, row]); setAdding(null); setQuery(row.name); focusTo.current = rowId(row.id);
    });
  }
  function finished(outcome: EditOutcome) {
    const id = editing!.id;
    const row = outcome.kind === "deleted" ? null : outcome.row;
    if (outcome.kind === "deleted") setRows(list => list.filter(r => r.id !== id));
    else if (row) setRows(list => list.map(r => r.id === id ? { id, name: row.name, city: row.city, address: row.address, templateId: row.templateId, visitOn: row.visitOn, logoSource: row.logoSource, brandColor: row.brandColor } : r));
    focusTo.current = outcome.kind === "deleted" ? "op-prospect-search" : rowId(id);
    setEditing(null);
  }

  if (editing) return <ProspectEdit id={editing.id} name={editing.name} done={finished} />;
  const typeLabel = (id: string) => SHOP_TEMPLATES.find(t => t.id === id)?.label ?? id;
  return <section className="ow-group ow-stack" aria-labelledby="op-prospects">
    <h3 id="op-prospects" className="ow-label">Interessenten</h3>
    {rows.length ? <TextField id="op-prospect-search" label="Geschäft suchen" type="search" value={query} onChange={event => setQuery(event.target.value)} autoComplete="off" enterKeyHint="search" hint="Name oder Straße. Heutige Besuche stehen oben." /> : null}
    {shown.length ? <ul className="ow-prospects">
      {shown.map(row => <li key={row.id} className="ow-prospect">
        <button type="button" id={rowId(row.id)} className="ow-prospect-open" onClick={() => setEditing(row)}>
          <ProspectMark row={row} />
          <span className="ow-prospect-text">
            <strong>{row.name}</strong>
            <small>{[row.address, typeLabel(row.templateId)].filter(Boolean).join(" · ")}</small>
            {row.logoSource === "website" ? <small>Logo automatisch, bitte prüfen</small> : null}
          </span>
          <span className="ow-sr">, bearbeiten</span>
        </button>
        <Button variant="secondary" size="sm" loading={busy === row.id} onClick={() => startDemo(row)} aria-label={`Demo starten: ${row.name}`}>Demo starten</Button>
      </li>)}
    </ul> : <p className="ow-muted">{rows.length ? "Kein Geschäft gefunden." : "Noch keine Interessenten."}</p>}
    {addName && adding === null ? <Button variant="secondary" block onClick={() => setAdding(addName)}>„{addName}“ hinzufügen</Button> : null}
    {error ? <p className="ow-error" role="alert">{error}</p> : null}
    {adding !== null ? <form key={adding} onSubmit={add} onInput={fields.onInput} noValidate className="ow-stack" aria-labelledby="op-prospect-add">
      <h4 id="op-prospect-add" className="ow-label">Geschäft hinzufügen</h4>
      <TextField id="op-prospect-name" error={fields.error("op-prospect-name")} label="Name des Geschäfts" name="name" defaultValue={adding} required minLength={2} maxLength={180} autoComplete="off" autoFocus />
      <TextField id="op-prospect-city" error={fields.error("op-prospect-city")} label="Ort" name="city" defaultValue="Kassel" required minLength={2} maxLength={120} autoComplete="off" />
      <Select label="Art des Geschäfts (optional)" name="templateId" defaultValue="">
        <option value="">Später wählen</option>
        {SHOP_TEMPLATES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
      </Select>
      <TextField label="Besuch am (optional)" name="visitOn" type="date" />
      <Button type="submit" variant="secondary" block loading={busy === "add"}>Hinzufügen</Button>
      <Button variant="quiet" block onClick={() => setAdding(null)}>Abbrechen</Button>
    </form> : null}
    <div className="ow-stack ow-stack--tight">
      <p className="ow-muted" role="status">{importLine(rows.length, imported)}</p>
      <div className="ow-row">
        <Button variant="quiet" size="sm" loading={busy === "import" || isLoading} onClick={load}>Kassel laden</Button>
        {adding === null ? <Button variant="quiet" size="sm" onClick={() => setAdding("")}>Geschäft hinzufügen</Button> : null}
      </div>
      {rows.length ? <p className="ow-hint">Daten: <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap-Mitwirkende</a></p> : null}
    </div>
  </section>;
}
