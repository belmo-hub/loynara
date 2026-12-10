"use client";

import { useLinkStatus } from "next/link";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CalendarDays, Check, Eye, House, Info, Megaphone, Menu, Minus, Pencil, Plus, ScanLine, Settings, SlidersHorizontal, Smartphone, TriangleAlert, Users, X, type LucideIcon } from "lucide-react";
import type { NavIconName } from "./nav";

// The dashboard draws the same lucide set as the guest, cashier and sign-in pages, at lucide's default stroke (2);
// only the current sidebar item and tab draw theirs at 2.5 (owner.css), since lucide has no filled variants.
type IconName = NavIconName | "menu" | "close" | "check" | "plus" | "minus" | "till" | "alert" | "info" | "phone" | "eye" | "pencil" | "calendar";
const ICONS: Record<IconName, LucideIcon> = {
  home: House, loyalty: SlidersHorizontal, users: Users, megaphone: Megaphone, gear: Settings,
  menu: Menu, close: X, check: Check, plus: Plus, minus: Minus, till: ScanLine, alert: TriangleAlert, info: Info, phone: Smartphone, eye: Eye, pencil: Pencil, calendar: CalendarDays,
};

/** A button's label and its busy label in one place: both are laid out, so the button keeps the wider one's width and
 *  never jumps when a request starts or ends; the two crossfade, and the busy one carries a spinner. */
export function BusyLabel({ busy, label, busyLabel }: { busy: boolean; label: ReactNode; busyLabel: ReactNode }) {
  return <span className="ow-busy" data-busy={busy || undefined}><span aria-hidden={busy || undefined}>{label}</span><span aria-hidden={!busy || undefined}><span className="ow-spinner" aria-hidden="true" />{busyLabel}</span></span>;
}

export function OwnerIcon({ name, size = 20 }: { name: IconName; size?: number }) {
  const Icon = ICONS[name];
  return <Icon size={size} aria-hidden="true" focusable="false" />;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Modal dialog: focus moves in, Tab stays inside, Escape closes, focus returns to the trigger. */
/**
 * `view`: a dialog with several steps (a sheet's modes) swaps its body in place on a new view and moves focus into it, without
 * remounting, so the scrim stays and focus still returns to what opened it. `scroll`: the body scrolls and the actions stay
 * pinned at the bottom (a long slot list at 390).
 */
export function OwnerDialog({ title, children, actions, onClose, tone = "default", view, scroll = false }: { title: string; children: ReactNode; actions: ReactNode; onClose: () => void; tone?: "default" | "danger"; view?: string; scroll?: boolean }) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const first = box.current?.querySelector<HTMLElement>("[data-autofocus]") ?? box.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? box.current)?.focus({ preventScroll: true });
    return () => { if (previous && document.contains(previous)) previous.focus(); };
  }, []);
  // Leave as it came (scale and fade, mirrored, a little faster): the caller unmounts the dialog at once, so a picture of
  // it stays in its place for 160 ms, inert and hidden from assistive tech. Not under reduced motion or a keyboard
  // action (owner-shell's data-keys), which show the change at once.
  const scrim = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scrim.current, parent = el?.parentElement;
    return () => {
      if (!el || !parent || !el.isConnected || el.closest("[data-keys]") || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const ghost = el.cloneNode(true) as HTMLElement;
      // A clone carries what was typed into inputs, not a select's pick; its ids go, so labels never point into the copy.
      const picks = el.querySelectorAll("select"), copies = ghost.querySelectorAll("select");
      picks.forEach((pick, i) => { if (copies[i]) copies[i].value = pick.value; });
      ghost.querySelectorAll("[id]").forEach(node => node.removeAttribute("id"));
      ghost.inert = true; ghost.setAttribute("aria-hidden", "true"); ghost.setAttribute("data-leaving", "");
      parent.insertBefore(ghost, el.nextSibling);
      // A real close removes the dialog in this same commit; one still here (Strict Mode's second mount in dev, a Suspense
      // hide) was never closed, so its copy goes before it is painted.
      queueMicrotask(() => { if (el.isConnected) ghost.remove(); });
      const done = () => ghost.remove();
      ghost.addEventListener("animationend", event => { if (event.target === ghost) done(); });
      setTimeout(done, 400);
    };
  }, []);
  const shownView = useRef(view);
  useEffect(() => {
    if (shownView.current === view) return;
    shownView.current = view;
    const first = box.current?.querySelector<HTMLElement>("[data-autofocus]") ?? box.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? box.current)?.focus({ preventScroll: true });
  }, [view]);
  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") { event.stopPropagation(); onClose(); return; }
    if (event.key !== "Tab" || !box.current) return;
    const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (items.length === 0) { event.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  return (
    <div ref={scrim} className="ow-dialog-scrim" onKeyDown={onKeyDown} onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={box} className={scroll ? "ow-dialog ow-dialog--scroll" : "ow-dialog"} role={tone === "danger" ? "alertdialog" : "dialog"} aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <h2 id={titleId}>{title}</h2>
        <div key={view} className={view === undefined ? "ow-stack ow-stack--tight" : "ow-stack ow-stack--tight ow-dialog-view"}>{children}</div>
        <div className="ow-dialog-actions">{actions}</div>
      </div>
    </div>
  );
}

