"use client";

import { weekLine } from "./week-line";
import Link from "next/link";
import { CalendarDays, ChartColumn, Check, ChevronRight, CircleCheck, CircleHelp, CreditCard, Gift, ListChecks, Undo2, UserPlus, Users } from "lucide-react";
import { useEffect, useId, useState, useSyncExternalStore, type CSSProperties } from "react";
import type { MeResponse } from "@/components/client-api";
import { MixCard } from "@/components/customer/mix-card";
import { PointsThumb } from "@/components/customer/points-thumb";
import { cx } from "@/components/ui/cx";
import { MixChip, mixButton, mixStyles as mix, MixTile } from "@/components/ui/mix";
import { merchantPalette } from "@/components/ui/merchant-color";
import { NumberRoll } from "@/components/ui/number-roll";
import { boardCacheKey, readBoardCache, standLabel, writeBoardCache, type BoardData } from "@/lib/board-cache";
import type { LocationAnalytics, MerchantSpend, SpendFigures } from "@/lib/merchant-analytics";
import { daysBetween, greeting, headline, localNow, quietDays } from "@/lib/overview-day";
import type { LaunchReadiness } from "@/lib/readiness";
import type { RetentionSummary } from "@/lib/retention";
import { retentionCustomerHref } from "@/lib/retention-links";
import { formatMinor, SPEND_COPY } from "@/lib/spend-copy";
import { CancellationNotice } from "./cancellation-notice";
import { ABO_WAIT, joinUrlOf, openCounterSign, SIGN_FAILED, SIGN_NOTE } from "./join-card";
import { BigMoney, BoardPlaceholder, BonusOffBand, BookPlaceholder, FactsPlaceholder, Brought, CardStock, DemoDataChip, Diary, EmptyStrip, Facts, FactsHelp, NextBandPlaceholder, NextPanel, Strip, type NextAction, type Tile } from "./overview-board";
import s from "./overview.module.css";
import { buildInsights, campaignDrafts, WINBACK_HREF, type ReferralRow, type WinbackState } from "./retention-insights";
import { shopZone } from "@/lib/german-date";
import { useOwner } from "./owner-context";
import { nf, OwnerIcon } from "./owner-ui";
import { useLoad, type Loadable } from "./use-load";

/*
 * The Übersicht, direction D (ENG-085, founder 24 Oct; Design's spec v2, Marketing's copy of 24 Oct), drawn in the founder's
 * mix (ENG-260, approved 17 Nov): the greeting, F's „Als Nächstes“ with the next step and the milestone, then C's page: the
 * board with the week chart, the figure rows for the last 30 days, „Vorschlag“, the diary. Everything is about the active location.
 */

const unitOf = (me: MeResponse) => me.programType === "points" ? "Punkte" : "Stempel";
const NBSP = "\u00a0";
const STRIP_CAPTION = "Buchungen an diesem Standort · letzte 7 Tage";
const OFFLINE_LINE = "Lädt, sobald die Verbindung wieder da ist.";
/** Q-81 (founder, open): false = a shop without till amounts leads with bookings; true = it shows the „geschätzt“ estimate or asks for the average. */
const ESTIMATES_ON_BOARD = false;
const AVERAGE_HREF = "/merchant/program";
const ASK_KEY = "loynara:average-ask-hidden-until";
const MILESTONES = [100, 50, 25, 10, 1];
const MILESTONE_KEY = "loynara:milestones-seen";
// Steps Loynara cannot check (NFC acceptance) or that do not apply are never ticked, only named (readiness.ts).
const STEP_STATUS: Record<LaunchReadiness["steps"][number]["status"], string> = { done: "erledigt", todo: "offen", external: "außerhalb von Loynara", not_applicable: "nicht nötig" };

// The last answer, so a return to the Übersicht greets at once; per user, so the next person never gets this name.
let greeted: { userId: string; name: string } | null = null;
/**
 * The signed-in person's first name, if the account has one (never the shop's name); null until the account read has
 * answered, so the greeting is written once and never rewritten with the name.
 */
function useFirstName(userId: string): string | null {
  const [session] = useLoad<{ user?: { name?: string | null } } | null>("/api/auth/get-session");
  const answered = session.state !== "loading";
  const name = session.state === "ok" ? session.data?.user?.name?.trim() ?? "" : "";
  const first = name.includes("@") ? "" : name.split(/\s+/)[0] ?? "";
  useEffect(() => { if (answered) greeted = { userId, name: first }; }, [answered, userId, first]);
  return answered ? first : greeted?.userId === userId ? greeted.name : null;
}

const onStorage = (notify: () => void) => { window.addEventListener("storage", notify); return () => window.removeEventListener("storage", notify); };
const readStorage = (key: string) => () => { try { return window.localStorage.getItem(key); } catch { return null; } };

