"use client";

import { Check, ChevronLeft, Megaphone } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { postJson, type PublicProgram } from "@/components/client-api";
import { BackToActions, reopenDay, sendNote } from "@/components/owner/actions-list";
import { type Brand } from "@/components/owner/card-studio";
import { useOwner } from "@/components/owner/owner-context";
import { ErrorNotice, LoadingBlock, Notice } from "@/components/owner/owner-ui";
import { FieldError, useReview } from "@/components/owner/question-form";
import { useLoad } from "@/components/owner/use-load";
import { SentMessages, type SentRow } from "@/components/owner/sent-messages";
import { ApplePass, type PreviewData } from "@/components/owner/wallet-previews";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ACTION_HINT, checkMessageText, germanWhen, lockScreenTime, MESSAGE_MAX, needsActionHint, OWNER_CONFIRM_TEXT, OWNER_GUIDANCE, QUIET_HOURS_REFUSAL, shopCapText, WALLET_QUIET_HOURS } from "@/lib/wallet-message-rules";

type Overview = { shopName: string; reach: number; remaining: number; nextAllowedAt: string | null; quietNow: boolean; timezone: string; guidanceConfirmed: boolean; history: SentRow[] };

const DRAFT = "loynara-wallet-message-draft";
const arrow = <ChevronLeft size={20} aria-hidden="true" />;

/** The question pages' frame (Wegweiser): back link, the question as the heading; the heading takes the focus on each new step. */
function Frame({ back, title, lead, children }: { back: ReactNode; title: string; lead?: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null), shown = useRef(title);
  // A new step starts at the top, also after Back, whose restored scroll lands after this effect (so the next frame).
  useEffect(() => {
    if (shown.current === title) return;
    shown.current = title;
    const frame = requestAnimationFrame(() => { window.scrollTo({ top: 0 }); heading.current?.focus({ preventScroll: true }); });
    return () => cancelAnimationFrame(frame);
  }, [title]);
  return (
    <div className="ow-page ow-qpage">
      <header className="ow-pagehead"><div className="ow-qhead">{back}<h1 ref={heading} tabIndex={-1}>{title}</h1>{lead && <p>{lead}</p>}</div></header>
      {children}
    </div>
  );
}

// The lock screen's clock, per minute; 0 on the server, where the page renders nothing yet.
const minuteTick = (onTick: () => void) => { const timer = window.setInterval(onTick, 15_000); return () => window.clearInterval(timer); };
const thisMinute = () => Math.floor(Date.now() / 60_000);

/** The pass icon as Wallet shows it beside the message: a square logo on the brand colour, otherwise the coral stamp
 *  (lib/wallet/logo-process and apple-images). */
function PassIcon({ brandColor, logo }: { brandColor: string; logo: string | null }) {
  const [square, setSquare] = useState(false);
  return (
    <span className="ow-phone-icon" style={{ backgroundColor: brandColor }} aria-hidden="true">
      {logo && <Image unoptimized src={logo} alt="" width={24} height={24} hidden={!square} onLoad={event => { const ratio = event.currentTarget.naturalWidth / event.currentTarget.naturalHeight; setSquare(ratio >= 0.8 && ratio <= 1.25); }} />}
      {!square && <svg viewBox="0 0 29 29"><circle cx="14.5" cy="14.5" r="8.7" /><path d="m10.6 14.8 2.7 2.6 5.2-5.4" /></svg>}
    </span>
  );
}

/** The message on a customer's locked iPhone at the shop's time, their card in Wallet under it. While the owner types,
 *  the notification is ringed: the field below writes it. In quiet hours it shows when it will land. */
function LockScreen({ shop, text, clock, card }: { shop: string; text: string; clock: ReturnType<typeof lockScreenTime>; card: PreviewData | null }) {
  const label = useId();
  const { day, time, quiet } = clock;
  return (
    <div className="ow-qpanel ow-phone-stage" role="group" aria-labelledby={label}>
      <p id={label} className="ow-sr">So sieht es auf dem Sperrbildschirm aus</p>
      <div className="ow-phone">
        <span className="ow-phone-island" aria-hidden="true" />
        <p className="ow-phone-day" aria-hidden="true">{day}</p>
        <span className="ow-lock-time" aria-hidden="true">{time}</span>
        <div className="ow-lock-note">
          <PassIcon brandColor={card?.brandColor ?? "var(--color-board)"} logo={card?.logoData ?? null} />
          <div><b><span>{shop}</span><span key={String(quiet)}>{quiet ? `ab ${WALLET_QUIET_HOURS.endHour}\u00a0Uhr` : "jetzt"}</span></b><p>{text || "Deine Nachricht"}</p></div>
        </div>
        {card && <div className="ow-phone-card" aria-hidden="true"><ApplePass data={card} /></div>}
      </div>
    </div>
  );
}