export type SaveState = "clean" | "dirty" | "saving" | "saved" | "error";
const SAVE_LABEL: Record<SaveState, string> = { clean: "", dirty: "Ungespeicherte Änderungen", saving: "Speichern …", saved: "Gespeichert", error: "Speichern fehlgeschlagen" };

/** Consistent save pattern: nothing material is saved silently, the state is always visible and announced. */
export function SaveBar({ state, errorLabel, onSave, onDiscard, canSave = true, saveLabel = "Speichern", detail, asSubmit = false, discardLabel = "Verwerfen", section }: { state: SaveState; /** Names the card while unsaved, where several cards share a page. */ section?: string; errorLabel?: string; onSave?: () => void; onDiscard?: () => void; canSave?: boolean; saveLabel?: string; detail?: string; asSubmit?: boolean; discardLabel?: string }) {
  const busy = state === "saving", shown = state !== "clean";
  const bar = useRef<HTMLDivElement>(null);
  // The bar covers the page's foot with the first change (pinned on phones, sticky on desktop): the field being edited
  // moves above it (owner.css).
  // The page's scrollport ends above the bar (ENG-245). CSS cannot read the bar's height, and the bar wraps with its
  // text, so the bar reports it while it is up.
  // shortcut: one shown bar per page; with two, the last to resize wins and the first to hide clears the other's
  // height. Upgrade when a page pins two at once.
  // This effect stays before the next one: the field is brought above the bar after the bar's height is known.
  useEffect(() => {
    const el = bar.current, root = document.documentElement;
    if (!shown || !el) return;
    const report = () => root.style.setProperty("--ow-savebar-h", `${el.offsetHeight}px`);
    const observer = new ResizeObserver(report);
    observer.observe(el); report();
    return () => { observer.disconnect(); root.style.removeProperty("--ow-savebar-h"); };
  }, [shown]);
  useEffect(() => { const field = document.activeElement; if (shown && field instanceof HTMLElement && field !== document.body) field.scrollIntoView({ block: "nearest" }); }, [shown]);
  // Saved (O1, 9 Dec): „Gespeichert“ takes the save button's place and the bar keeps the height it had while saving, so
  // nothing above or below moves. Before each paint outside „saved“ the bar notes its height and where its buttons stand
  // (owner.css, Saved, places the status and the leaving buttons there).
  // shortcut: the places are those before the save; a window resized while saved keeps them. Upgrade if that shows.
  const held = useRef(0);
  // The state before this one: the buttons leave and the check rings only after a real save, not when a reverted edit
  // brings „Gespeichert“ back.
  const [last, setLast] = useState({ state, from: state });
  if (last.state !== state) setLast({ state, from: last.state });
  const afterSave = state === "saved" && last.from === "saving";
  useLayoutEffect(() => {
    const el = bar.current, row = el?.querySelector<HTMLElement>(":scope > .ow-row"), save = row?.lastElementChild;
    if (!el) return;
    if (state === "saved") {
      if (held.current) el.style.minHeight = `${held.current}px`;
      // On phones the pinned bar then settles to the status's own line once the check has rung (owner.css, Saved), so
      // it does not cover the page at its full height until the next edit. shortcut: 900 ms is the ring's end
      // (--dur-press + --dur-ui + --dur-reward); change both together.
      const settle = window.setTimeout(() => { el.dataset.settled = ""; }, 900);
      return () => { window.clearTimeout(settle); delete el.dataset.settled; };
    }
    el.style.minHeight = ""; held.current = el.offsetHeight;
    if (!row || !(save instanceof HTMLElement)) return;
    const place = { "--ow-row-x": row.offsetLeft, "--ow-row-y": row.offsetTop, "--ow-save-x": save.offsetLeft, "--ow-save-y": save.offsetTop, "--ow-save-w": save.offsetWidth, "--ow-save-h": save.offsetHeight, "--ow-save-b": el.offsetHeight - save.offsetTop - save.offsetHeight };
    for (const [name, px] of Object.entries(place)) el.style.setProperty(name, `${px}px`);
  }, [state]);
  // After a save pressed here the buttons go: focus moves to the status line, so it is not lost with them. „Speichern“ is
  // disabled while saving, which already drops focus, so the press is remembered instead of reading the active element.
  const status = useRef<HTMLSpanElement>(null), pressed = useRef(false);
  useEffect(() => {
    if ((state === "saved" || state === "error") && pressed.current) status.current?.focus();
    if (state !== "saving") pressed.current = false;
  }, [state]);
  // A press that never became a save (a form check refused it) is forgotten once focus moves on elsewhere.
  useEffect(() => {
    const leave = (event: FocusEvent) => { if (!bar.current?.contains(event.target as Node)) pressed.current = false; };
    document.addEventListener("focusin", leave);
    return () => document.removeEventListener("focusin", leave);
  }, []);
  // H0 P5: the bar shows only when there is something to say; at rest there is no „Keine Änderungen“ and no greyed button.
  if (!shown) return null;
  return (
    <div ref={bar} className="ow-savebar" data-state={state} data-from-save={afterSave || undefined}>
      <span ref={status} tabIndex={-1} className="ow-savestate" data-state={state} role="status" aria-live="polite">
        {/* Keyed by state, so each new line fades in (owner.css, Saved); „Gespeichert“ wears a check instead of the dot. */}
        {state === "saved" ? <span className="ow-savecheck"><OwnerIcon name="check" size={16} /></span> : <span className="ow-dot" aria-hidden="true" />}<span key={state} className="ow-savestate-label">{state === "error" && errorLabel ? errorLabel : state === "dirty" && section ? `${SAVE_LABEL.dirty}: ${section}` : SAVE_LABEL[state]}</span>
        {detail && <span className="ow-muted ow-savestate-detail" role={state === "error" ? "alert" : undefined}>{detail}</span>}
      </span>
      {/* Saved (Design, #426): the status alone, „Gespeichert“ with its check, until the next edit. */}
      {state !== "saved" && <span className="ow-row">
        {onDiscard && <button type="button" className="ow-btn ow-btn--secondary" onClick={onDiscard} disabled={busy}>{discardLabel}</button>}
        <button type={asSubmit ? "submit" : "button"} className="ow-btn ow-btn--primary" onClick={() => { pressed.current = true; if (!asSubmit) onSave?.(); }} disabled={busy || !canSave} aria-busy={busy}><BusyLabel busy={busy} label={saveLabel} busyLabel="Speichern …" /></button>
      </span>}
      {/* The buttons as they stood while saving, a picture only: they blur out in place while „Gespeichert“ blurs in where
          the save button was (owner.css, Saved). Never shown under reduced motion. */}
      {afterSave && <span className="ow-row ow-savebar-leaving" aria-hidden="true" inert>
        {onDiscard && <span className="ow-btn ow-btn--secondary" aria-disabled="true">{discardLabel}</span>}
        <span className="ow-btn ow-btn--primary" aria-disabled="true"><BusyLabel busy label={saveLabel} busyLabel="Speichern …" /></span>
      </span>}
    </div>
  );
}