export function Overview() {
  const owner = useOwner();
  const me = owner.me as MeResponse;
  // Until the first booking at this location, the board guides the set-up (spec §2.4).
  return (me.stats?.awards ?? 0) === 0 ? <EmptyShop me={me} /> : <ActiveBusiness me={me} />;
}

/**
 * Days without a booking for the quiet-week rules (7+), or "over90" when the read's 90 days hold none although the
 * programme ran longer (CTO option B). A programme younger than that with no booking left (say, one corrected) is not quiet.
 */
export function quietOf(a: Pick<LocationAnalytics, "lastBookingOn" | "programStartedOn" | "today">): number | "over90" | null {
  if (a.lastBookingOn) return quietDays(a.lastBookingOn, a.today);
  return a.programStartedOn && daysBetween(a.programStartedOn, a.today) > 90 ? "over90" : null;
}

/** One line on today's appointments, only where online booking is set up (the day read says so); links to the day view. */
/** D5 (Design, 22 Nov): today's appointments as one row in a panel, the daily way into Termine; gone at 0 and 0. */
function TodayAppointments() {
  const booking = useOwner().me?.bookingShown === true;
  const [day] = useLoad<{ appointments: { status: string }[]; pendingRequests: number; bookingEnabled: boolean | null }>(booking ? "/api/merchant/booking/day" : null);
  if (!booking || day.state !== "ok" || day.data.bookingEnabled === null) return null;
  const n = day.data.appointments.filter(a => !a.status.startsWith("cancelled")).length, m = day.data.pendingRequests;
  if (!n && !m) return null;
  return <section className={cx(mix.panel, "ow-arrive")} aria-label="Termine">
    <Link className={mix.row} data-lead="tile" href="/merchant/termine">
      <MixTile><CalendarDays size={20} aria-hidden="true" /></MixTile>
      <span className={mix.body}><span className={mix.text}><b>{n ? `Heute: ${n === 1 ? "1 Termin" : `${n} Termine`}` : "Heute: keine Termine"}</b>
        {m > 0 && <MixChip warm>{m === 1 ? "1 Anfrage wartet auf dich" : `${m} Anfragen warten auf dich`}</MixChip>}</span>
        <ChevronRight className={mix.chev} size={20} aria-hidden="true" /></span>
    </Link>
  </section>;
}

/* ───────────── Active business ───────────── */

