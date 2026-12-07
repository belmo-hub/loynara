"use client";

import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiJson } from "../client-api";
import { Badge } from "../ui/badge";
import { Button, buttonClassName } from "../ui/button";
import { BackLink } from "../ui/back-link";
import { CustomerShell } from "../ui/customer-shell";
import { TextField } from "../ui/field";
import { Skeleton } from "../ui/skeleton";
import { CustomerState } from "../customer/customer-state";
import card from "../customer/customer-card.module.css";
import notice from "../customer/customer-notice.module.css";
import legal from "../customer/customer-state.module.css";
import { LegalLinks } from "../ui/legal-links";
import styles from "./customer-flow.module.css";
import mix from "../ui/mix.module.css";
import { defaultTerms, durationLabel, missedPhrase } from "../owner/booking-setup-helpers";
import { addDays } from "@/lib/booking/time";
import { BookingPush } from "./booking-push";
import { Reveal } from "../customer/reveal";
import { TOO_MANY_BOOKINGS, attemptKey, callParts, telHref, lateBooking, daysWithSlots, formatDay, formatPrice, formatTime, formatWhen, wallDate, type Appointment, type BookingView, type Service, type Slot, type SlotDay } from "./booking-format";

type Step = "service" | "day" | "time" | "confirm" | "done";
type Enabled = Extract<BookingView, { enabled: true }>;
type Problem = { text: string; nextFree?: string; retry?: boolean; pick?: boolean };
type Failure = { status: number; code?: string; nextFree?: string };

const CONTACT = "loynara_booking_contact";
// C-R6 (Design, 22 Nov): a guest reads „Online-Termine“, never „Buchung“, which on the card means a stamp.
const PAUSED = "Online-Termine sind für deine Karte pausiert. Ruf kurz im Geschäft an.";
const PAST: Record<string, string> = { done: "erledigt", no_show: "nicht erschienen", cancelled_by_customer: "abgesagt", cancelled_by_shop: "vom Geschäft abgesagt", requested: "vorbei", confirmed: "vorbei" };
// The slots route serves at most 14 days per request; "Weitere Tage" asks for the next 14.
const WINDOW = 14;
const COUNT = ["keine", "einen offenen Termin", "zwei offene Termine", "drei offene Termine"];

// apiJson drops the body's extra fields, and SLOT_TAKEN needs nextFree.
async function post<T>(url: string, body: unknown): Promise<T> {
  let response: Response;
  try { response = await fetch(url, { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); }
  catch { throw { status: 0 } satisfies Failure; }
  const data = await response.json().catch(() => null) as (T & { code?: string; nextFree?: string }) | null;
  if (!response.ok || !data) throw { status: response.status, code: data?.code, nextFree: data?.nextFree } satisfies Failure;
  return data;
}

function problemFor(cause: unknown, view: Enabled): Problem {
  const { status, code, nextFree } = (cause ?? {}) as Failure;
  if (status === 0) return { text: "Keine Verbindung. Versuch es gleich noch mal.", retry: true };
  if (code === "SLOT_TAKEN") return nextFree ? { text: `Der Termin ist gerade weg. Nächster freier: ${formatTime(nextFree, view.shop.timezone)}`, nextFree } : { text: "Der Termin ist gerade weg. Such dir eine andere Zeit aus.", pick: true };
  if (code === "BLOCKED" || code === "OUT_OF_WINDOW") return { text: "Diese Zeit geht nicht mehr. Such dir eine andere aus.", pick: true };
  if (code === "BLOCKED_CUSTOMER") return { text: PAUSED };
  if (code === "TOO_MANY_OPEN") return { text: `Mehr als ${COUNT[view.shop.maxOpenPerCard] ?? `${view.shop.maxOpenPerCard} offene Termine`} gleichzeitig geht hier nicht. Sag einen ab, dann geht ein neuer.` };
  if (code === "RESCHEDULE_LIMIT") return { text: `Diesen Monat hast du schon ${view.shop.maxReschedulesPerMonth}-mal verschoben. Sag ab und buch neu.` };
  if (code === "TOO_LATE") return { text: "Dafür ist es jetzt zu spät. Ruf kurz im Geschäft an." };
  if (code === "OWN_OVERLAP") return { text: "Du hast zu dieser Zeit schon einen Termin. Such dir eine andere Zeit aus.", pick: true };
  if (code === "STALE") return { text: "Der Termin hat sich inzwischen geändert. Schau oben nach." };
  if (code === "TOO_MANY_BOOKINGS") return { text: TOO_MANY_BOOKINGS };
  if (code === "RATE_LIMIT") return { text: "Zu viele Versuche. Warte kurz und versuch es dann noch mal.", retry: true };
  if (code === "NOT_FOUND") return { text: "Online-Termine gehen hier gerade nicht. Ruf kurz im Geschäft an." };
  return { text: "Das hat nicht geklappt. Versuch es noch mal.", retry: true };
}

/** A line that says to call, with the shop's number as a tap-to-call link (B-H1). */
function Call({ text, phone }: { text: string; phone: string | null }) {
  const [before, number, after] = callParts(text, phone);
  if (!number) return <span>{before}</span>;
  // The number and the stop after it move to the next line together (styles.call).
  const stop = /^[.,!?]*/.exec(after)![0];
  // One span: inside a grid notice, bare text nodes and the link would each become their own row.
  return <span>{before}<span className={styles.call}><a className={card.inlineLink} href={telHref(number)}>{number}</a>{stop}</span>{after.slice(stop.length)}</span>;
}

const passed = (instant: number) => Date.now() >= instant;

const STEP_PARAM: Partial<Record<Step, string>> = { day: "tag", time: "zeit", confirm: "pruefen" };

function rebookArrival(view: Enabled) {
  const query = new URLSearchParams(window.location.search);
  const service = view.blocked ? undefined : view.services.find(s => s.id === query.get("service"));
  if (!service) return null;
  const staffId = view.staff.find(s => s.id === query.get("staff") && (!s.serviceIds.length || s.serviceIds.includes(service.id)))?.id ?? "";
  const rebook = query.get("rebook") ?? "";
  return { service, staffId, rebook: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rebook) ? rebook : undefined };
}

