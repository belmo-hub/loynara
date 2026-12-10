"use client";

import { EXCLUDED_GOODS } from "@/lib/card-extras";
import { awardLimitText, type StaffRole } from "@/lib/award-limits";
import { parseCardLocator } from "@/lib/card-locator";
import { unitWord } from "@/lib/units";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiJson, ClientApiError, newRequestId, postJson, type MeResponse } from "@/components/client-api";
import type { UiLocale } from "@/components/loyalty-ui";
import { bonusTotal, bookedAward, cashierCard, CashierAccessState, CashierView, type AwardBonuses, type CashierAward, type CashierLookup, type CashierBooked, type CashierCard, type CashierReward } from "@/components/cashier/cashier-view";
import { QrScanner, SleepingCamera } from "@/components/qr-scanner";
import { OfflineQueuePanel } from "@/components/offline-queue-panel";
import { LogoutButton } from "@/components/logout-button";
import { cashierAccessMessage, cashierLoadFailure } from "@/components/owner/owner-errors";
import { buttonClassName } from "@/components/ui/button";
import { CashierTapPanel } from "@/components/cashier-tap-panel";
import { CashierNotifications } from "@/components/cashier-notifications";
import { acknowledgeOfflineEvent, addOfflineEvent, getOfflineDeviceId, readOfflineEvents, refusedRowFor, resolveOfflineEvent, type OfflineQueuedEvent } from "@/lib/offline-queue";
import { formatMinor } from "@/lib/spend-copy";

type LookupPreview = { stage: "preview"; cardLocator: string; programName: string; issuedAt: string };
type LookupResult = CashierLookup & { stage: "open" };
type TransactionResult = AwardBonuses & { balance: number; balanceBefore?: number; duplicate: boolean; entryId: string; creditedQuantity?: number };
type PendingOperation = { signature: string; idempotencyKey: string; requestId: string };
type OfflineLease = { leaseId: string; expiresAt: string; membershipId: string };
type OfflineSyncResult = { status: "accepted" | "rejected"; reason?: string; balance?: number; duplicate?: boolean };
type Booked = CashierBooked;

/**
 * After a booking the card is closed at once and a short confirmation is shown; then the counter is ready for the next
 * card. The previous card is never left open with booking controls, so a second tap cannot credit the wrong guest.
 */
const NEXT_CUSTOMER_DELAY_MS = 4_000;
/** How long an unclear booking stays attached to its card, so that reopening the card resumes the same request. */
const UNRESOLVED_TTL_MS = 10 * 60_000;
/** The counter camera stays on between customers; this remembers that the cashier works with it. */
const CAMERA_PREFERENCE_KEY = "loynara_cashier_camera";
/**
 * A typed card number that opens no card (Marketing, 10 Nov): the cause is the panel's title, and the body says what to
 * check. A text that cannot be a card number names the characters no number has; one that could be is a wrong character
 * or a card of another location.
 */
const NO_CARD = { title: "Karte nicht gefunden", malformed: "Prüfe die Nummer. 0, O, 1, I und L kommen darin nicht vor.", elsewhere: "Prüfe die Nummer. Eine Karte von einem anderen Standort findest du nur dort." };
/** A camera that has read nothing for this long is put to sleep (battery, privacy); one tap wakes it. */
const CAMERA_IDLE_MS = 3 * 60_000;
/**
 * After a card is closed, the camera ignores its code until the code has been out of view this long: the guest is
 * usually still holding the phone up, and the card must not simply reopen for a second booking.
 */
const SAME_CODE_GAP_MS = 2_000;
/** A lookup that failed for a passing reason (no connection, server trouble, rate limit) is retried by the camera after this. */
const TRANSIENT_RETRY_MS = 3_000;
/**
 * Reopening a card this soon after an offline-queued award on it shows a warning before anything is booked again. Online
 * bookings come from the server's lookup answer (`recentAward`, C-M1), so every phone warns, not only this page.
 */
const RECENT_BOOKING_MS = 2 * 60_000;
/** Only card codes start a lookup from the camera; other QR codes in view (menus, the counter sign) are ignored. */
const cameraCardCode = /^(sc_[A-Za-z0-9_-]{8,80}|K-?[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6})$/i;
const isNetworkFailure = (cause: unknown) => cause instanceof ClientApiError && cause.status === 0;
/** Audit reason for „Rückgängig“ on the booked screen; it uses the dashboard's correction path (owner and manager only). */
const UNDO_REASON = "Direkt nach der Buchung an der Kasse rückgängig gemacht";