function ActiveBusiness({ me }: { me: MeResponse }) {
  const { locations } = useOwner();
  const isOwner = me.role === "owner";
  // The demo environment withholds the euro board (pilot-surfaces „revenue“): the board leads with the card stock instead.
  const spendShown = isOwner && !me.hiddenSurfaces?.includes("revenue");
  const [analytics, reloadAnalytics] = useLoad<LocationAnalytics>(`/api/merchant/analytics/location?locationId=${encodeURIComponent(me.locationId)}`);
  // Euros are owner-only (the spend read refuses everyone else); the Leitung's board leads with their card stock.
  const [spend, reloadSpend] = useLoad<MerchantSpend>(spendShown ? "/api/merchant/spend" : null);
  const [retention, reloadRetention] = useLoad<RetentionSummary>(`/api/merchant/retention?days=30&locationId=${encodeURIComponent(me.locationId)}`);
  const [referrals] = useLoad<{ referrals: ReferralRow[] }>(isOwner ? `/api/merchant/referrals?programSlug=${encodeURIComponent(me.programSlug)}` : null);
  const [readiness] = useLoad<LaunchReadiness>("/api/merchant/readiness");
  const firstName = useFirstName(me.userId);
  const [signError, setSignError] = useState("");
  const [signed, setSigned] = useState<"busy" | "opened" | "downloaded" | null>(null);

  const failed = [analytics, spend, retention].some(state => state.state === "error");
  const reload = () => { reloadAnalytics(); reloadSpend(); reloadRetention(); };
  // The cold load: the board and the rows wait for their own three reads; the band waits for every read it is chosen
  // from. Its place is kept by a band-shaped placeholder meanwhile, so a band that comes later pushes nothing down.
  const ready = [analytics, spend, retention].every(state => state.state !== "loading");
  const answered = ready && [referrals, readiness].every(state => state.state !== "loading");
  const a = ready && analytics.state === "ok" ? analytics.data : null;
  const r = ready && retention.state === "ok" ? retention.data : null;
  // The band's slot: there from a cold load's first paint, taken away 250 ms after the reads answered without a band
  // (it closes in place meanwhile). A screen that opens with its reads already answered never shows it.
  // A-M6: an ending programme is not asked to grow; like „Als Nächstes“, no milestone sign and no bonus suggestion or link.
  // Neither the panel nor the band can show then, so no slot is kept for them either (Design, #445).
  const ending = !!me.cancellationEndDate;
  const [slot, setSlot] = useState(!answered && !failed && !ending);
  const slotCloses = answered || failed;
  useEffect(() => { if (!slot || !slotCloses) return; const timer = setTimeout(() => setSlot(false), 250); return () => clearTimeout(timer); }, [slot, slotCloses]);
  const live = a && (spendShown ? spend.state === "ok" : r) ? boardOf(a, spendShown && spend.state === "ok" ? spend.data : null, r, me.locationId) : null;
  const cacheKey = boardCacheKey(me.userId, me.locationId);
  const liveJson = live ? JSON.stringify(live) : null;
  useEffect(() => { if (liveJson) writeBoardCache(cacheKey, { at: new Date().toISOString(), board: JSON.parse(liveJson) as BoardData }); }, [cacheKey, liveJson]);
  const storedBoard = useSyncExternalStore(onStorage, readStorage(cacheKey), () => null);
  const cached = readBoardCache(storedBoard);
  // Numbers older than 7 days (or unreadable) leave the device as soon as the page finds them (Reviewer N-3).
  const staleBoard = storedBoard !== null && cached === null;
  useEffect(() => { if (staleBoard) try { window.localStorage.removeItem(cacheKey); } catch { /* storage blocked: nothing to remove */ } }, [staleBoard, cacheKey]);
  // A failed read retries on its own when the page comes back into view or the connection returns.
  useEffect(() => {
    if (!failed) return;
    const retry = () => { if (document.visibilityState === "visible") reload(); };
    document.addEventListener("visibilitychange", retry);
    window.addEventListener("online", retry);
    return () => { document.removeEventListener("visibilitychange", retry); window.removeEventListener("online", retry); };
  });

  // A failed read shows the last numbers this device loaded, with their „Stand …“; the error card only without them.
  const board = failed ? cached?.board ?? null : live;
  const timezone = board?.timezone ?? locations.find(location => location.id === me.locationId)?.timezone ?? "Europe/Berlin";
  const hello = `${greeting(localNow(new Date(), timezone).hour)}${firstName ? `, ${firstName}` : ""}`;
  const quiet = a ? quietOf(a) : null;
  const gap = a && typeof quiet === "number" && a.lastBookingOn ? { from: shiftDay(a.lastBookingOn, 1), to: shiftDay(a.today, -1) } : null;
  const news = board ? headline({ days: board.days, lastBookingOn: board.lastBookingOn, today: board.today, fullTwoWeeks: board.fullTwoWeeks, everBooked: board.over90 }) : null;
  const sign = () => {
    if (signed === "busy") return; // a second tap would open a second tab
    setSignError(""); setSigned("busy");
    openCounterSign(me).then(setSigned, cause => { setSigned(null); setSignError(cause instanceof Error ? cause.message : SIGN_FAILED); });
  };
  const next = failed || !answered ? null : nextStep({ me, retention, referrals: referrals.state === "ok" ? referrals.data.referrals : null, readiness, winback: a?.winback ?? null, quiet, sign });
  const milestone = useMilestone(me.locationId, ending ? 0 : me.stats?.members ?? 0);
  // ENG-095, owner only (the spend read): the block once this location had a brought customer in 90 days, a true 0
  // included; before that the bonus band while the bonus is off, else nothing. A failed read shows neither. The all-card
  // bookings are the board's and the Buchungen tile's number, so the screen shows one figure for one fact. Euros only while
  // the board's are exact: with part estimated, the board's total and the till amounts would be two totals (fault 17).
  const owned = spendShown && !failed && spend.state === "ok" ? spend.data : null;
  const here = a ? owned?.locations.find(row => row.locationId === me.locationId) : undefined;
  const brought = !owned || !here || !a ? null
    : here.brought ? <Brought brought={here.brought} currency={owned.currency} all={here.brought.revenue && here.recent.realMinor > 0 && here.recent.estimatedMinor === 0 ? formatMinor(here.recent.realMinor, owned.currency) : SPEND_COPY.bookings(a.current.qualifyingCheckouts)} />
      // The suggestion stands once (Design): when „Als Nächstes“ already offers the bonus, „Vorschlag“ is left out.
      // F1 (Design, decision 36): only while a card is 30+ days gone; with nobody to win back it would be a standing ask.
      // Only once „Als Nächstes“ is chosen (answered): before that it cannot yet say it offers the bonus, and the band would flash.
      : answered && !ending && a.winbackSetting?.enabled === false && (r?.drifting ?? 0) > 0 && !offersBonus(next?.action) ? <BonusOffBand href={WINBACK_HREF} /> : null;

  const signFailed = signError && <p className={cx("ow-error ow-qerror", s.signError)} role="alert"><OwnerIcon name="alert" size={20} />{signError}</p>;
  // „Als Nächstes“ shows once the reads it is chosen from answered (its slot holds the place until then).
  const panel = (next !== null || milestone !== null) && (answered || failed) && !(failed && !board);
  // A ready reward leads with the card's thumbnail, full, in the shop's colour: a points card drawn at the reward's cost.
  const thumb = next?.kind === "reward-ready"
    ? <span className={s.thumb} style={merchantPalette(me.brandColor ?? "", "light").cssVars as CSSProperties}>{me.programType === "points" ? <PointsThumb balance={me.rewardCost} cost={me.rewardCost} />
      : <MixCard size="thumb" businessName={me.businessName} locationName={me.locationName} programType="stamps" balance={me.rewardCost} reward={{ id: "", title: me.rewardTitle, cost: me.rewardCost }} />}</span> : undefined;
  // The board leads with bookings when the shop has no till amounts: then the Buchungen row would repeat its figure.
  const bookingsBoard = !!board?.spend && !boardEuros(board.spend.figures);
  // While the ENG-095 block shows, its win-back line replaces „Wiedergekommen“: one screen, one win-back number (Design).
  const tiles = a ? tilesOf(a, { owner: isOwner, stats: me.stats, bookingsHref: r ? retentionCustomerHref(r, "recent") : null, bonusHref: ending ? null : WINBACK_HREF }).filter(tile => tile.key !== "back" || !here?.brought) : [];

  return (
    <div className={cx("ow-page", s.page)}>
      <div className="ow-dash-notice ow-stack"><CancellationNotice me={me} /></div>
      {/* The greeting is the page's h1 (Design, 30 Oct); the hidden page name leads what a screen reader hears. */}
      {/* Until the name is known the greeting's line is kept free, so the heading is written once. */}
      {firstName === null ? <div className={cx("ow-hello", s.hello)} aria-hidden="true">{NBSP}</div> : <h1 className={cx("ow-hello", s.hello)}><span className="ow-sr">Übersicht: </span>{hello}</h1>}
      <div className={mix.stack}>
        {panel ? <NextPanel next={next} lead={thumb ? { kind: "card", node: thumb } : next ? { kind: "tile", node: <MixTile tone="mute">{stepIcon(next.kind)}</MixTile> } : undefined} milestone={milestone} onSign={sign} /> : slot && <NextBandPlaceholder closing={slotCloses} />}
        {/* The Tresenschild's error sits under the panel that started the download. */}
        {signFailed}
        <p className={cx("ow-muted", s.signError)} role="status">{signed === "opened" || signed === "downloaded" ? SIGN_NOTE[signed] : null}</p>
        <TodayAppointments />
        <section className={cx(mix.sec, s.sec)} aria-labelledby="ow-days-title" aria-busy={!board && !failed} data-single={board && !brought ? "" : undefined}>
          <div className={cx(mix.secHead, s.head)}><h2 id="ow-days-title" className={mix.h}>Letzte 30 Tage an diesem Standort{a && firstWeeks(a) && <span className={s.titleNote}>{` · ${firstWeeks(a)}`}</span>}</h2>{!failed && tiles.length > 0 && <FactsHelp title="Letzte 30 Tage an diesem Standort" tiles={tiles} />}</div>
          {failed && !board ? <ErrorCard reload={reload} />
            : <section className={cx(mix.panel, mix.pad, s.book)} data-ow="board" aria-label={!spendShown ? "Karten an deinem Standort, letzte 30 Tage" : !board?.spend || boardEuros(board.spend.figures) ? "Umsatz deiner Loynara-Kunden, letzte 30 Tage" : "Buchungen, letzte 30 Tage"} aria-busy={!board}>
              {me.hiddenSurfaces?.includes("revenue") && <p><DemoDataChip /></p>}
              {board && bookingsBoard && <h3 className={s.kicker}><ChartColumn size={16} aria-hidden="true" focusable="false" />Buchungen</h3>}
              {!board ? <BookPlaceholder caption={STRIP_CAPTION} /> : <>
                <div>{board.spend ? <OwnerNumber spend={board.spend} bookings={board.bookings} /> : board.stock && <>
                  <p className="ow-board-big"><NumberRoll value={board.stock.recent}>{nf.format(board.stock.recent)}</NumberRoll>{NBSP}<small>von {nf.format(board.stock.openCards)}</small></p>
                  <p className="ow-board-sub">Karten mit Buchung, letzte 30 Tage</p>
                  <CardStock recent={board.stock.recent} drifting={board.stock.drifting} never={board.stock.never} />
                </>}</div>
                {/* ENG-210: the week in words, as the chart's heading (Design, 10 Nov). The chart marks the same days. */}
                {!failed && a?.week && <p className="ow-week-line">{weekLine(a.week)}</p>}
                <Strip days={board.days} caption={STRIP_CAPTION} today={failed || board.todayBookings === undefined ? undefined : { date: board.today, bookings: board.todayBookings }} week={!failed && a?.week ? { from: a.week.from, line: weekLine(a.week) } : undefined} />
                {news && <p className={s.foot}>{news}</p>}
                {failed && cached && <p className={s.offline} role="status">{standLabel(cached.at, new Date(), timezone)}</p>}
              </>}
            </section>}
          {failed ? <p className={cx(s.offline, s.off)}>{OFFLINE_LINE}</p> : !a ? <FactsPlaceholder /> : <Facts note={firstWeeks(a)} tiles={tiles.filter(tile => tile.key !== "bookings" || !bookingsBoard)} />}
          {brought}
          {/* The diary comes with its data: a heading over „Lädt …“ stood a screen higher than the diary lands. */}
          {/* Nothing in the read's days and no gap row (over 90 days quiet): no heading over nothing. */}
          {!failed && a && (a.diary.length > 0 || gap) && <Diary diary={a.diary} today={a.today} unit={unitOf(me)} gap={gap} />}
        </section>
      </div>
    </div>
  );
}