/** Nachricht senden (ENG-122d, Design 6 Nov): the composer with the lock-screen preview and the sent messages, then the send
 *  confirmation as a screen. Erinnerung vor der Prämie and Geburtstags-Bonus moved to Programm. */
export default function WalletMessagesPage() {
  const { me } = useOwner();
  const slug = me?.programSlug ?? "";
  const [data, reload] = useLoad<Overview>(me?.role === "owner" && slug ? `/api/merchant/wallet-messages?programSlug=${encodeURIComponent(slug)}` : null);
  // The preview's card; the page does not wait for it, and without it the lock screen shows the message alone.
  const [brand] = useLoad<Brand>(me?.role === "owner" && slug ? `/api/merchant/program/brand?programSlug=${encodeURIComponent(slug)}` : null);
  const [program] = useLoad<PublicProgram>(me?.role === "owner" && slug ? `/api/program/${encodeURIComponent(slug)}` : null);
  // One minute clock for the lock screen, the lead and the button: a page left open past 21:00 turns quiet with it.
  const minute = useSyncExternalStore(minuteTick, thisMinute, () => 0);
  const [text, setText] = useState(() => { try { return localStorage.getItem(DRAFT) ?? ""; } catch { return ""; } });
  const review = useReview<"confirm">();
  const [agreed, setAgreed] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<{ audience: number } | null>(null);
  // The receipt is a short confirmation, so a toast (Design decision 4).
  useEffect(() => { if (!receipt) return; const timer = window.setTimeout(() => setReceipt(null), 4000); return () => window.clearTimeout(timer); }, [receipt]);

  const edit = (value: string) => { setText(value); setReceipt(null); try { localStorage.setItem(DRAFT, value); } catch { /* optional */ } };
  const toActions = <BackToActions />;
  const question = "Nachricht senden";

  if (!me) return null;
  if (me.role !== "owner") return <Frame back={toActions} title={question}><Notice>Nur die Inhaberin oder der Inhaber kann Nachrichten senden.</Notice></Frame>;
  if (data.state === "error") return <Frame back={toActions} title={question}><ErrorNotice message={data.message} onRetry={reload} /></Frame>;
  if (data.state !== "ok") return <Frame back={toActions} title={question}><LoadingBlock /></Frame>;
  const d = data.data;

  async function acknowledge() {
    setBusy(true); setError("");
    try { await postJson("/api/merchant/wallet-messages", { programSlug: slug, acknowledgeGuidance: true }); setAcknowledged(true); reload(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Das hat nicht geklappt. Versuche es noch einmal."); }
    finally { setBusy(false); }
  }
  // Legal's guidance once, before the first message: its own screen, as before.
  if (!d.guidanceConfirmed && !acknowledged) return (
    <Frame back={toActions} title="Bevor du die erste Nachricht schickst">
      <div className="ow-q">
        <div className="ow-qpanel ow-stack">
          <p>{OWNER_GUIDANCE}</p>
          <Checkbox checked={agreed} onChange={event => setAgreed(event.target.checked)}>{OWNER_CONFIRM_TEXT}</Checkbox>
        </div>
        {error && <Notice tone="danger" role="alert">{error}</Notice>}
        <div className="ow-qactions"><Button loading={busy} disabled={!agreed} onClick={() => void acknowledge()}>Verstanden</Button></div>
      </div>
    </Frame>
  );

  // The server's quietNow decides until the clock has ticked on the client; the server still holds any send in quiet hours.
  const clock = minute ? lockScreenTime(new Date(minute * 60_000), d.timezone) : { ...lockScreenTime(new Date(0), d.timezone), quiet: d.quietNow };
  const quietNow = clock.quiet;
  const checked = checkMessageText(text);
  // Finding 17 (Design, 22 Nov): „Weiter“ stays pressable for a text that is not ready; the press shows why.
  const inlineError = (text.trim() || pressed) && !checked.ok ? checked.error : "";
  const capped = d.remaining === 0, empty = d.reach === 0;
  const canContinue = checked.ok && !capped && !empty && !quietNow;
  // Capped, quiet hours and no reach are states their notice explains: those keep the button disabled.
  const blocked = capped || empty || quietNow;

  async function send() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const result = await postJson<{ id: string; audience: number }>("/api/merchant/wallet-messages", { programSlug: slug, text });
      setReceipt({ audience: result.audience });
      setText(""); try { localStorage.removeItem(DRAFT); } catch { /* optional */ }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Die Nachricht konnte nicht gesendet werden."); }
    finally { setBusy(false); review.back(); reload(); }
  }
  async function stop(id: string) {
    try { await postJson("/api/merchant/wallet-messages/stop", { programSlug: slug, messageId: id }); } catch (cause) { setError(cause instanceof Error ? cause.message : "Das Stoppen hat nicht geklappt."); }
    reload();
  }

  // The confirmation is a screen of its own (Programm 28/30), only for a text that may still be sent.
  // One status region for the page, mounted before the receipt fills it, so the confirmation is announced (Design, 8 Nov).
  const toast = <div className="ow-toast-region" role="status">{receipt && <span className="ow-toast"><Check size={20} aria-hidden="true" />Geht raus an {receipt.audience}{"\u00a0"}Kunden</span>}</div>;
  if (review.step === "confirm" && canContinue) return (<>
    <Frame back={<button type="button" className="ow-back" onClick={review.back}>{arrow}Nachricht</button>} title={`An ${d.reach} Kunden senden?`}>
      <div className="ow-q">
        <div className="ow-qpanel ow-qnote"><Megaphone size={24} aria-hidden="true" /><div><strong>Gesendet ist gesendet.</strong><p>{sendNote(d.reach, d.remaining, reopenDay(d.history, d.timezone))}</p></div></div>
        <div className="ow-qpanel ow-cardline">
          <p className="ow-cardline-label">Deine Nachricht</p>
          <div className="ow-cardline-ground"><div className="ow-cardline-card"><p className="ow-cardline-text">{checked.ok ? checked.text : text}</p></div></div>
        </div>
        <div className="ow-qactions">
          <button type="button" className="ow-btn ow-btn--primary" aria-busy={busy} onClick={() => void send()}>Jetzt senden</button>
          <button type="button" className="ow-btn ow-btn--secondary" disabled={busy} onClick={review.back}>Abbrechen</button>
        </div>
      </div>
    </Frame>
    {toast}
  </>);

  const free = d.remaining > 0 ? `${d.reach > 0 ? `An ${d.reach}\u00a0Kunden · noch` : "Noch"} ${d.remaining}\u00a0frei` : undefined;
  // A sample customer a third of the way to the first reward, as the card studio's demo does.
  const cost = program.state === "ok" ? Math.max(1, program.data.rewards[0]?.cost ?? program.data.rewardCost) : 1;
  const card: PreviewData | null = brand.state === "ok" && program.state === "ok" ? { ...brand.data, programType: program.data.programType, programName: program.data.programName,
    rewardTitle: program.data.rewards[0]?.title ?? program.data.rewardTitle, rewardCost: cost, balance: Math.floor(cost / 3) } : null;
  // Happy Hour books only purchase-amount points (loyalty.ts): other shops get the first sentence alone.
  const happyHour = me.programType === "points" && me.earningMode === "purchase";
  return (<>
    <Frame back={toActions} title={question} lead={quietNow ? QUIET_HOURS_REFUSAL : free}>
      <div className="ow-q">
        {error && <Notice tone="danger" role="alert">{error} Dein Text ist noch da.</Notice>}
        {d.history.some(row => row.warn) && <Notice tone="warn" role="status">Nach einer deiner letzten Nachrichten haben ungewöhnlich viele Kundinnen und Kunden ihre Karte aus der Wallet entfernt. Schreibe seltener.</Notice>}
        {capped && <Notice tone="warn">{shopCapText(d.nextAllowedAt ? germanWhen(new Date(d.nextAllowedAt), d.timezone) : undefined)}</Notice>}
        {empty && <Notice tone="info">Noch kann niemand deine Nachrichten bekommen. Deine Kundinnen und Kunden stimmen auf ihrer Karte zu, wenn sie sie in Apple Wallet haben. Tipp für die Kasse: „Leg dir die Karte in die Wallet und schalte Nachrichten ein, dann sagen wir dir Bescheid, wenn&apos;s was gibt.“</Notice>}
        <LockScreen shop={d.shopName} text={text} clock={clock} card={card} />
        <div className="ow-qpanel ow-field">
          <label htmlFor="wm-text">Deine Nachricht</label>
          <textarea id="wm-text" className="ow-textarea" rows={3} maxLength={MESSAGE_MAX} value={text} disabled={capped} aria-invalid={inlineError ? true : undefined} aria-describedby="wm-hint wm-error" onChange={event => edit(event.target.value)} />
          <p id="wm-hint" className="ow-qcount"><span>Konkret, für heute, mit deinem Angebot.</span><span className="ow-num">{Array.from(text).length}/{MESSAGE_MAX}</span></p>
          <FieldError id="wm-error">{inlineError}</FieldError>
        </div>
        {needsActionHint(text) && <Notice tone="warn">{ACTION_HINT}{happyHour && <> <Link className="ow-link" href="/merchant/program/happy-hour?von=aktionen">Happy Hour einstellen</Link></>}</Notice>}
        <p className="ow-hint">Nachrichten gehen vorerst nur an Karten in Apple Wallet. Du siehst nur Zahlen, nie Namen.</p>
        <SentMessages rows={d.history} timeZone={d.timezone} onStop={id => void stop(id)} />
        <div className="ow-qsave"><button type="button" className="ow-btn ow-btn--primary" disabled={blocked} onClick={() => { if (canContinue) review.open("confirm"); else { setPressed(true); document.getElementById("wm-text")?.focus(); } }}>Weiter</button></div>
      </div>
    </Frame>
    {toast}
  </>);
}