export default function CashierPage() {
  const router = useRouter();
  const [locationName, setLocationName] = useState("");
  // The card's mark and colour on the counter (the colour reaches owners only; others get the house palette).
  const [shop, setShop] = useState<{ name: string; color?: string }>({ name: "" });
  const [locale, setLocale] = useState<UiLocale>("de");
  const [showOverview, setShowOverview] = useState(true);
  const [role, setRole] = useState<StaffRole | undefined>(undefined);
  const [locationId, setLocationId] = useState("");
  const [accessState, setAccessState] = useState<"loading" | "ready" | "blocked">("loading");
  const [accessMessage, setAccessMessage] = useState("");
  const [accessFailure, setAccessFailure] = useState<"offline" | "server" | "access">("access");
  const [card, setCard] = useState<CashierCard | null>(null);
  const [preview, setPreview] = useState<(LookupPreview & { code: string }) | null>(null);
  const [completedTransaction, setCompletedTransaction] = useState(0);
  const [busy, setBusy] = useState(false);
  const [camera, setCamera] = useState<"off" | "on" | "sleeping">("off");
  const [status, setStatus] = useState<"idle" | "success" | "pending" | "rejected" | "offline">("idle");
  const [message, setMessage] = useState("");
  // A typed card number the server rejected as unknown or malformed; the field answers for it until it is edited.
  const [codeRejected, setCodeRejected] = useState(false);
  const [actorUserId, setActorUserId] = useState("");
  const [offlineLease, setOfflineLease] = useState<OfflineLease | null>(null);
  const [offlineEvents, setOfflineEvents] = useState<OfflineQueuedEvent[]>([]);
  // The queue's amounts carry no currency of their own; the last card booked here names it (one shop, one currency).
  const [offlineCurrency, setOfflineCurrency] = useState<CashierCard["currency"]>();
  const [offlineError, setOfflineError] = useState("");
  const [offlineBusy, setOfflineBusy] = useState(false);
  // The NFC confirmation panel only means something where the programme uses staff-confirmed NFC taps; otherwise it is dead weight on the counter screen.
  const [staffTapEnabled, setStaffTapEnabled] = useState(false);
  const pendingRef = useRef<PendingOperation | null>(null);
  // A booking whose result stayed unclear is remembered per card for a while. Reopening that card (after "Andere Karte"
  // or a new scan) resumes the same request id, so retrying it still cannot book twice.
  const unresolvedRef = useRef(new Map<string, { pending: PendingOperation; label: string; at: number }>());
  // A handheld scanner types into the code field; once the cashier works that way, the field keeps the focus between cards.
  const [typedEntry, setTypedEntry] = useState(false);
  // Counter camera bookkeeping. Reads arrive several times per second, outside React's render cycle, so they are
  // checked against refs: whether the counter is free for the next card, which code was just closed, the last booking.
  const counterFree = useRef(false);
  const syncRunning = useRef(false);
  // A trigger that arrived while a sync ran: browsers report „online“ before traffic flows and again ~50 ms later, so the
  // first sync can fail while the second report is dropped. It runs once more after the running one (CTO, 3 Dec).
  const syncAgain = useRef(false);
  const bookedShown = useRef(false);
  const lookupRunning = useRef(false);
  const openCode = useRef<string | null>(null);
  const closedCode = useRef<{ code: string; seenAt: number; retryAt?: number } | null>(null);
  const recentBookings = useRef(new Map<string, { at: number; detail: string }>());
  const lastCameraActivity = useRef(0);
  const cameraSleepReason = useRef<"idle" | "hidden" | "failed" | null>(null);
  const cameraAutoStarted = useRef(false);
  const [booked, setBooked] = useState<Booked | null>(null);
  // The warning about a booking on this card seconds ago: titled „Schon gebucht“, apart from really pending bookings.
  const [recentWarning, setRecentWarning] = useState("");
  // Whether that warning is on screen now: it is what stops a double award, so an automatic sync never replaces it.
  const recentShown = useRef(false);
  // The booking shown on the booked screen, while it can still be undone; its key makes a retried undo reverse it once.
  const lastBooking = useRef<{ entryId: string; card: CashierCard; key: string } | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeCardId = useRef<string | null>(null);
  // Reopening the same membership is a new view: an older sync reply must not replace its fresher balance.
  const activeCardGeneration = useRef(0);
  // Offline earning is a fallback, not a normal choice: its controls appear only after real evidence of network
  // trouble (a request that never reached the server, or the browser reporting offline), or while offline work exists.
  const [networkTrouble, setNetworkTrouble] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [offlineStorageProblem, setOfflineStorageProblem] = useState(false);

  const cancelReset = useCallback(() => { if (resetTimer.current) { clearTimeout(resetTimer.current); resetTimer.current = null; } }, []);
  useEffect(() => cancelReset, [cancelReset]);
  // A page opened without a connection cannot load the counter at all (/api/me), so only later changes matter here.
  // The offline queue syncs by itself when the connection returns and after each card that opens (never on page load:
  // a restarted page waits for one of those, or the button). The latest closures live in a ref for the listeners.
  const offlineQueue = useRef<{ sync: (auto: boolean, followUp?: boolean) => void; collapse: () => void }>({ sync: () => {}, collapse: () => {} });
  useEffect(() => {
    const offline = () => setNetworkTrouble(true);
    const online = () => offlineQueue.current.sync(true);
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => { window.removeEventListener("offline", offline); window.removeEventListener("online", online); };
  }, []);

  /** The camera must not reopen the card that was just closed while its code is still in view. */
  const forgetOpenCode = useCallback(() => {
    if (openCode.current) closedCode.current = { code: openCode.current, seenAt: Date.now() };
    openCode.current = null;
  }, []);

  /** Closes the card right away, shows what was booked, and returns to the scan screen after a short pause. */
  const finishBooking = useCallback((summary: Booked, statusTone: "success" | "pending", statusMessage: string) => {
    cancelReset();
    forgetOpenCode();
    pendingRef.current = null;
    activeCardId.current = null;
    activeCardGeneration.current += 1;
    setUncertain(false);
    setCard(null); setPreview(null); setOfflineLease(null);
    setStatus(statusTone); setMessage(statusMessage);
    setBooked(summary);
    setCompletedTransaction(value => value + 1);
    // A hold that runs out leaves no second „Gebucht“ receipt on the scan form: the dock said it (ENG-266). A pending
    // result keeps its note, since it still waits.
    resetTimer.current = setTimeout(() => { resetTimer.current = null; lastBooking.current = null; setBooked(null); if (statusTone === "success") { setStatus("idle"); setMessage(""); } }, NEXT_CUSTOMER_DELAY_MS);
  }, [cancelReset, forgetOpenCode]);

  const clearCounter = useCallback(() => {
    offlineQueue.current.collapse();
    cancelReset();
    forgetOpenCode();
    activeCardId.current = null;
    activeCardGeneration.current += 1;
    pendingRef.current = null;
    lastBooking.current = null;
    setUncertain(false);
    setBooked(null); setCard(null); setPreview(null); setOfflineLease(null);
    setStatus("idle"); setMessage("");
  }, [cancelReset, forgetOpenCode]);

  useEffect(() => {
    void apiJson<MeResponse>("/api/me").then(me => {
      if (!me.tenantId || !me.locationId || !me.role) { setAccessState("blocked"); setAccessMessage("Dieses Konto hat keinen aktiven Standortzugang. Eine Inhaberin oder ein Inhaber kann den Teamzugang prüfen."); return; }
      setLocationName(me.locationName); setShop({ name: me.businessName, color: me.brandColor }); setLocationId(me.locationId); setLocale(me.locale === "fr" ? "fr" : "de"); setShowOverview(me.role !== "cashier"); setRole(me.role); setActorUserId(me.userId); setStaffTapEnabled(me.tapMode === "staff_confirmed" && !(me.hiddenSurfaces ?? []).includes("nfc"));
      try { setOfflineEvents(readOfflineEvents(localStorage, me.userId)); }
      catch (error) { setOfflineStorageProblem(true); setOfflineError(error instanceof Error ? error.message : "Offline queue unavailable"); }
      try { if (localStorage.getItem(CAMERA_PREFERENCE_KEY) === "on") { cameraAutoStarted.current = true; lastCameraActivity.current = Date.now(); setCamera("on"); } } catch { /* no preference: the cashier opens the camera */ }
      setAccessState("ready");
    }).catch(cause => {
      if (cause instanceof ClientApiError && cause.status === 401) router.replace("/login");
      else { setAccessState("blocked"); setAccessFailure(cashierLoadFailure(cause)); setAccessMessage(cashierAccessMessage(cause)); }
    });
  }, [router]);

  const lookup = useCallback(async (code: string, confirm = false, typed = false) => {
    setCodeRejected(false);
    offlineQueue.current.collapse();
    lookupRunning.current = true;
    lastCameraActivity.current = Date.now();
    cancelReset(); setBooked(null); lastBooking.current = null;
    activeCardId.current = null;
    activeCardGeneration.current += 1;
    pendingRef.current = null; setUncertain(false);
    setBusy(true); setStatus("idle"); setMessage(""); setOfflineLease(null);
    try {
      const result = await apiJson<LookupResult | LookupPreview>(`/api/cashier/lookup?code=${encodeURIComponent(code)}${confirm ? "&confirm=1" : ""}`);
      setNetworkTrouble(false);
      openCode.current = code;
      if (result.stage === "preview") { setCard(null); setPreview({ ...result, code }); return; }
      setPreview(null);
      activeCardId.current = result.membershipId;
      const opened = cashierCard(result, code);
      setCard(opened);
      const unresolved = unresolvedRef.current.get(result.membershipId);
      if (unresolved && Date.now() - unresolved.at < UNRESOLVED_TTL_MS) {
        pendingRef.current = unresolved.pending;
        setUncertain(true); setStatus("pending");
        setMessage(locale === "fr" ? `La dernière opération pour ${result.cardLocator} a un résultat incertain (${unresolved.label}). Vérifiez le solde. Si vous confirmez exactement cette opération à nouveau, elle garde son identifiant et ne sera pas comptée deux fois.` : `Der letzte Vorgang für ${result.cardLocator} hat ein unklares Ergebnis (${unresolved.label}). Prüfe den Kontostand. Bestätigst du genau diesen Vorgang erneut, behält er seine Anfragekennung und wird nicht doppelt gebucht.`);
      } else {
        unresolvedRef.current.delete(result.membershipId);
        pendingRef.current = null;
        const queued = recentBookings.current.get(result.membershipId);
        const recent = result.recentAward ? { seconds: result.recentAward.secondsAgo, detail: `${result.recentAward.amount}\u00a0${unitLabel(opened, result.recentAward.amount, locale === "fr")}` }
          : queued && Date.now() - queued.at < RECENT_BOOKING_MS ? { seconds: Math.round((Date.now() - queued.at) / 1000), detail: queued.detail } : undefined;
        // A finished appointment already warns with its own line („Termin schon gutgeschrieben“) and asks first; one signal is enough.
        if (recent && !opened.appointment?.done) {
          const seconds = Math.max(1, recent.seconds);
          const warning = locale === "fr" ? `Attention : cette carte a déjà été créditée il y a ${seconds}\u00a0s (${recent.detail}). N’ajoutez à nouveau que pour un nouvel achat.` : `Achtung: Auf dieser Karte wurde vor ${seconds}\u00a0s gebucht (${recent.detail}). Nur erneut vergeben, wenn es ein neuer Kauf ist.`;
          setStatus("pending"); setMessage(warning); setRecentWarning(warning);
          // The award button then asks „Trotzdem vergeben?“ first, even for one stamp (C-M1); the dialog has no seconds, since it may open much later. French keeps its warning sentence.
          setCard({ ...opened, rebook: locale === "fr" ? warning : `Gerade erst gebucht: ${recent.detail}.` });
        }
      }
      // Only now: an unresolved booking restored above holds pendingRef, and the sync must see it (CTO, 3 Dec).
      offlineQueue.current.sync(true);
      // The offline lease is only a fallback; the card is usable at once, without waiting for it.
      // The same membership can be reopened while an earlier view still has a lease request in flight.
      const cardGeneration = activeCardGeneration.current;
      const membershipId = result.membershipId;
      void (async () => {
        try {
          const deviceId = getOfflineDeviceId(localStorage);
          const lease = await postJson<{ leaseId: string; expiresAt: string }>("/api/cashier/offline/lease", { membershipId, deviceId });
          if (activeCardId.current !== membershipId || activeCardGeneration.current !== cardGeneration) return;
          setOfflineLease({ ...lease, membershipId });
          setOfflineError("");
        } catch (error) {
          if (activeCardId.current !== membershipId || activeCardGeneration.current !== cardGeneration) return;
          if (isNetworkFailure(error)) setNetworkTrouble(true);
          setOfflineError(error instanceof Error ? error.message : "Offline earning unavailable for this card");
        }
      })();
    } catch (cause) {
      // A code that is not a card here is not retried by the camera while it stays in view; a passing failure is retried
      // after a short pause, so a guest holding the phone still is not stuck.
      const transient = cause instanceof ClientApiError && (cause.status === 0 || cause.status === 429 || cause.status >= 500);
      closedCode.current = { code, seenAt: Date.now(), ...(transient ? { retryAt: Date.now() + TRANSIENT_RETRY_MS } : {}) };
      if (cause instanceof ClientApiError && (cause.status === 401 || cause.status === 403)) { setAccessState("blocked"); setAccessMessage(cause.status === 401 ? "Deine Anmeldung ist nicht mehr aktiv. Bitte melde dich erneut an." : "Dein Kassenzugang ist nicht mehr aktiv."); }
      setCard(null); setPreview(null);
      if (isNetworkFailure(cause)) setNetworkTrouble(true);
      setStatus(isNetworkFailure(cause) ? "offline" : "rejected");
      const noCard = typed && cause instanceof ClientApiError && (cause.code === "NOT_FOUND" || cause.code === "INVALID_CODE");
      setCodeRejected(noCard);
      const fr = locale === "fr";
      setMessage(noCard && !fr ? parseCardLocator(code) ? NO_CARD.elsewhere : NO_CARD.malformed
        : cause instanceof ClientApiError && cause.code === "NOT_FOUND" ? fr ? "Aucune carte active avec ce numéro ou ce code dans cet établissement. Vérifiez le numéro sous le QR code ; les numéros ne contiennent ni 0/O ni 1/I/L." : "Keine aktive Karte mit dieser Nummer oder diesem Code an diesem Standort. Prüfe die Nummer unter dem QR-Code und achte auf 0/O und 1/I/L: Kartennummern enthalten diese Zeichen nicht."
        : cause instanceof ClientApiError && cause.code === "INVALID_CODE" ? fr ? "Numéro de carte non reconnu. Il ressemble à K-7QX2MA et ne contient ni 0, O, 1, I ni L. Sinon, scannez le QR code avec la caméra." : "Kartennummer nicht erkannt. Sie sieht aus wie K-7QX2MA und enthält weder 0, O, 1, I noch L. Oder den QR-Code mit der Kamera scannen."
        // The strip and the title already say „Keine Verbindung“ (C-M5).
        : isNetworkFailure(cause) && !fr ? "Die Karte wurde nicht geprüft. Prüfe sie noch einmal, sobald die Verbindung zurück ist."
        : cause instanceof Error ? cause.message : fr ? "La carte n’a pas pu être vérifiée." : "Karte konnte nicht geprüft werden.");
    } finally { setBusy(false); lookupRunning.current = false; }
  }, [locale, cancelReset]);

  useEffect(() => { counterFree.current = !card && !preview && !busy; }, [card, preview, busy]);
  useEffect(() => { bookedShown.current = booked !== null; }, [booked]);
  useEffect(() => { recentShown.current = recentWarning !== "" && message === recentWarning; }, [recentWarning, message]);

  /** A read from the counter camera: opens the next card when the counter is free, ignores everything else. */
  const onCameraRead = useCallback((text: string) => {
    const code = text.trim();
    const now = Date.now();
    lastCameraActivity.current = now;
    const closed = closedCode.current;
    if (closed?.code === code) {
      const gap = now - closed.seenAt;
      closed.seenAt = now;
      if (gap < SAME_CODE_GAP_MS && (closed.retryAt === undefined || now < closed.retryAt)) return;
      closedCode.current = null;
    }
    if (!cameraCardCode.test(code) || !counterFree.current || lookupRunning.current) return;
    setTypedEntry(false);
    void lookup(code);
  }, [lookup]);

  const startCamera = useCallback(() => {
    cameraAutoStarted.current = false; cameraSleepReason.current = null;
    lastCameraActivity.current = Date.now();
    setCamera("on");
    try { localStorage.setItem(CAMERA_PREFERENCE_KEY, "on"); } catch { /* the camera still works for this visit */ }
  }, []);
  const stopCamera = useCallback(() => {
    cameraSleepReason.current = null;
    setCamera("off");
    try { localStorage.setItem(CAMERA_PREFERENCE_KEY, "off"); } catch { /* nothing to remember */ }
  }, []);
  // An automatic start (from the remembered preference) can be refused without a tap; then offer one instead of an error.
  const onCameraFailure = useCallback(() => {
    if (!cameraAutoStarted.current) return;
    cameraAutoStarted.current = false; cameraSleepReason.current = "failed";
    setCamera("sleeping");
  }, []);
  // Sleep when nothing was read for a while or the page is hidden; wake on return if it only slept because it was hidden.
  useEffect(() => {
    if (camera === "off") return;
    const idle = setInterval(() => {
      if (camera === "on" && counterFree.current && Date.now() - lastCameraActivity.current > CAMERA_IDLE_MS) { cameraSleepReason.current = "idle"; setCamera("sleeping"); }
    }, 15_000);
    const visibility = () => {
      if (document.visibilityState === "hidden" && camera === "on") { cameraSleepReason.current = "hidden"; setCamera("sleeping"); }
      else if (document.visibilityState === "visible" && camera === "sleeping" && cameraSleepReason.current === "hidden") { cameraSleepReason.current = null; lastCameraActivity.current = Date.now(); setCamera("on"); }
    };
    document.addEventListener("visibilitychange", visibility);
    return () => { clearInterval(idle); document.removeEventListener("visibilitychange", visibility); };
  }, [camera]);

  function rememberBooking(membershipId: string, detail: string) {
    const now = Date.now();
    for (const [id, entry] of recentBookings.current) if (now - entry.at >= RECENT_BOOKING_MS) recentBookings.current.delete(id);
    recentBookings.current.set(membershipId, { at: now, detail });
  }

  function queueOffline(selectedCard: CashierCard, award: CashierAward) {
    try {
      if (!actorUserId || !offlineLease || offlineLease.membershipId !== selectedCard.id || new Date(offlineLease.expiresAt).getTime() <= Date.now()) throw new Error("Offline-Freigabe fehlt oder ist abgelaufen. Karte online erneut prüfen.");
      if (pendingRef.current) throw new Error("Ein Online-Vorgang hat ein unklares Ergebnis. Zuerst diesen Vorgang prüfen.");
      getOfflineDeviceId(localStorage);
      addOfflineEvent(localStorage, { eventId: newRequestId(), leaseId: offlineLease.leaseId, actorUserId, membershipId: selectedCard.id, cardLocator: selectedCard.cardLocator, eventAt: new Date().toISOString(), award, state: "pending" });
      setOfflineEvents(readOfflineEvents(localStorage, actorUserId));
      setOfflineCurrency(selectedCard.currency);
      setOfflineError("");
      const fr = locale === "fr";
      const what = "quantity" in award ? `${award.quantity}\u00a0${unitLabel(selectedCard, award.quantity, fr)}` : fr ? `achat de ${(award.purchaseAmountMinor / 100).toFixed(2)}\u00a0${selectedCard.currency}` : `Kauf über ${formatMinor(award.purchaseAmountMinor, selectedCard.currency)}`;
      const detail = fr ? `${what} pour ${selectedCard.cardLocator} mis en attente hors ligne. Rien n’est encore enregistré ; le solde ne change qu’après la synchronisation.` : `${what} für ${selectedCard.cardLocator} offline vorgemerkt. Noch nichts gebucht; der Kontostand ändert sich erst nach der Synchronisierung.`;
      rememberBooking(selectedCard.id, fr ? `${what}, hors ligne` : `${what}, offline vorgemerkt`);
      finishBooking({ tone: "pending", title: fr ? "En attente, pas encore enregistré" : "Vorgemerkt, noch nicht gebucht", detail }, "pending", detail);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Offline-Vergabe konnte nicht gespeichert werden.";
      setOfflineError(detail); setStatus("rejected"); setMessage(detail);
    }
  }

  /**
   * `auto`: from the `online` event or an opened card. It never runs beside another sync (both triggers can fire in one
   * tick) or while an online booking is unresolved, and it does not replace a result the cashier is reading: then only the
   * panel shows it. A refusal is always shown. The server answers a replayed event with its stored result (CTO, 3 Dec).
   */
  async function syncOffline(auto = false, followUp = false) {
    if (syncRunning.current) { if (auto) syncAgain.current = true; return; }
    if (!actorUserId) return;
    if (auto && (pendingRef.current || !readOfflineEvents(localStorage, actorUserId).some(event => event.state === "pending"))) return;
    syncRunning.current = true;
    const quiet = () => auto && (!counterFree.current || bookedShown.current);
    setOfflineBusy(true); setOfflineError("");
    let lostOnNetwork = false;
    try {
      const deviceId = getOfflineDeviceId(localStorage);
      let accepted = 0;
      let rejected = 0;
      for (const item of readOfflineEvents(localStorage, actorUserId).filter(event => event.state === "pending")) {
        const cardGeneration = activeCardGeneration.current;
        const result = await postJson<OfflineSyncResult>("/api/cashier/offline/sync", { leaseId: item.leaseId, deviceId, eventId: item.eventId, eventAt: item.eventAt, award: item.award });
        setNetworkTrouble(false);
        resolveOfflineEvent(localStorage, item.eventId, result);
        if (result.status === "accepted") accepted += 1;
        else rejected += 1;
        if (result.reason === "STAFF_REVOKED" || result.reason === "LEASE_EXPIRED" || result.reason === "LEASE_LIMIT") setOfflineLease(null);
        if (result.status === "accepted" && result.balance !== undefined) {
          setCard(current => activeCardGeneration.current === cardGeneration && current?.id === item.membershipId ? { ...current, balance: result.balance!, rewards: current.rewards.map(reward => ({ ...reward, eligible: result.balance! >= reward.cost })) } : current);
        }
        setOfflineEvents(readOfflineEvents(localStorage, actorUserId));
      }
      // An automatic sync's refusal goes only to the panel while „Schon gebucht“ is showing (CTO, 3 Dec); a manual sync says it.
      if (rejected && !(auto && recentShown.current)) { setStatus("rejected"); setMessage(rejected === 1 ? "1 Offline-Vergabe abgelehnt. Sie zählt nicht: Öffne die Karte unten und vergib online neu." : `${rejected} Offline-Vergaben abgelehnt. Sie zählen nicht: Öffne die Karten unten und vergib online neu.`); }
      else if (accepted && !quiet()) { setStatus("success"); setMessage(accepted === 1 ? "1 Offline-Vergabe gebucht." : `${accepted} Offline-Vergaben gebucht.`); }
    } catch (error) {
      if (isNetworkFailure(error)) { setNetworkTrouble(true); lostOnNetwork = true; }
      const detail = error instanceof Error ? error.message : "Synchronisierung fehlgeschlagen. Vorgänge bleiben ausstehend.";
      setOfflineError(detail);
      if (!quiet()) { setStatus("pending"); setMessage("Synchronisierung unterbrochen. Nicht bestätigte Vergaben bleiben ausstehend."); }
    }
    finally {
      syncRunning.current = false; setOfflineBusy(false);
      // One follow-up per run, automatic and through the same guards; a follow-up lost on the network does not chain (the
      // next card or „online“ retries).
      const again = syncAgain.current; syncAgain.current = false;
      if (again && !(followUp && lostOnNetwork)) offlineQueue.current.sync(true, true);
    }
  }

  /** At the next screen change the accepted rows leave the panel (Design, 3 Dec); refused rows stay until checked. */
  function collapseOffline() {
    if (!actorUserId || syncRunning.current) return;
    try {
      const accepted = readOfflineEvents(localStorage, actorUserId).filter(event => event.state === "accepted");
      if (!accepted.length) return;
      for (const event of accepted) acknowledgeOfflineEvent(localStorage, event.eventId);
      setOfflineEvents(readOfflineEvents(localStorage, actorUserId));
    } catch { /* the accepted rows stay and the next screen change tries again */ }
  }
  useEffect(() => { offlineQueue.current = { sync: (auto, followUp) => void syncOffline(auto, followUp), collapse: collapseOffline }; });

  function acknowledgeOffline(eventId: string) {
    try { acknowledgeOfflineEvent(localStorage, eventId); setOfflineEvents(readOfflineEvents(localStorage, actorUserId)); setOfflineError(""); }
    catch (error) { setOfflineError(error instanceof Error ? error.message : "Review failed"); }
  }

  function signatureOf(selectedCard: CashierCard, operation: { kind: "award"; award: CashierAward } | { kind: "redeem"; reward: CashierReward }) {
    return operation.kind === "award" ? `award:${selectedCard.id}:${"quantity" in operation.award ? `quantity:${operation.award.quantity}` : `purchase:${operation.award.purchaseAmountMinor}:${operation.award.ruleVersionId}`}` : `redeem:${selectedCard.id}:${operation.reward.id}`;
  }

  function operationFor(signature: string): PendingOperation {
    if (pendingRef.current?.signature === signature) return pendingRef.current;
    if (pendingRef.current) throw new Error(locale === "fr" ? "Une opération a un résultat incertain. Réessayez la même action avant de saisir un autre montant ou une autre récompense." : "Ein Vorgang hat ein unklares Ergebnis. Wiederhole dieselbe Aktion, bevor du einen anderen Betrag oder eine andere Prämie eingibst.");
    const pending = { signature, idempotencyKey: newRequestId(), requestId: newRequestId() };
    pendingRef.current = pending;
    return pending;
  }

  async function transact(selectedCard: CashierCard, operation: { kind: "award"; award: CashierAward } | { kind: "redeem"; reward: CashierReward }) {
    if (busy || activeCardId.current !== selectedCard.id) return;
    const signature = signatureOf(selectedCard, operation);
    // While the browser reports no network at all it does not send the request, so nothing can have been booked: say so
    // and keep the offline fallback, instead of turning a certain "not sent" into an unclear result. A booking that is
    // already unclear goes through the normal path, so its request id is kept.
    if (navigator.onLine === false && !pendingRef.current) {
      setNetworkTrouble(true); setStatus("offline");
      setMessage(locale === "fr" ? "Pas de connexion : rien n’a été envoyé ni enregistré. Réessayez quand la connexion revient." : "Keine Verbindung: Es wurde nichts gesendet und nichts gebucht. Erneut versuchen, sobald die Verbindung zurück ist.");
      return;
    }
    let pending: PendingOperation;
    try { pending = operationFor(signature); }
    catch (cause) { setStatus("rejected"); setMessage(cause instanceof Error ? cause.message : "Buchung nicht möglich."); return; }
    const fr = locale === "fr";
    const label = operation.kind === "redeem" ? `„${operation.reward.name}“` : "quantity" in operation.award ? `${operation.award.quantity}\u00a0${unitLabel(selectedCard, operation.award.quantity, fr)}` : fr ? `${(operation.award.purchaseAmountMinor / 100).toFixed(2)}\u00a0${selectedCard.currency}` : formatMinor(operation.award.purchaseAmountMinor, selectedCard.currency);
    const settle = (unclear: boolean) => {
      if (unclear) unresolvedRef.current.set(selectedCard.id, { pending, label, at: Date.now() });
      else if (unresolvedRef.current.get(selectedCard.id)?.pending.signature === signature) unresolvedRef.current.delete(selectedCard.id);
    };
    setBusy(true); setStatus("pending"); setMessage(fr ? "Enregistrement …" : "Wird gebucht …");
    try {
      const result = await postJson<TransactionResult>(`/api/cashier/${operation.kind}`, operation.kind === "award"
        ? { membershipId: selectedCard.id, ...operation.award, idempotencyKey: pending.idempotencyKey, requestId: pending.requestId, deviceAt: new Date().toISOString() }
        : { membershipId: selectedCard.id, rewardVersionId: operation.reward.id, idempotencyKey: pending.idempotencyKey, requestId: pending.requestId, deviceAt: new Date().toISOString() });
      setNetworkTrouble(false);
      settle(false);
      // The stamp is given again online, so one refused offline row of this card no longer invites it (Design, #451).
      // The server has booked: an unreadable local queue must never turn that into a refusal and a second booking on retry.
      try {
        const madeUp = operation.kind === "award" && actorUserId ? refusedRowFor(readOfflineEvents(localStorage, actorUserId), selectedCard.id, operation.award) : undefined;
        if (madeUp) acknowledgeOffline(madeUp.eventId);
      } catch { /* the reminder stays; the booking stands */ }
      const summary = bookingSummary(selectedCard, operation, result, fr);
      if (activeCardId.current !== selectedCard.id) {
        // The cashier already moved on; never close or change another card. Report the result only on an empty counter.
        if (pendingRef.current?.signature === signature) pendingRef.current = null;
        if (activeCardId.current === null) { setStatus("success"); setMessage(summary.statusMessage); }
        return;
      }
      // Only an award can be undone here: after a redemption the reward may already be handed over (owner corrects it).
      const undoable = operation.kind === "award" && (role === "owner" || role === "manager");
      finishBooking({ ...summary.booked, undo: operation.kind !== "award" ? undefined : undoable ? "available" : "staff-only" }, "success", summary.statusMessage);
      lastBooking.current = undoable ? { entryId: result.entryId, card: selectedCard, key: newRequestId() } : null;
    } catch (cause) {
      if (cause instanceof ClientApiError && (cause.status === 401 || cause.status === 403)) { setAccessState("blocked"); setAccessMessage(cause.status === 401 ? "Deine Anmeldung ist nicht mehr aktiv. Bitte melde dich erneut an." : "Dein Kassenzugang ist nicht mehr aktiv."); }
      if (isNetworkFailure(cause)) setNetworkTrouble(true);
      // A successful HTTP status without readable JSON may follow a committed booking. Keep its key for explicit replay.
      const unclear = cause instanceof ClientApiError && (cause.status === 0 || (cause.status >= 200 && cause.status < 300) || cause.status >= 500);
      settle(unclear);
      if (activeCardId.current !== selectedCard.id) {
        // The cashier already moved on, so this card cannot be retried from here. Say so plainly, only on an empty counter.
        if (pendingRef.current?.signature === signature) pendingRef.current = null;
        if (activeCardId.current === null) { setStatus(unclear ? "pending" : "rejected"); setMessage(unclear ? fr ? `Résultat incertain pour ${selectedCard.cardLocator}. Rouvrez la carte et vérifiez le solde avant d’ajouter à nouveau.` : `Ergebnis für ${selectedCard.cardLocator} unklar. Öffne die Karte erneut und prüfe den Kontostand, bevor du nochmals vergibst.` : fr ? `Opération refusée pour ${selectedCard.cardLocator}.` : `Buchung für ${selectedCard.cardLocator} abgelehnt.`); }
        return;
      }
      if (!unclear) pendingRef.current = null;
      setUncertain(unclear);
      setStatus(unclear ? "pending" : "rejected");
      setMessage(unclear ? fr ? "Résultat incertain. Confirmez à nouveau la même action : elle conserve son identifiant et ne sera pas comptée deux fois." : "Ergebnis unklar. Bestätige dieselbe Aktion noch einmal; sie wird nicht doppelt gebucht." : cause instanceof ClientApiError && cause.code === "LIMIT_EXCEEDED" && operation.kind === "award" ? awardLimitText(role, !("quantity" in operation.award), selectedCard.programType === "points" ? "points" : "stamp", selectedCard.currency, locale) : cause instanceof ClientApiError && cause.code === "STALE_RULE" ? fr ? "La règle de points a changé. Rechargez la carte et confirmez le montant à nouveau." : "Die Punkteregel hat sich geändert. Karte neu laden und Kaufbetrag erneut bestätigen." : cause instanceof Error ? cause.message : fr ? "Opération refusée." : "Buchung abgelehnt.");
    } finally { setBusy(false); }
  }

  /** „Rückgängig“ on the booked screen: the dashboard's correction of this entry, with its bonuses, under the same rules. */
  async function undoBooking() {
    const last = lastBooking.current;
    if (!last || busy) return;
    const fr = locale === "fr";
    cancelReset(); setBusy(true);
    setBooked(current => current && { ...current, error: undefined });
    try {
      const result = await postJson<{ balance: number }>("/api/transactions/reverse", { locationId, entryId: last.entryId, reason: UNDO_REASON, idempotencyKey: last.key });
      lastBooking.current = null;
      recentBookings.current.delete(last.card.id);
      unresolvedRef.current.delete(last.card.id);
      const balance = `${new Intl.NumberFormat(fr ? "fr-FR" : "de-DE").format(result.balance)}\u00a0${unitLabel(last.card, result.balance, fr)}`;
      const detail = fr ? `Nouveau solde : ${balance}.` : `Neuer Stand: ${balance}.`;
      setBooked({ tone: "undone", title: fr ? "Opération annulée" : "Rückgängig gemacht", detail, meta: last.card.cardLocator, card: { ...last.card, balance: result.balance } });
      setStatus("success"); setMessage(detail);
      // As after „Gebucht“: the hold said it, so the scan form after it starts clean (Design, 19 Nov).
      resetTimer.current = setTimeout(() => { resetTimer.current = null; setBooked(null); setStatus("idle"); setMessage(""); }, NEXT_CUSTOMER_DELAY_MS);
    } catch (cause) {
      if (cause instanceof ClientApiError && cause.status === 401) { setAccessState("blocked"); setAccessMessage("Deine Anmeldung ist nicht mehr aktiv. Bitte melde dich erneut an."); }
      if (isNetworkFailure(cause)) setNetworkTrouble(true);
      // The booked screen stays until the next card, so the result can be read and an unclear undo retried with its key.
      const code = cause instanceof ClientApiError ? cause.code : "";
      const unclear = cause instanceof ClientApiError && (cause.status === 0 || cause.status >= 500);
      const error = unclear ? fr ? "Pas de réponse. Réessayez : ce n’est jamais annulé deux fois." : "Keine Antwort. Nochmal tippen; es wird nie doppelt zurückgebucht."
        : code === "LIMIT_EXCEEDED" ? fr ? "Au-delà de 100 : seule la personne propriétaire peut annuler." : "Über 100: nur die Inhaberin oder der Inhaber kann das zurücknehmen."
          : code === "ALREADY_REVERSED" ? fr ? "Déjà corrigée." : "Schon korrigiert."
            : code === "INSUFFICIENT_BALANCE" ? fr ? "Impossible : le solde deviendrait négatif." : "Geht nicht: Der Stand würde negativ."
              : fr ? "Annulation impossible. Corrigez dans la liste des clients." : "Rückgängig nicht möglich. Unter Kunden korrigieren.";
      if (!unclear) lastBooking.current = null;
      setBooked(current => current && { ...current, error, undo: unclear ? current.undo : undefined });
    } finally { setBusy(false); }
  }

  if (accessState !== "ready") return <CashierAccessState state={accessState} message={accessMessage} failure={accessFailure} logoutControl={<LogoutButton className={buttonClassName({ variant: "secondary", size: "lg", block: true })} />} />;
  const cameraNode = camera === "on"
    ? <QrScanner locale={locale} paused={Boolean(card || preview)} reading={busy && !typedEntry && !booked} onDetected={onCameraRead} onClose={stopCamera} onFailure={onCameraFailure} />
    : camera === "sleeping"
      ? <SleepingCamera locale={locale} hidden={Boolean(card || preview)} onWake={startCamera} onClose={stopCamera} />
      : undefined;
  const showOfflineFallback = networkTrouble && Boolean(offlineLease && card && offlineLease.membershipId === card.id);
  // Connection trouble alone shows the panel only beside an open card or a failed sync: after a failed card check there is nothing to queue (C-M5).
  const showOfflinePanel = (networkTrouble && Boolean(card || offlineError)) || offlineStorageProblem || offlineEvents.length > 0;
  return <><CashierView resetToken={completedTransaction} onUndo={() => void undoBooking()} camera={cameraNode} nfcPanel={staffTapEnabled ? <><CashierTapPanel locale={locale} role={role} quiet={Boolean(card || preview || booked)} /><CashierNotifications locale={locale} hidden={Boolean(card || preview || booked)} /></> : undefined} locationName={locationName} businessName={shop.name} brandColor={shop.color} card={card} preview={preview} booked={booked} onConfirmPreview={() => { if (preview) void lookup(preview.code, true); }} onCancelPreview={() => setPreview(null)} busy={busy} status={status} message={message} rejectedTitle={message === NO_CARD.malformed || message === NO_CARD.elsewhere ? NO_CARD.title : undefined} pendingTitle={locale === "de" && recentWarning && message === recentWarning ? "Schon gebucht" : undefined} onLookup={code => { setTypedEntry(true); void lookup(code, false, true); }} codeRejected={codeRejected} onCodeEdit={() => setCodeRejected(false)} focusCodeInput={typedEntry} onStartCamera={startCamera} onAward={(selected, award) => transact(selected, { kind: "award", award })} isRetry={(selected, award) => pendingRef.current?.signature === signatureOf(selected, { kind: "award", award })} onRedeem={(selected, reward) => transact(selected, { kind: "redeem", reward })} onQueueOffline={uncertain ? undefined : queueOffline} offlineLeaseExpiresAt={showOfflineFallback ? offlineLease?.expiresAt : undefined} offlinePanel={showOfflinePanel ? <OfflineQueuePanel events={offlineEvents} currency={card?.currency ?? offlineCurrency} busy={offlineBusy} error={offlineError} onSync={() => void syncOffline()} onAcknowledge={acknowledgeOffline} onOpenCard={code => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0); setTypedEntry(true); void lookup(code, true, true); }} locale={locale} /> : null} onClear={clearCounter} locale={locale} showOverview={showOverview} role={role} logoutControl={<LogoutButton className={buttonClassName({ variant: "quiet", size: "sm" })} />} /></>;
}