/** The board's numbers, the only part of the page kept on this device (board-cache.ts). */
export function boardOf(a: LocationAnalytics, spend: MerchantSpend | null, r: RetentionSummary | null, locationId: string): BoardData {
  return {
    // Today's count comes from the diary of the same read (it reaches to now); the day series ends yesterday by rule.
    timezone: a.timezone, today: a.today, days: a.days, todayBookings: a.diary.find(day => day.date === a.today)?.bookings ?? 0, lastBookingOn: a.lastBookingOn, fullTwoWeeks: a.fullTwoWeeks, over90: quietOf(a) === "over90", bookings: a.current.qualifyingCheckouts,
    spend: spend ? { currency: spend.currency, figures: locationSpend(spend, locationId) } : undefined,
    stock: !spend && r ? { recent: r.recent, openCards: r.openCards, drifting: r.drifting, never: r.never } : undefined,
  };
}

/** The muted tile's icon for a next step, so every „Als Nächstes“ row has a lead (Design, 18 Nov): cards away and other
 * observations the users, a quiet week the calendar, an open set-up step the list. */
const stepIcon = (kind: string) => kind === "quiet" ? <CalendarDays size={20} aria-hidden="true" /> : kind.startsWith("setup:") ? <ListChecks size={20} aria-hidden="true" /> : <Users size={20} aria-hidden="true" />;

