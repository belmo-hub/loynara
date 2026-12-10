"use client";

import { useEffect, useId, useState } from "react";
import { withUnit } from "@/lib/units";
import { apiJson, type ReferralShare } from "./client-api";
import { Check, ChevronDown, Gift, Share2, UserPlus } from "lucide-react";
import { Button } from "./ui/button";
import { TextField } from "./ui/field";
import { MixTile, mixStyles as mix } from "./ui/mix";
import styles from "./customer/panels.module.css";
import { CardStatusLine, useCardStatus } from "./customer/card-status";
import { CopyLabel, useCopy } from "./copy-text";
import { Reveal } from "./customer/reveal";
import type { ReferralHold } from "./customer/booking-moment";

/** The invite's words, friend first. „Je … für euch beide“ only when both get the same; a side with no bonus is not named.
 * The friend's bonus needs a new card, and the shop reviews unusual cases first (Legal 7 Nov and 10 Dec, Marketing 10 Dec). */
export function inviteWords({ programType, referrerBonus: mine, referredBonus: theirs }: Pick<ReferralShare, "programType" | "referrerBonus" | "referredBonus">) {
  const unit = (n: number) => withUnit(n, programType, "de").replace(" ", " ");
  const parts = [theirs > 0 && `${unit(theirs)} für deine Freundin oder deinen Freund`, mine > 0 && `${unit(mine)} für dich`].filter(Boolean).join(", ");
  return {
    row: `${mine === theirs ? `Je ${unit(mine)} für euch beide` : parts}, beim ersten bestätigten Einkauf`,
    gift: `${parts}.`,
    // Only the inviter gets a bonus: line 1 names no friend, so this line does.
    when: `${theirs === 0 ? "Den Bonus gibt es beim ersten bestätigten Einkauf deiner Freundin oder deines Freundes mit einer neuen Karte." : `${mine > 0 ? "Beides" : "Den Bonus"} gibt es beim ersten bestätigten Einkauf mit ihrer oder seiner neuen Karte.`} Auffällige Fälle prüft das Geschäft vorher.`,
  };
}

const laterKey = (cardLocator: string) => `loynara:invite-later:${cardLocator}`;
function laterFor(cardLocator: string) { try { return localStorage.getItem(laterKey(cardLocator)); } catch { return null; } }
function markLater(cardLocator: string, prompt: string) { try { localStorage.setItem(laterKey(cardLocator), prompt); } catch { /* no storage: it opens again on the next load, until the next booking */ } }

/**
 * „Freunde einladen“ (German cards): one row under the card that opens in place. It opens by itself once per `prompt`
 * (the second booking, a redeemed reward) unless the guest closed it for that prompt; while `hold` is "held" the stamp
 * is still landing, so it opens after. `thanks`: the inviter's bonus that just landed.
 * French cards keep the earlier panel (no new French copy until the founder asks): without `hold` in the panels below,
 * with it (ENG-206) the compact block under the card, "held" shut while the stamp lands and "released" opening in place.
 * `share` is what the card read brought: the block is then part of the card's first paint and asks for nothing itself.
 */