export function Notice({ tone = "info", children, actions, role }: { tone?: "info" | "warn" | "danger" | "ok"; children: ReactNode; actions?: ReactNode; role?: "alert" | "status" }) {
  const icon = tone === "danger" || tone === "warn" ? "alert" : tone === "ok" ? "check" : "info";
  return <div className={`ow-notice${tone === "info" ? "" : ` ow-notice--${tone}`}`} role={role ?? (tone === "danger" ? "alert" : undefined)}><span><OwnerIcon name={icon} size={20} /></span><div>{children}{actions && <div className="ow-notice-actions">{actions}</div>}</div></div>;
}

export function Skeleton({ height = 16, width = "100%" }: { height?: number; width?: number | string }) { return <div className="ow-skel" style={{ height, width }} aria-hidden="true" />; }

export const nf = new Intl.NumberFormat("de-DE");

/** Inside a plain `Link` row: marks the row from the tap until its screen shows, as `GuardedLink` does by itself (owner.css). */
export function LinkPending() {
  return useLinkStatus().pending ? <span data-pending="" hidden /> : null;
}
export { germanDate } from "@/lib/german-date";

/** Secondary detail behind one tap, so the page leads with its action. Text inside stays word for word. */
export function MoreInfo({ summary = "Mehr dazu", children }: { summary?: string; children: ReactNode }) {
  return <details className="ow-more"><summary>{summary}</summary><div className="ow-more-body">{children}</div></details>;
}