/** Whether a next step's action is the win-back bonus switch, so the page offers it once. */
const offersBonus = (action: NextAction | undefined) => !!action && "href" in action && action.href === WINBACK_HREF;

const shiftDay = (date: string, by: number) => new Date(new Date(`${date}T12:00:00Z`).getTime() + by * 86_400_000).toISOString().slice(0, 10);

/** The active location's 30 days in the spend read (the board is about this location, spec §1). */
const locationSpend = (spend: MerchantSpend, locationId: string): SpendFigures => spend.locations.find(row => row.locationId === locationId)?.recent ?? spend.overall.recent;
/** Euros lead when bookings carried till amounts; an average-only estimate leads only behind the Q-81 switch. */
const boardEuros = (f: SpendFigures) => f.realMinor > 0 || (ESTIMATES_ON_BOARD && f.averagePerVisitMinor !== null);

function OwnerNumber({ spend, bookings }: { spend: NonNullable<BoardData["spend"]>; bookings: number }) {
  const f = spend.figures;
  const [askHidden, hideAsk] = useHiddenAsk();
  const [why, setWhy] = useState(false);
  const whyId = useId();
  if (boardEuros(f)) {
    const exact = f.estimatedMinor === 0;
    return <>
      <BigMoney text={formatMinor(f.spentMinor, spend.currency)} />
      {/* An estimate says so in a neutral chip under the number; the sub-line stays the same (Design, 30 Oct). */}
      {!exact && <p className="ow-board-est"><span className="ow-chip ow-chip--info">{f.realMinor === 0 ? "geschätzt" : "teils geschätzt"}</span></p>}
      {/* The „?“ ends the sub-line (no break before it); its sentence opens below. */}
      <p className="ow-board-sub">Umsatz deiner Loynara-Kunden, 30 Tage{NBSP}<button type="button" className="ow-board-q" aria-expanded={why} aria-controls={whyId} onClick={() => setWhy(open => !open)}><CircleHelp size={22} aria-hidden="true" /><span className="ow-sr">So zählen wir den Umsatz</span></button></p>
      <p id={whyId} className="ow-board-help" hidden={!why}>{exact ? "Summe der Kassenbeträge, die dein Team bei Loynara-Buchungen eingegeben hat. Bonuspunkte zählen nicht." : "Buchungen × dein Durchschnittsbon. Darum steht „geschätzt“ dabei."}</p>
    </>;
  }
  return <>
    {/* The kicker „Buchungen“ names the figure (C). */}
    <p className={s.fig}><NumberRoll value={bookings}>{nf.format(bookings)}</NumberRoll></p>
    <p className={mix.sub}>letzte 30 Tage, Korrekturen abgezogen</p>
    {ESTIMATES_ON_BOARD && f.averagePerVisitMinor === null && !askHidden && <div className="ow-board-ask">
      <p>Für den Umsatz deiner Loynara-Kunden fehlt nur dein Durchschnittsbon.</p>
      <div className="ow-board-actions"><Link className="ow-btn ow-btn--secondary ow-btn--sm" href={AVERAGE_HREF}>Durchschnittsbon eintragen</Link><button type="button" className="ow-board-textbtn" onClick={hideAsk}>Nicht jetzt</button></div>
    </div>}
  </>;
}