// Legal, 22 Nov (§ 25 TDDDG): Loynara keeps no booking contact on the device; the browser's own autofill fills name and phone.
// What older versions saved (one key for every card, then one per card number or per card link) is removed once.
export function forgetContact(token: string, cardLocator: string) {
  for (const key of [CONTACT, `${CONTACT}:${cardLocator}`, `${CONTACT}:${token}`]) { try { localStorage.removeItem(key); } catch { /* blocked storage kept nothing */ } }
}

/** The customer's booking page: „Meine Termine“ first, then service → day → time → confirm, all in one component. */
export function CustomerFlow({ token }: { token: string }) {
  const base = `/api/card/${encodeURIComponent(token)}/booking`;
  const [view, setView] = useState<BookingView | null>(null);
  const [loadError, setLoadError] = useState("");
  const load = useCallback(() => apiJson<BookingView>(base).then(result => { setView(result); setLoadError(""); }, () => setLoadError("Lad die Seite gleich noch mal. Wenn es nicht geht, frag im Geschäft nach.")), [base]);
  useEffect(() => { void load(); }, [load]);

  if (loadError && !view) return <CustomerState title="Termine nicht erreichbar" message={loadError} tone="error"><Button onClick={() => void load()}>Noch mal laden</Button></CustomerState>;
  if (!view) return <CustomerShell back={<BackLink href={`/card/${encodeURIComponent(token)}`}>Treuekarte</BackLink>} footer={<LegalLinks newTab />}><div className={mix.stack} aria-busy="true" aria-label="Termine werden geladen.">
    <Skeleton height={48} width="60%" radius={14} /><Skeleton height={140} radius={20} /><Skeleton height={280} radius={20} />
  </div></CustomerShell>;
  if (!view.enabled) return <CustomerState title="Hier gibt es keine Online-Termine." message="Frag im Geschäft nach einem Termin."><Link href={`/card/${encodeURIComponent(token)}`} className={buttonClassName({ variant: "secondary" })}>Zur Karte</Link></CustomerState>;
  return <Flow token={token} base={base} view={view} reload={load} />;
}