function unitLabel(card: CashierCard, amount: number, fr: boolean) {
  return unitWord(amount, card.programType, fr ? "fr" : "de");
}

/** What the cashier sees after a confirmed booking: what was booked, the new balance, the card number (never the scan code). */
function bookingSummary(card: CashierCard, operation: { kind: "award"; award: CashierAward } | { kind: "redeem"; reward: CashierReward }, result: TransactionResult, fr: boolean): { booked: Booked; statusMessage: string } {
  const balance = `${new Intl.NumberFormat(fr ? "fr-FR" : "de-DE").format(result.balance)}\u00a0${unitLabel(card, result.balance, fr)}`;
  const newBalance = fr ? `Nouveau solde : ${balance}.` : `Neuer Stand: ${balance}.`;
  let detail: string, headline: string | undefined, parts: string | undefined;
  if (result.duplicate) detail = fr ? `Cette opération pour ${card.cardLocator} était déjà enregistrée.` : `Dieser Vorgang für ${card.cardLocator} war bereits gebucht.`;
  else if (operation.kind === "redeem") {
    detail = fr ? `« ${operation.reward.name} » utilisée sur ${card.cardLocator}.` : `„${operation.reward.name}“ auf ${card.cardLocator} eingelöst.`;
    headline = fr ? `« ${operation.reward.name} » utilisée` : `„${operation.reward.name}“ eingelöst`;
  } else {
    const credited = result.creditedQuantity ?? ("quantity" in operation.award ? operation.award.quantity : undefined);
    const bonus = bonusTotal(result);
    const extra = bonus ? fr ? ` Dont ${bonus}\u00a0${unitLabel(card, bonus, fr)} en plus.` : ` Inkl. ${bonus}\u00a0${unitLabel(card, bonus, fr)} extra.` : "";
    detail = (credited === undefined ? fr ? `Tampons ou points ajoutés à ${card.cardLocator}.` : `Stempel oder Punkte für ${card.cardLocator} vergeben.` : fr ? `${credited}\u00a0${unitLabel(card, credited, fr)} ajouté(s) à ${card.cardLocator}.` : `${credited}\u00a0${unitLabel(card, credited, fr)} für ${card.cardLocator} vergeben.`) + extra;
    // The chip shows the real balance change; the line under it names what it is made of (ENG-133).
    if (credited !== undefined) ({ headline, parts } = bookedAward(card, credited, result, fr ? "fr" : "de"));
  }
  const rewardReady = operation.kind === "award" && card.rewards.some(reward => result.balance >= reward.cost);
  const ready = rewardReady ? fr ? "Récompense prête : rescannez pour l’utiliser." : "Prämie bereit: zum Einlösen neu scannen." : "";
  const challenge = result.challengeBonus ? `+${result.challengeBonus}\u00a0${unitLabel(card, result.challengeBonus, fr)} extra: ${fr ? "Défi du mois" : "Monats-Challenge"}. ${EXCLUDED_GOODS}` : "";
  const hint = [challenge, ready].filter(Boolean).join(" ") || undefined;
  // The screen shows the headline large; a duplicate keeps its sentence, since nothing new was booked.
  return { booked: { tone: "success", title: fr ? "Enregistré" : "Gebucht", headline, parts, detail: headline ? newBalance : `${detail} ${newBalance}`, meta: card.cardLocator, hint, card: { ...card, balance: result.balance } }, statusMessage: `${detail} ${newBalance}` };
}