const readAskHidden = () => { try { return Number(window.localStorage.getItem(ASK_KEY) ?? 0) > Date.now(); } catch { return false; } };
const readMilestones = () => { try { return window.localStorage.getItem(MILESTONE_KEY) ?? ""; } catch { return "-"; } };

/** „Nicht jetzt“ hides the average ask for 30 days in this browser (spec §2.2); without storage the ask simply stays. */
function useHiddenAsk(): [boolean, () => void] {
  const stored = useSyncExternalStore(onStorage, readAskHidden, () => false);
  const [dismissed, setDismissed] = useState(false);
  return [stored || dismissed, () => {
    setDismissed(true);
    try { window.localStorage.setItem(ASK_KEY, String(Date.now() + 30 * 86_400_000)); } catch { /* storage blocked: hidden until reload */ }
  }];
}

/**
 * The highest card milestone the location reached that this browser has not shown (`seen`: the stored list); null
 * without storage ("-": server render or blocked storage), so the card can never repeat on every visit.
 */
export function milestoneToShow(cards: number, seen: string, locationId: string): number | null {
  const reached = MILESTONES.find(milestone => cards >= milestone) ?? null;
  return reached !== null && seen !== "-" && !seen.split(",").includes(`${locationId}:${reached}`) ? reached : null;
}

/** The milestone to show now, marked as shown once it is on screen (spec §6.3; v1 keeps it in this browser). */
function useMilestone(locationId: string, cards: number): number | null {
  const seen = useSyncExternalStore(onStorage, readMilestones, () => "-");
  const show = milestoneToShow(cards, seen, locationId);
  // Marking it as shown makes the next render read „seen“; the card that is on screen stays until the page is left.
  const [kept, setKept] = useState<number | null>(null);
  if (show !== null && kept === null) setKept(show);
  useEffect(() => {
    if (show === null) return;
    try { window.localStorage.setItem(MILESTONE_KEY, [...seen.split(",").filter(Boolean), `${locationId}:${show}`].join(",")); } catch { /* shown this once anyway */ }
  }, [show, seen, locationId]);
  return kept ?? show;
}

/**
 * The four tiles (spec §1.3, copy T0–T6, Q1–Q4). A tile whose event never happened at this location shows „–“ and when it
 * will appear (lifetime counts from /api/me); a real 0 after earlier activity stays 0. The page only shows after the first
 * booking, so the Buchungen tile always has a number. Notes: „vorher N“ once there is a full previous period (O7), else
 * what was counted; in the programme's first 14 days always what was counted, and the section head says which week. Only the Buchungen tile links to a Kunden
 * filter that exists today; the others come with ENG-086.
 */
/** „erste Woche“ or „zweite Woche“ in the programme's first 14 days: said once, in the head over the four rows. */
export function firstWeeks(a: Pick<LocationAnalytics, "programStartedOn" | "today">): string | undefined {
  const since = a.programStartedOn ? daysBetween(a.programStartedOn, a.today) : null;
  return since === null || since >= 14 ? undefined : since < 7 ? "erste Woche" : "zweite Woche";
}