/** `back`: the link to the list a page was opened from („‹ Aktionen“), above the heading; no eyebrow or kicker (SF-5). */
export function PageHead({ title, lead, actions, back }: { title: string; lead?: string; actions?: ReactNode; back?: ReactNode }) {
  return <header className="ow-pagehead"><div>{back}<h1>{title}</h1>{lead && <p>{lead}</p>}</div>{actions && <div className="ow-row">{actions}</div>}</header>;
}

/** Shared read-failure block: says what failed, keeps the page usable and offers one retry. */
export function ErrorNotice({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return <Notice tone="danger" role="alert" actions={onRetry ? <button type="button" className="ow-btn ow-btn--sm ow-btn--secondary" onClick={onRetry}>Erneut laden</button> : undefined}>{message}</Notice>;
}

/** `wide`: the page loads into the full width (two columns or a wide card), not the 40rem column. */
export function LoadingBlock({ rows = 2, height = 96, wide = false }: { rows?: number; height?: number; wide?: boolean }) {
  return <div className={wide ? "ow-stack ow-loading ow-loading--wide" : "ow-stack ow-loading"} role="status" aria-label="Wird geladen">{Array.from({ length: rows }, (_, index) => <Skeleton key={index} height={height} />)}</div>;
}

/** step: the word in the buttons' „10 Punkte weniger“ where many is a dative („ab 150 Punkten“). */
export type NumberUnit = { one: string; many: string; step?: string };
type NumberShape = { min: number; max: number; unit: NumberUnit; bonus?: boolean; offAtZero?: boolean };

/** What the stepper shows for a typed draft: „30 Tage“, „+1 Stempel“, „Aus“. Null while the draft is not a whole number. */
export function numberText(draft: string, { unit, bonus = false, offAtZero = false }: NumberShape) {
  if (!/^\d+$/.test(draft)) return null;
  const n = Number(draft);
  if (offAtZero && n === 0) return { value: "Aus", unit: "", text: "Aus" };
  const value = bonus && n > 0 ? `+${n}` : String(n), name = n === 1 ? unit.one : unit.many;
  return { value, unit: name, text: `${value} ${name}` };
}

/** One step from a typed draft, kept inside the limits; a draft that is not a number starts from the lower limit. */
export const stepValue = (draft: string, by: number, { min, max }: { min: number; max: number }) =>
  String(Math.min(max, Math.max(min, (/^\d+$/.test(draft) ? Number(draft) : min) + by)));

/** − value + (owner-fields spec §3): the value stays a typed field, the buttons step by `stepSize` (one unless given) and stop at the limits. */
export function NumberStepper({ id, value, onChange, describedBy, invalid = false, stepSize = 1, ...shape }: NumberShape & { id: string; value: string; onChange: (next: string) => void; describedBy?: string; invalid?: boolean; stepSize?: number }) {
  const { min, max, unit } = shape;
  const shown = numberText(value, shape);
  const n = shown ? Number(value) : null;
  const step = (direction: 1 | -1) => onChange(stepValue(value, direction * stepSize, shape));
  const by = `${stepSize} ${stepSize === 1 ? unit.one : unit.step ?? unit.many}`; // „1 Tag“, „10 Punkte“
  // The field keeps showing „+2“ or „Aus“ while it is typed in; only its digits count, so typing over either works.
  const display = shown ? shown.value : value, unitShown = shown ? shown.unit : unit.many;
  return (
    <div className="ow-number" data-invalid={invalid || undefined}>
      <button type="button" aria-label={`${by} weniger`} aria-controls={id} disabled={n !== null && n <= min} onClick={() => step(-1)}><OwnerIcon name="minus" /></button>
      <span className="ow-number-value">
        <input id={id} role="spinbutton" inputMode="numeric" autoComplete="off" value={display} style={{ "--ow-number-chars": Math.max(1, display.length) } as React.CSSProperties}
          aria-valuemin={min} aria-valuemax={max} aria-valuenow={n ?? undefined} aria-valuetext={shown?.text} aria-invalid={invalid} aria-describedby={describedBy}
          onFocus={event => event.currentTarget.select()}
          onChange={event => onChange(event.target.value.replace(/[^0-9]/g, ""))}
          onKeyDown={event => { if (event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); step(event.key === "ArrowUp" ? 1 : -1); } }} />
        {unitShown && <span aria-hidden="true">{unitShown}</span>}
      </span>
      <button type="button" aria-label={`${by} mehr`} aria-controls={id} disabled={n !== null && n >= max} onClick={() => step(1)}><OwnerIcon name="plus" /></button>
    </div>
  );
}

/** „So steht es auf der Karte“ (owner-fields spec §6): the line as the customer sees it, on a mini card in a grey inset. */
export function CardLinePreview({ label, shop, brandColor, children, rules }: { label: string; shop: string; brandColor?: string; children: ReactNode; rules?: string }) {
  const labelId = useId();
  return (
    <div className="ow-cardline" role="group" aria-labelledby={labelId}>
      <p id={labelId} className="ow-cardline-label">{label}</p>
      <div className="ow-cardline-ground">
        <div className="ow-cardline-card">
          {/* The shop's own colour, as on the customer card: the one value here that is not a token. */}
          <p className="ow-cardline-shop"><i aria-hidden="true" style={brandColor ? { backgroundColor: brandColor } : undefined} />{shop}</p>
          <p className="ow-cardline-text">{children}</p>
          {rules && <p className="ow-cardline-rules">{rules}</p>}
        </div>
      </div>
    </div>
  );
}