function Flow({ token, base, view, reload }: { token: string; base: string; view: Enabled; reload: () => Promise<void> }) {
  const tz = view.shop.timezone;
  // Flow mounts only after the client read, so the URL is there on first render.
  const [arrival] = useState(() => rebookArrival(view));
  const [step, setStep] = useState<Step>(arrival ? "day" : "service");
  const [moving, setMoving] = useState<Appointment | null>(null);
  const [service, setService] = useState<Service | null>(arrival?.service ?? null);
  const [staffId, setStaffId] = useState(arrival?.staffId ?? "");
  const [days, setDays] = useState<SlotDay[] | null>(null);
  const [slotsError, setSlotsError] = useState("");
  const [allDays, setAllDays] = useState(false);
  // The loaded window: first day, length in days, and whether the last "Weitere Tage" came back empty.
  const [range, setRange] = useState<{ from: string; span: number; end: boolean } | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [day, setDay] = useState<SlotDay | null>(null);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [contact, setContact] = useState(() => { forgetContact(token, view.cardLocator); return { name: "", phone: "" }; });
  const [showPhone, setShowPhone] = useState(() => Boolean(contact.phone));
  const [nameError, setNameError] = useState("");
  const [key, setKey] = useState("");
  const [deadlinePassed, setDeadlinePassed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [result, setResult] = useState<Appointment | null>(null);
  // The rebook link counts for the first booking of this visit only.
  const [rebookSourceId, setRebookSourceId] = useState(arrival?.rebook);
  // One service-worker scope per card, so each card keeps its own push subscription on a shared phone.
  const swScope = `/card/${encodeURIComponent(token)}/`;
  // The enforced rules always show; the shop's own text shows on top of them unless it is the generated default (then it would repeat them).
  const ownTerms = Boolean(view.shop.termsText) && view.shop.termsText !== defaultTerms(view.shop);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const slotsRequest = useRef(0);
  const pushed = useRef(0);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [mineOpen, setMineOpen] = useState(false);
  const [cancelledLine, setCancelledLine] = useState<{ id: string; text: string } | null>(null);

  // The rebook push links here with ?service=&staff=&rebook=: the day step opens with both pre-selected.
  useEffect(() => { if (arrival) void loadSlots(arrival.service, arrival.staffId); }, [arrival]); // eslint-disable-line react-hooks/exhaustive-deps

  // Each step change moves focus to its heading, so a screen reader announces the new step and the page scrolls to it.
  useEffect(() => { if (moved.current) heading.current?.focus(); }, [step, moving]);

  // Design (22 Nov): each step is a history entry (?schritt=tag|zeit|pruefen), so Back and the iPhone swipe walk the steps
  // instead of leaving the booking. The choices stay in this page's state; „done“ replaces its entry, so Back never
  // returns to a confirm that already went through.
  function go(next: Step) {
    moved.current = true; setProblem(null); setStep(next);
    const url = new URL(window.location.href), param = STEP_PARAM[next];
    if (param) url.searchParams.set("schritt", param); else url.searchParams.delete("schritt");
    if (next === "done") window.history.replaceState({ booking: next }, "", url); else { pushed.current += 1; window.history.pushState({ booking: next, depth: pushed.current }, "", url); }
  }
  useEffect(() => {
    // A reload starts over at the first step: drop a stale ?schritt from the address.
    if (new URL(window.location.href).searchParams.has("schritt")) { const url = new URL(window.location.href); url.searchParams.delete("schritt"); window.history.replaceState(null, "", url); }
    const onPop = (event: PopStateEvent) => {
      const state = event.state as { booking?: Step; depth?: number } | null;
      const target = state?.booking ?? "service";
      pushed.current = state?.depth ?? 0;
      moved.current = true; setProblem(null);
      setStep(current => target === "done" || (target !== "service" && current === "done") ? "service" : target);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  async function fetchDays(target: Service, staff: string, from: string, moveId?: string) {
    const query = new URLSearchParams({ serviceId: target.id, from, days: String(WINDOW) });
    if (staff) query.set("staffId", staff);
    if (moveId) query.set("appointmentId", moveId);
    return daysWithSlots((await apiJson<{ days: SlotDay[] }>(`${base}/slots?${query}`)).days);
  }

  async function loadSlots(target: Service, staff: string, moveId?: string) {
    // Only the newest request may land: a slower answer for an earlier choice is dropped.
    const requestId = ++slotsRequest.current;
    setDays(null); setSlotsError(""); setAllDays(false); setMoreBusy(false);
    const from = wallDate(new Date(), tz);
    try { const found = await fetchDays(target, staff, from, moveId); if (requestId === slotsRequest.current) { setDays(found); setRange({ from, span: WINDOW, end: WINDOW > view.shop.maxDaysAhead }); } }
    catch { if (requestId === slotsRequest.current) setSlotsError("Die freien Zeiten konnten nicht geladen werden."); }
  }

  async function loadMore() {
    if (!service || !days || !range) return;
    const requestId = ++slotsRequest.current;
    setMoreBusy(true);
    try {
      const found = await fetchDays(service, staffId, addDays(range.from, range.span), moving?.id);
      if (requestId === slotsRequest.current) { setDays([...days, ...found]); setAllDays(true); setRange({ ...range, span: range.span + WINDOW, end: !found.length || range.span + WINDOW > view.shop.maxDaysAhead }); }
    } catch { if (requestId === slotsRequest.current) setSlotsError("Die freien Zeiten konnten nicht geladen werden."); }
    finally { if (requestId === slotsRequest.current) setMoreBusy(false); }
  }

  function chooseService(target: Service) { if (target.id !== arrival?.service.id) setRebookSourceId(undefined); setService(target); setStaffId(""); void loadSlots(target, ""); go("day"); }
  function chooseStaff(id: string) { setStaffId(id); if (service) void loadSlots(service, id, moving?.id); }
  function chooseSlot(target: Slot) { setSlot(target); setKey(attemptKey()); setDeadlinePassed(passed(Date.parse(target.start) - view.shop.cancelDeadlineHours * 3_600_000)); go("confirm"); }

  function startMove(appointment: Appointment) {
    const target = view.services.find(s => s.id === appointment.service.id) ?? { ...appointment.service, durationMin: appointment.durationMin, priceMinor: appointment.priceMinor, priceFrom: false };
    // Moves keep the booked staff member unless the customer picks another; the appointment's own time stays free.
    setMoving(appointment); setResult(null); setService(target); setStaffId(appointment.staff.id); void loadSlots(target, appointment.staff.id, appointment.id); go("day");
  }

  function reset() { moved.current = true; setMoving(null); setService(null); setSlot(null); setDay(null); setResult(null); setProblem(null); setMineOpen(false); setStep("service"); }

  // Design r2: the page's „Zurück“ is the browser's Back while the step came from this visit's history, so the two never
  // walk in opposite directions.
  function back() {
    if (pushed.current > 0 && step !== "done") { window.history.back(); return; }
    if (step === "confirm") go("time");
    else if (step === "time") go("day");
    else reset();
  }

  async function submit(start: string, attempt: string) {
    if (!service) return;
    if (!moving && !contact.name.trim()) { setNameError("Trag deinen Namen ein."); document.getElementById("booking-name")?.focus(); return; }
    setBusy(true); setProblem(null); setNameError("");
    try {
      const appointment = moving
        ? await post<Appointment>(`${base}/appointments/${moving.id}/reschedule`, { start, staffId: staffId || undefined })
        : await post<Appointment>(`${base}/appointments`, { serviceId: service.id, staffId: staffId || undefined, start, customerName: contact.name.trim(), customerPhone: contact.phone.trim() || undefined, idempotencyKey: attempt, rebookSourceId });
      setResult(appointment); setRebookSourceId(undefined); go("done"); void reload();
    } catch (cause) {
      setProblem(problemFor(cause, view));
      if ((cause as Failure).code === "STALE") void reload();
    } finally { setBusy(false); }
  }

  function takeNextFree(start: string) { const next = attemptKey(); setSlot({ start, staffId: slot?.staffId ?? "" }); setKey(next); void submit(start, next); }
  function pickAgain() { if (service) void loadSlots(service, staffId, moving?.id); go("day"); }

  const staffForService = service ? view.staff.filter(s => !s.serviceIds.length || s.serviceIds.includes(service.id)) : [];
  // A move keeps the booked staff member even when no longer linked to the service; then "Egal wer" must be on offer.
  const showStaff = staffForService.length > 1 || Boolean(staffId && !staffForService.some(s => s.id === staffId));
  const moreDays = range && !range.end ? <Button variant="quiet" size="sm" loading={moreBusy} onClick={() => void loadMore()}>Weitere Tage</Button> : null;
  const staffName = (id: string) => view.staff.find(s => s.id === id)?.name;
  const total = moving ? 3 : 4;
  const index = { service: 1, day: moving ? 1 : 2, time: moving ? 2 : 3, confirm: moving ? 3 : 4, done: total }[step];
  const shown = days ? (allDays ? days : days.slice(0, 7)) : [];
  // The card's merchant head (customer-state's mono tile and name), with „Termine“ as the page's h1 (Design, 22 Nov).
  const header = <div className={legal.merchant}>
    <span className={legal.mono} aria-hidden="true">{Array.from(view.shop.name)[0]}</span>
    <div className={styles.headText}><strong>{view.shop.name}</strong><h1 className={styles.headTitle}>Termine</h1></div>
  </div>;

  const inProgress = step !== "service" || Boolean(result);
  // Design (22 Nov): the open-appointment limit is known on load, so it is said before step 1, not after four steps.
  const atLimit = !moving && view.upcoming.length >= view.shop.maxOpenPerCard;
  const mineProps = { view, base, scope: swScope, reload, onMove: view.blocked ? undefined : startMove, offerPush: step !== "done", collapsed: inProgress, expanded: mineOpen, onToggle: () => setMineOpen(open => !open), cancelled: cancelledLine,
    onCancelled: (id: string, text: string) => { setCancelledLine({ id, text }); if (result?.id === id) reset(); } };
  const mine = <Mine {...mineProps} />;
  // A refusal that a retry cannot fix (a taken slot, a limit) takes the main button's place: one primary at a time.
  const submitBlocked = Boolean(problem && !problem.retry);

  // A refusal the guest answers with another time stands where the main button was (Design r2).
  const problemBlock = problem ? <div className={`${notice.notice} ${styles.arrive}`} role="alert">
        <p><Call text={problem.text} phone={view.shop.phone} /></p>
        {problem.nextFree ? <Button size="sm" loading={busy} onClick={() => takeNextFree(problem.nextFree!)}>{formatTime(problem.nextFree, tz)} nehmen</Button> : null}
        {problem.retry && slot ? <Button variant="secondary" size="sm" loading={busy} onClick={() => void submit(slot.start, key)}>Noch mal versuchen</Button> : null}
        {problem.pick || problem.nextFree ? <Button variant="secondary" size="sm" onClick={pickAgain}>Andere Zeit wählen</Button> : null}
      </div> : null;
  // H0 (Design, Marketing 4 Dec): the screen's one back link, top left. Step 1 and Meine Termine go back to the card; steps 2–4
  // call back(), which walks this visit's history, so the link, the browser's Back and the iPhone swipe stay in step.
  const backLink = step === "done" ? null : step === "service" ? <BackLink href={`/card/${encodeURIComponent(token)}`}>Treuekarte</BackLink>
    : <BackLink onClick={back}>{step === "day" && moving ? "Nicht verschieben" : "Zurück"}</BackLink>;
  return <CustomerShell brandColor={view.shop.brandColor} header={header} back={backLink} footer={<LegalLinks newTab />}>
    {view.blocked ? <p className={notice.notice} role="status"><Call text={PAUSED} phone={view.shop.phone} /></p> : null}

    {inProgress ? null : mine}

    {view.blocked ? null : step === "done" && result ? <section className={`${mix.panel} ${mix.pad} ${styles.arrive}`} aria-labelledby="booking-step-title">
      <h2 id="booking-step-title" ref={heading} tabIndex={-1} className={`${mix.h} ${styles.panelTitle}`}>{result.status === "requested" ? (moving ? "Verschoben und angefragt" : "Angefragt") : moving ? "Verschoben" : "Dein Termin ist fix"}: {result.service.name}, {formatWhen(result.start, tz)} bei {result.staff.name}</h2>
      {result.status === "requested" ? <p className={card.muted}>Das Geschäft bestätigt dir {moving ? "die neue Zeit" : "den Termin"}. Ohne Bestätigung verfällt die Anfrage nach dem Termin.</p> : null}
      <p className={card.muted}>{!view.shop.cancelDeadlineHours ? "Absagen geht kostenlos bis zum Termin." : passed(Date.parse(result.cancelDeadline)) ? <Call text={lateBooking(moving ? 0 : view.shop.maxReschedulesPerMonth)} phone={view.shop.phone} /> : `Kostenlos absagen bis ${formatWhen(result.cancelDeadline, tz)}.`}</p>
      <BookingPush base={base} scope={swScope} push={view.push} reload={reload} />
      <Link href={`/card/${encodeURIComponent(token)}`} className={buttonClassName({ block: true })}>Zur Karte</Link>
      {view.upcoming.length >= view.shop.maxOpenPerCard ? null : <Button variant="quiet" size="sm" onClick={reset}>Noch einen Termin buchen</Button>}
      {inProgress ? <Mine {...mineProps} part="line" /> : null}
    </section> : <section key={step} className={`booking-flow ${mix.panel} ${mix.pad} ${styles.arrive}`} aria-labelledby="booking-step-title">
      <div className={styles.head}>
        <h2 id="booking-step-title" ref={heading} tabIndex={-1} className={`${mix.h} ${styles.panelTitle}`}>{step === "service" && atLimit ? "Mehr Termine gehen gerade nicht" : moving && step === "day" ? "Neuen Tag wählen" : { service: "Leistung wählen", day: "Tag wählen", time: "Uhrzeit wählen", confirm: moving ? "Verschieben prüfen" : "Termin prüfen", done: "" }[step]}</h2>
        {step === "service" && atLimit ? null : <p className={styles.step}>{index} von {total}</p>}
      </div>
      {moving ? <p className={card.muted}>Bisher: {formatWhen(moving.start, tz)}, {moving.service.name}</p> : null}
      {service && step !== "service" && step !== "confirm" && !moving ? <p className={card.muted}>{service.name}, {durationLabel(service.durationMin)}, {formatPrice(service.priceMinor, service.priceFrom)}</p> : null}

      {step === "service" && atLimit ? <p className={card.muted}>{`Du hast schon ${view.upcoming.length === 1 ? "einen offenen Termin" : `${view.upcoming.length} offene Termine`}. Mehr gehen hier nicht gleichzeitig. Sag oben einen ab, dann geht ein neuer.`}</p>
        : step === "service" ? view.services.length ? <div className={styles.rewardList}>
        {view.services.map(s => <button key={s.id} type="button" className={styles.rewardRow} onClick={() => chooseService(s)}>
          <span className={styles.rewardText}><strong>{s.name}</strong><small>{durationLabel(s.durationMin)}</small></span>
          <span className={styles.price}>{formatPrice(s.priceMinor, s.priceFrom)}</span>
        </button>)}
      </div> : <p className={card.muted}><Call text="Das Geschäft hat noch keine Leistungen online. Ruf kurz an." phone={view.shop.phone} /></p> : null}

      {step === "day" ? <>
        {showStaff ? <div className={styles.staff} role="group" aria-label="Bei wem?">
          {[{ id: "", name: "Egal wer" }, ...staffForService].map(s => <button key={s.id} type="button" className={styles.chip} aria-pressed={staffId === s.id} onClick={() => chooseStaff(s.id)}>{s.name}</button>)}
        </div> : null}
        {slotsError ? <><p className={card.alert} role="alert">{slotsError}</p><Button variant="secondary" size="sm" onClick={() => service && void loadSlots(service, staffId, moving?.id)}>Noch mal laden</Button></>
          : !days ? <div className={styles.chips} aria-busy="true" aria-label="Freie Tage werden geladen.">{[0, 1, 2, 3, 4, 5].map(i => <Skeleton key={i} height={44} radius={14} />)}</div>
          : !days.length ? <>
            <p className={card.muted}><Call phone={view.shop.phone} text={showStaff && staffId && staffName(staffId) ? `Bei ${staffName(staffId)} ist in den nächsten ${range?.span ?? WINDOW} Tagen nichts frei. Wähl „Egal wer“.` : `In den nächsten ${range?.span ?? WINDOW} Tagen ist online nichts frei.${moreDays ? "" : " Ruf kurz im Geschäft an."}`} /></p>
            {moreDays}
          </>
          : <>
            <div className={styles.chips}>{shown.map(d => <button key={d.date} type="button" className={styles.chip} aria-pressed={day?.date === d.date} onClick={() => { setDay(d); go("time"); }}>{formatDay(d.date)}</button>)}</div>
            {!allDays && days.length > 7 ? <Button variant="quiet" size="sm" onClick={() => setAllDays(true)}>Weitere Tage</Button>
              : range?.end ? <p className={card.muted}>{range.span > view.shop.maxDaysAhead ? `Online geht es bis ${view.shop.maxDaysAhead} Tage im Voraus.` : `In den ${WINDOW} Tagen danach ist online nichts frei.`}</p> : moreDays}
          </>}
      </> : null}

      {step === "time" && day ? <>
        <p className={card.muted}>{formatDay(day.date)}{staffId && staffName(staffId) ? ` bei ${staffName(staffId)}` : ""}</p>
        <div className={styles.chips}>{day.slots.map(s => <button key={s.start + s.staffId} type="button" className={`${styles.chip} ${styles.time}`} aria-pressed={slot?.start === s.start} onClick={() => chooseSlot(s)}>{formatTime(s.start, tz)}</button>)}</div>
      </> : null}

      {step === "confirm" && slot ? <>
        {/* Design r2: facts 4 apart, then 24; name and phone, then 24; the button; fine print 8 under it; „Zurück“ 12 below. */}
        <div className={styles.facts}>
          {service && !moving ? <p className={card.muted}>{service.name}, {durationLabel(service.durationMin)}, {formatPrice(service.priceMinor, service.priceFrom)}</p> : null}
          <p className={styles.when}>{problem?.nextFree ? <s>{formatWhen(slot.start, tz)}</s> : <strong>{formatWhen(slot.start, tz)}</strong>}{staffName(slot.staffId) ? ` bei ${staffName(slot.staffId)}` : ""}</p>
        </div>
        {moving ? null : <div className={styles.group}>
          <TextField id="booking-name" required label="Dein Name" hint="Damit das Geschäft weiß, wer kommt." autoComplete="name" maxLength={60} value={contact.name} error={nameError} onChange={event => setContact({ ...contact, name: event.target.value })} />
          {showPhone ? <div className={styles.arrive}><TextField label="Telefon (freiwillig)" type="tel" autoComplete="tel" maxLength={30} value={contact.phone} onChange={event => setContact({ ...contact, phone: event.target.value })} /></div>
            : <Button variant="quiet" size="sm" onClick={() => setShowPhone(true)}>Telefon angeben</Button>}
        </div>}
        <div className={styles.after}>{submitBlocked ? problemBlock : <Button block loading={busy} onClick={() => void submit(slot.start, key)}>{moving ? "Hierhin verschieben" : "Termin buchen"}</Button>}</div>
        <div className={styles.fine}>
          {problem?.nextFree ? null : <p className={card.rules}>{!view.shop.cancelDeadlineHours ? "Absagen geht kostenlos bis zum Termin." : deadlinePassed ? <Call text={lateBooking(moving ? 0 : view.shop.maxReschedulesPerMonth)} phone={view.shop.phone} /> : `Kostenlos absagen bis ${formatWhen(new Date(Date.parse(slot.start) - view.shop.cancelDeadlineHours * 3_600_000).toISOString(), tz)}. Später geht es auch, zählt dann als kurzfristige Absage.`}</p>}
          {/* Design r3: the house Disclosure (Reveal: rows 0fr → 1fr), with a real button that says whether it is open. */}
          <button type="button" className={styles.rulesToggle} aria-expanded={rulesOpen} aria-controls="booking-rules" onClick={() => setRulesOpen(open => !open)}>Regeln des Geschäfts<ChevronDown size={20} aria-hidden="true" /></button>
          <Reveal open={rulesOpen} gap="var(--space-2)"><div id="booking-rules" className={styles.rulesBody}>
            {/* The owner's own words change only to add the shop's number, never to reword them. */}
            {ownTerms ? <p className={card.rules}>{view.shop.phone ? <Call text={view.shop.termsText} phone={view.shop.phone} /> : view.shop.termsText}</p> : null}
            <p className={card.rules}>{view.shop.maxReschedulesPerMonth > 0 ? `Verschieben: bis zu ${view.shop.maxReschedulesPerMonth}-mal im Monat, bis zur Absagefrist.` : "Verschieben geht online nicht; sag ab und buch neu."}</p>
            {view.shop.autoConfirm ? null : <p className={card.rules}>Das Geschäft bestätigt deinen Termin, dann ist er fix.</p>}
            {view.shop.noShowBlockAfter > 0 ? <p className={card.rules}>Nach {missedPhrase(view.shop.noShowBlockAfter)} ohne Absage in 12 Monaten sind die Online-Termine für deine Karte pausiert.</p> : null}
          </div></Reveal>
        </div>
      </> : null}

      {problem && !(step === "confirm" && submitBlocked) ? problemBlock : null}
      {/* D3 (Design, 22 Nov; H0): while a booking runs, „Meine Termine“ folds to one line at the step's foot, inside its panel. */}
      {inProgress ? <Mine {...mineProps} part="line" /> : null}

    </section>}
    {inProgress ? <Mine {...mineProps} part="panel" /> : null}
  </CustomerShell>;
}

/** Upcoming appointments with move and cancel, then the last past ones. One line when there are none. */
// `cancelled` lives in the flow: Mine moves between two places in the page (and remounts) when a booking starts or ends.
function Mine({ view, base, scope, reload, onMove, offerPush, collapsed = false, part, expanded = false, onToggle, cancelled = null, onCancelled }: { view: Enabled; base: string; scope: string; reload: () => Promise<void>; onMove?: (appointment: Appointment) => void; offerPush: boolean; collapsed?: boolean;
  /** Folded (H0, Design r2 on #425): the line is the step's or done panel's last line; the list opens as its own panel after it. */ part?: "line" | "panel"; expanded?: boolean; onToggle?: () => void;
  cancelled?: { id: string; text: string } | null; onCancelled?: (id: string, text: string) => void }) {
  const past = view.past.filter(a => a.id !== cancelled?.id);
  const tz = view.shop.timezone;
  const [confirming, setConfirming] = useState<{ id: string; late: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  // Closing the question removes the focused button; the heading takes the focus so it is not lost to the page.
  const closeConfirm = () => { setConfirming(null); title.current?.focus(); };

  async function cancel(id: string) {
    setBusy(true); setError("");
    try { const gone = view.upcoming.find(a => a.id === id); await post(`${base}/appointments/${id}/cancel`, {}); closeConfirm(); await reload(); onCancelled?.(id, gone ? `Abgesagt: ${formatWhen(gone.start, tz)}` : "Abgesagt"); }
    catch (cause) {
      const code = (cause as Failure).code ?? "";
      // The question closes under the answer (Design, #454). NOT_FOUND here means the appointment or the card is gone, not
      // online booking as a whole: the list reloads and says what is left.
      closeConfirm();
      setError(code === "NOT_FOUND" ? problemFor({ code: "STALE" }, view).text : problemFor(cause, view).text);
      if (["STALE", "TOO_LATE", "NOT_FOUND"].includes(code)) void reload();
    }
    finally { setBusy(false); }
  }

  // Folded, it lives inside the step's or the done panel, so it is no panel of its own there.
  const panel = <section className={`booking-mine ${mix.panel} ${mix.pad}`} aria-labelledby="booking-mine-title">
    <h2 id="booking-mine-title" ref={title} tabIndex={-1} className={`${mix.h} ${styles.panelTitle}`}>Meine Termine</h2>
    {/* Design r3: the cancel's status line sits under the heading; the row it names leaves „Zuletzt“ for this visit. */}
    {cancelled ? <p className={`${card.muted} ${styles.arrive}`} role="status">{cancelled.text}</p> : null}
    {!view.upcoming.length && !view.past.length ? <p className={card.muted}>Noch keine Termine. Such dir unten einen aus.</p> : null}
    {view.upcoming.length ? <ul className={styles.list}>{view.upcoming.map(a => {
      return <li key={a.id}>
        <p className={styles.when}><strong>{formatWhen(a.start, tz)}</strong> {a.status === "requested" ? <Badge tone="warning">angefragt</Badge> : null}</p>
        <p className={card.muted}>{a.service.name} bei {a.staff.name}</p>
        {confirming?.id === a.id ? <div className={`${card.closeConfirm} ${styles.arrive}`}>
          <p><strong>{`Termin am ${formatWhen(a.start, tz)} absagen?`}</strong></p>
          <p>{confirming.late ? "Die kostenlose Absagefrist ist vorbei. Absagen geht trotzdem, das Geschäft sieht es als kurzfristige Absage." : `Kostenlos, die Frist läuft bis ${formatWhen(a.cancelDeadline, tz)}.`}</p>
          <div className={styles.actions}>
            <Button variant="danger" size="sm" loading={busy} onClick={() => void cancel(a.id)}>Ja, absagen</Button>
            <Button variant="secondary" size="sm" autoFocus onClick={closeConfirm}>Behalten</Button>
          </div>
        </div> : <>
          {onMove && !a.canReschedule && view.shop.maxReschedulesPerMonth > 0 && passed(Date.parse(a.cancelDeadline)) && !passed(Date.parse(a.start)) ? <p className={card.muted}><Call text={lateBooking(view.shop.maxReschedulesPerMonth)} phone={view.shop.phone} /></p> : null}
          {a.canReschedule && onMove && view.reschedulesLeft === 0 ? <p className={card.muted}>Diesen Monat hast du schon {view.shop.maxReschedulesPerMonth}-mal verschoben. Sag ab und buch neu.</p> : null}
          <div className={styles.actions}>
            {a.canReschedule && onMove && view.reschedulesLeft > 0 ? <Button variant="secondary" size="sm" onClick={() => onMove(a)}>Verschieben</Button> : null}
            {a.canCancel ? <Button variant="secondary" size="sm" onClick={() => { setError(""); setConfirming({ id: a.id, late: Date.now() >= Date.parse(a.cancelDeadline) }); }}>Absagen</Button> : null}
          </div>
        </>}
      </li>;
    })}</ul> : null}
    {error ? <p className={card.alert} role="alert"><Call text={error} phone={view.shop.phone} /></p> : null}
    {offerPush && (view.upcoming.length || view.push.subscribed || view.push.rebookConsent) ? <BookingPush base={base} scope={scope} push={view.push} reload={reload} /> : null}
    {past.length ? <>
      <h3 className={mix.h}>Zuletzt</h3>
      <ul className={styles.list}>{past.map(a => <li key={a.id}><p className={card.muted}>{formatWhen(a.start, tz)}, {a.service.name}: {PAST[a.status]}{a.lateCancel ? " (kurzfristig)" : ""}</p></li>)}</ul>
    </> : null}
  </section>;
  if (!collapsed) return panel;
  if (!view.upcoming.length && !cancelled) return null;
  // Design r3: folded under the step, „ansehen“ opens the list in the house Disclosure (Reveal), and closes it again.
  if (part === "line") return view.upcoming.length ? <p className={styles.mineLine}><button type="button" className={styles.rulesToggle} aria-expanded={expanded} aria-controls="booking-mine" onClick={onToggle}><span>{view.upcoming.length === 1 ? "1 offener Termin" : `${view.upcoming.length} offene Termine`} · <span className={styles.keep}>{expanded ? "ausblenden" : "ansehen"}<ChevronDown aria-hidden="true" /></span></span></button></p> : null;
  return <Reveal open={expanded || !view.upcoming.length} gap="var(--space-4)"><div id="booking-mine">{panel}</div></Reveal>;
}