export function tilesOf(a: LocationAnalytics, options: { owner: boolean; stats?: MeResponse["stats"]; bookingsHref: string | null; bonusHref: string | null }): Tile[] {
  const young = firstWeeks(a) !== undefined;
  const note = (key: "qualifyingCheckouts" | "newCards" | "winbacks" | "redemptions", plain: string) => !young && a.previous ? `vorher ${nf.format(a.previous[key])}` : plain;
  const bonusOn = a.winbackSetting?.enabled ?? false;
  const bonusOff = options.owner && options.bonusHref ? <Link className="ow-link ow-link--block" href={options.bonusHref}><span>Willkommen-zurück-Bonus ist aus</span></Link> : "Willkommen-zurück-Bonus ist aus";
  const noCards = options.stats?.members === 0, noRewards = options.stats?.redemptions === 0;
  return [
    { key: "bookings", icon: CircleCheck, label: "Buchungen", value: nf.format(a.current.qualifyingCheckouts), note: note("qualifyingCheckouts", "an der Kasse bestätigt"), help: "Jede bestätigte Buchung an der Kasse, Korrekturen abgezogen.", href: options.bookingsHref ?? undefined },
    { key: "cards", icon: CreditCard, label: "Neue Karten", value: noCards ? "–" : nf.format(a.current.newCards), note: noCards ? "erscheint mit der ersten Anmeldung" : note("newCards", "erstmals angemeldet"), help: "Karten, die sich in diesem Zeitraum zum ersten Mal angemeldet haben." },
    { key: "back", icon: Undo2, label: "Wieder\u00adgekommen", value: bonusOn ? nf.format(a.current.winbacks) : "–", note: bonusOn ? note("winbacks", "mit Willkommen-zurück-Bonus") : bonusOff,
      help: `Karten, die nach über ${a.winbackSetting?.days ?? 30} Tagen wiederkamen und den Willkommen-zurück-Bonus bekamen.` },
    { key: "rewards", icon: Gift, label: "Prämien eingelöst", value: noRewards ? "–" : nf.format(a.current.redemptions), note: noRewards ? "erscheint nach der ersten Einlösung" : note("redemptions", "an der Kasse"), help: "Prämien, die dein Team an der Kasse eingelöst hat." },
  ];
}

const cardsText = (n: number, one: string, many: string) => n === 1 ? `1${NBSP}Karte ${one}` : `${nf.format(n)}${NBSP}Karten ${many}`;

/**
 * „Als Nächstes“: one line, one verb (copy N1–N3), no final period on the one-line title, status by exception. A quiet week (7+ days without a booking) first,
 * then an open required set-up step, then the most urgent observation. Nothing urgent: no bar. While the programme is
 * ending, the end-date card leads instead.
 */
export function nextStep(input: { me: MeResponse; retention: Loadable<RetentionSummary>; referrals: ReferralRow[] | null; readiness: Loadable<LaunchReadiness>; winback: WinbackState; quiet: number | "over90" | null; sign: () => void }): { kind: string; title: string; text?: string; action?: NextAction } | null {
  const { me, retention, referrals, readiness, winback, quiet, sign } = input;
  const isOwner = me.role === "owner";
  if (me.cancellationEndDate) return null;
  if (quiet !== null) return { kind: "quiet", title: `${quiet === "over90" ? "Seit über 90 Tagen" : `Seit ${quiet} Tagen`} keine Buchung. Steht das Tresenschild noch gut sichtbar?`, action: { label: "Tresenschild laden", onClick: sign } };
  if (retention.state !== "ok" || readiness.state !== "ok") return null;
  // The step's evidence is its action sentence (#129); its title stays on the steps list.
  const setup = readiness.data.steps.find(step => step.required && step.status === "todo" && step.action && (isOwner || !step.action.ownerOnly));
  if (setup) return { kind: `setup:${setup.id}`, title: setup.evidence, action: setup.action ?? undefined };
  const insight = buildInsights({ summary: retention.data, isOwner, campaigns: campaignDrafts(me), referrals, winback })[0];
  const s = retention.data;
  if (insight?.id === "drifting") {
    const last = insight.actions.at(-1)!;
    return { kind: insight.id, title: cardsText(s.drifting, "fehlt seit über 30 Tagen", "fehlen seit über 30 Tagen"), text: insight.next, action: last.href === WINBACK_HREF ? last : { label: "Ansehen", href: last.href } };
  }
  if (insight?.id === "reward-ready") return { kind: insight.id, title: cardsText(s.rewardReady, "kann jetzt eine Prämie einlösen", "können jetzt eine Prämie einlösen"), action: { label: "Ansehen", href: insight.actions[0].href } };
  if (insight) return { kind: insight.id, title: insight.title, text: insight.next, action: insight.actions.at(-1) };
  return null;
}

function ErrorCard({ reload }: { reload: () => void }) {
  return (
    <section className={cx(mix.panel, mix.pad)} role="alert">
      <div><h3 className={mix.h}>Die Zahlen sind gerade nicht da.</h3><p className={mix.sub}>Die Verbindung zu Loynara hat nicht geklappt.</p></div>
      <div><button type="button" className={cx(mixButton({ variant: "quiet" }), s.sm)} onClick={reload}>Erneut laden</button></div>
    </section>
  );
}

/* ───────────── Empty shop: the board guides the first required step ───────────── */