export function CardReferral({ token, locale, hold, share: fromCard, cardLocator = "", prompt, thanks }: { token: string; locale: "de" | "fr"; hold?: ReferralHold; share?: ReferralShare; cardLocator?: string; prompt?: string; thanks?: number }) {
  const [fetched, setShare] = useState<ReferralShare | null>(null);
  const share = fromCard ?? fetched;
  const [error, setError] = useState("");
  const { copied, copy: copyLink } = useCopy();
  const { text: copiedText, live, announce } = useCardStatus("referral");
  const promptNow = prompt && hold !== "held" && laterFor(cardLocator) !== prompt ? prompt : undefined;
  const [open, setOpen] = useState(Boolean(promptNow));
  const [opened, setOpened] = useState(promptNow);
  if (promptNow !== opened) { setOpened(promptNow); if (promptNow) setOpen(true); }
  // Opening by itself counts as the once: a guest who never taps „Später“ does not get it open again at the counter.
  useEffect(() => { if (promptNow) markLater(cardLocator, promptNow); }, [promptNow, cardLocator]);
  const panelId = useId();
  useEffect(() => {
    if (fromCard) return;
    let active = true;
    void apiJson<ReferralShare>(`/api/card/${encodeURIComponent(token)}/referral`).then(result => { if (active && (result as { enabled?: boolean }).enabled !== false) setShare(result); }).catch(() => { /* optional block: when it cannot load (off, rate limit, offline) it stays hidden, never a raw error on the card */ });
    return () => { active = false; };
  }, [token, fromCard]);

  const late = hold === "held" || hold === "released";
  const french = locale === "fr";
  // The same Reveal before and after the answer, so the block opens in place.
  if (!share) return late || !french ? <Reveal open={false} gap="var(--space-4)">{null}</Reveal> : null;
  // Safe to read during render: the panel only renders after a client-side read (its own or the card's), never during server rendering.
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  async function nativeShare() {
    if (!share) return;
    try { await navigator.share({ title: french ? "Ma carte de fidélité" : "Meine Treuekarte", url: share.shareUrl }); }
    catch (cause) { if (!(cause instanceof DOMException && cause.name === "AbortError")) void copy(); }
  }

  async function copy() {
    if (!share) return;
    if (await copyLink(share.shareUrl)) { announce(french ? "Lien copié." : "Link kopiert."); setError(""); }
    else { setError(french ? "Copie impossible. Sélectionnez et copiez le lien ci-dessous." : "Kopieren fehlgeschlagen. Wähle den Link unten aus und kopiere ihn manuell."); }
  }
  const copyButton = (variant?: "secondary") => <Button variant={variant} size="sm" onClick={() => void copy()}><CopyLabel copied={copied} label={french ? "Copier le lien" : "Link kopieren"} done={french ? "Copié" : "Kopiert"} /></Button>;

  if (!french) {
    const words = inviteWords(share);
    const close = () => { setOpen(false); if (prompt) markLater(cardLocator, prompt); };
    return <Reveal open gap="var(--space-4)"><section className={mix.panel}>
      {thanks ? <div className={mix.row} data-lead="tile"><MixTile><Check size={20} /></MixTile>
        <span className={mix.body}><span className={mix.text}><b>Deine Einladung hat geklappt.</b><small>+{withUnit(thanks, share.programType, "de")} auf deiner Karte</small></span></span>
      </div> : null}
      <button type="button" className={`${mix.row} ${styles.inviteRow}`} data-lead="tile" aria-expanded={open} aria-controls={panelId} onClick={() => open ? close() : setOpen(true)}>
        <MixTile><UserPlus size={20} /></MixTile>
        <span className={mix.body}><span className={mix.text}><b>Freunde einladen</b>{open ? null : <small>{words.row}</small>}</span><ChevronDown className={`${mix.chev} ${styles.turn}`} size={20} aria-hidden="true" /></span>
      </button>
      <Reveal open={open}><div id={panelId} className={styles.invite}>
        <p>{words.gift}</p>
        <p className={styles.muted}>{words.when}</p>
        {share.progress && share.progress.signedUp > 0 && <p className={styles.state}>{`${share.progress.signedUp} ${share.progress.signedUp === 1 ? "Anmeldung" : "Anmeldungen"} über deinen Link, davon ${share.progress.qualified} mit gutgeschriebenem Bonus.`}</p>}
        <div className={styles.actions}>
          {canShare && <Button size="sm" icon={<Share2 size={16} />} onClick={() => void nativeShare()}>Teilen</Button>}
          {copyButton(canShare ? "secondary" : undefined)}
        </div>
        <CardStatusLine text={copiedText} live={live} className={styles.state} />
        {error && <><p role="alert" className={styles.error}>{error}</p><TextField label="Link zum Teilen" readOnly value={share.shareUrl} onFocus={event => event.target.select()} /></>}
        <Button variant="quiet" size="sm" className={styles.later} onClick={close}>Später</Button>
      </div></Reveal>
    </section></Reveal>;
  }

  const local = ["localhost", "127.0.0.1"].includes(new URL(share.shareUrl).hostname);
  const unit = (n: number) => { const text = withUnit(n, share.programType, locale); return hold ? text.replace(" ", " ") : text; };
  const bonusLine = `Au premier passage confirmé en caisse : ${unit(share.referrerBonus)} pour vous, ${unit(share.referredBonus)} pour la nouvelle carte.`;
  if (hold) {
    // One button: share where the phone can, else copy. A failed copy shows the link to copy by hand.
    const compact = <section className={`${styles.panel} ${styles.compact}`} aria-label="Parrainage">
      {/* No gift here: on the card the gift means a reward. The sentence comes before the button it explains (CSS places it under them). */}
      <h2 className={styles.title}>Partager cette carte</h2>
      <p className={styles.muted}>{bonusLine}</p>
      {canShare ? <Button variant="secondary" size="sm" icon={<Share2 size={16} />} onClick={() => void nativeShare()}>Partager</Button> : copyButton("secondary")}
      <CardStatusLine text={copiedText} live={live} className={styles.state} />
      {error && <><p role="alert" className={styles.error}>{error}</p><TextField label="Lien à partager" readOnly value={share.shareUrl} onFocus={event => event.target.select()} /></>}
    </section>;
    return late ? <Reveal open={hold === "released"} gap="var(--space-4)">{compact}</Reveal> : compact;
  }
  return <section className={styles.panel} aria-label="Parrainage">
    <h3 className={styles.title}><Gift size={20} aria-hidden="true" /> Partager cette carte</h3>
    <ol className={styles.steps}>
      <li>Vous partagez votre lien.</li>
      <li>Votre ami·e crée une carte et passe en caisse.</li>
      <li>{bonusLine}</li>
    </ol>
    {share.progress && share.progress.signedUp > 0 && <p className={styles.state}>{`${share.progress.signedUp} carte(s) créée(s) avec votre lien, dont ${share.progress.qualified} avec un bonus crédité.`}</p>}
    <div className={styles.actions}>
      {canShare && <Button size="sm" icon={<Share2 size={16} />} onClick={() => void nativeShare()}>Partager</Button>}
      {copyButton("secondary")}
    </div>
    <TextField label="Lien à partager" readOnly value={share.shareUrl} onFocus={event => event.target.select()} />
    <CardStatusLine text={copiedText} live={live} className={styles.state} />
    {local && <p className={styles.muted}>Aperçu local : ce lien fonctionne uniquement sur cet ordinateur.</p>}
    <p className={styles.muted}>{"Ouvrir le lien ou s'inscrire seul ne donne aucun bonus."}</p>
    {error && <p role="alert" className={styles.error}>{error}</p>}
  </section>;
}