/** The rail's steps and their sentences (copy E7). Karte gestalten and Team stay where they are today (Programm, Team). */
const FIRST_STEPS: Record<string, (me: MeResponse) => { title: string; text?: string }> = {
  programme: () => ({ title: "Programm und Prämie" }),
  enrolment: () => ({ title: "Erste Karte anmelden", text: "Mit Anmeldelink oder Tresenschild" }),
  first_award: me => ({ title: "Erste Buchung an der Kasse", text: me.programType === "points" ? "Ein paar Punkte auf deine eigene Karte." : "Ein Stempel auf deine eigene Karte." }),
  first_redemption: () => ({ title: "Einlösung einmal durchspielen", text: "Zeigt deinem Team die Bestätigung." }),
};

function EmptyShop({ me }: { me: MeResponse }) {
  const [readiness, reloadReadiness] = useLoad<LaunchReadiness>("/api/merchant/readiness");
  const today = localNow(new Date(), shopZone(useOwner())).date;
  const steps = readiness.state === "ok" ? readiness.data.steps.filter(step => step.id in FIRST_STEPS) : [];
  const current = steps.find(step => step.required && step.status === "todo");
  const joinUrl = joinUrlOf(me);
  const lead: { title: string; text?: string; action?: NextAction } | null = !current ? null
    : current.id === "enrolment" && me.awaitsAbo ? { title: ABO_WAIT.title, text: ABO_WAIT.text, action: ABO_WAIT.action }
    : current.id === "enrolment" ? { title: "Melde die erste Karte selbst an.", text: "Mit deinem eigenen Handy. So siehst du, was deine Kundinnen und Kunden sehen.", action: joinUrl ? { label: "Anmeldelink öffnen", href: joinUrl, external: true } : undefined }
      : current.id === "first_award" ? { title: me.programType === "points" ? "Buch die ersten Punkte an der Kasse." : "Buch den ersten Stempel an der Kasse.", text: "Auf deine eigene Karte: Kasse öffnen, Karte zeigen, buchen.", action: { label: "Kasse öffnen", href: "/cashier" } }
        : { title: current.evidence, action: current.action ? { label: current.action.label, href: current.action.href } : undefined };
  return (
    <div className={cx("ow-page", s.page)}>
      <div className="ow-dash-notice"><CancellationNotice me={me} /></div>
      <h1 className={cx("ow-hello", s.hello)}><span className="ow-sr">Dein Treueprogramm einrichten: </span>Willkommen bei Loynara, {me.businessName}.</h1>
      <div className={mix.stack}>
        {lead && <NextPanel next={lead} lead={current?.id === "enrolment" ? { kind: "tile", node: <MixTile tone="mute"><UserPlus size={20} aria-hidden="true" focusable="false" /></MixTile> } : undefined} milestone={null} onSign={() => {}} />}
        <div className={cx(mix.stack, s.sec)}>
          <section className={cx(mix.panel, mix.pad, s.book)} data-ow="board" aria-label="Startklar" aria-busy={readiness.state !== "ok" && readiness.state !== "error"}>
            <h3 className={s.kicker}><ChartColumn size={16} aria-hidden="true" focusable="false" />Startklar</h3>
            {readiness.state === "ok" && <div>
              <p className={s.fig}>{nf.format(readiness.data.requiredDone)}<small>von {nf.format(readiness.data.requiredTotal)}</small></p>
              <p className={mix.sub}>Pflichtschritte erledigt</p>
            </div>}
            {readiness.state === "error" ? <div><p>Die Zahlen sind gerade nicht da.</p><button type="button" className={cx(mixButton({ variant: "quiet" }), s.sm)} onClick={reloadReadiness}>Erneut laden</button></div>
              : readiness.state !== "ok" && <BoardPlaceholder />}
            <EmptyStrip today={today} caption="Hier siehst du bald jeden Tag am Tresen." />
          </section>
          <TodayAppointments />
          <section className={cx(mix.panel, s.steps)} data-ow="diary" aria-labelledby="ow-steps-title">
            <div className={mix.ph}><h2 id="ow-steps-title" className={mix.h}>Deine ersten Schritte</h2></div>
            {steps.map(step => {
              const copy = FIRST_STEPS[step.id](me);
              return (
                <div className={mix.row} data-lead="tile" data-day="" key={step.id} data-state={step.status === "done" ? "done" : step === current ? "current" : "open"}>
                  {/* Done: the green check; open: an empty ring, never a grey fill, which reads as loading (Design). */}
                  {step.status === "done" ? <MixTile><Check size={20} /></MixTile> : <span className={s.ring} aria-hidden="true" />}
                  <div className={mix.body}><span className={mix.text}>
                    <b>{copy.title}<span className="ow-sr"> ({STEP_STATUS[step.status]})</span></b>
                    {step.required && step.status !== "done" && <MixChip>Pflicht</MixChip>}
                    <small>{step.status === "done" || !copy.text ? step.evidence : copy.text}</small>
                  </span></div>
                </div>
              );
            })}
          </section>
        </div>
      </div>
    </div>
  );
}
