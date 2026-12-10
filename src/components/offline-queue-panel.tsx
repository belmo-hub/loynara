"use client";

import { BERLIN, germanDate } from "@/lib/german-date";
import type { OfflineQueuedEvent } from "@/lib/offline-queue";
import { formatMinor } from "@/lib/spend-copy";
import type { UiLocale } from "./loyalty-ui";
import styles from "./offline-queue-panel.module.css";
import { buttonClassName } from "./ui/button";

const reasons: Record<string, string> = {
  LEASE_EXPIRED: "Die Offline-Freigabe ist abgelaufen.", EVENT_OUTSIDE_LEASE: "Der Vorgang liegt außerhalb der Freigabezeit.",
  STAFF_REVOKED: "Der Teamzugang ist nicht mehr aktiv.", CARD_CLOSED: "Die Karte wurde geschlossen.",
  LEASE_LIMIT: "Die Freigabe hat ihre Obergrenze erreicht.", STALE_RULE: "Die Programmregel wurde geändert.",
  LIMIT_EXCEEDED: "Die Vergabe überschreitet das Rollenlimit.", CARD_PACE_LIMIT: "Die Karte wurde in kurzer Zeit zu oft gebucht.",
};

/** „16,70 €“. The stored event has no currency: after a reload, until a card is booked, the amount stands alone. */
const amount = (minor: number, currency: string | undefined, locale: UiLocale) =>
  locale === "fr" ? (minor / 100).toFixed(2) : currency ? formatMinor(minor, currency) : (minor / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function OfflineQueuePanel({ events, currency, busy, error, onSync, onAcknowledge, onOpenCard, locale }: {
  events: OfflineQueuedEvent[]; currency?: string; busy: boolean; error?: string;
  onSync: () => void; onAcknowledge: (eventId: string) => void; locale: UiLocale;
  /** A refused row opens its card, so the stamp can be given again online (audit C-M5). */ onOpenCard?: (cardLocator: string) => void;
}) {
  const pending = events.filter(item => item.state === "pending").length;
  return <section className={styles.panel} aria-label={locale === "fr" ? "Ajouts hors ligne" : "Offline-Vergaben"}>
    <h2>{locale === "fr" ? "Ajouts hors ligne" : "Offline-Vergaben"}</h2>
    {/* The count only while something waits: „0 ausstehend“ above a listed row read as a contradiction (C-M5). */}
    <p>{pending > 0 && <><strong>{pending} {locale === "fr" ? "en attente" : "ausstehend"}</strong>. </>}{locale === "fr" ? "Le solde reste inchangé jusqu’à l’acceptation par le serveur. Les récompenses exigent une connexion." : "Der Kontostand bleibt bis zur Annahme durch den Server unverändert. Prämien werden nur online eingelöst."}</p>
    {pending > 0 && <button type="button" className={buttonClassName({ variant: "secondary" })} onClick={onSync} disabled={busy}>{locale === "fr" ? "Synchroniser les ajouts en attente" : "Ausstehende Vergaben synchronisieren"}</button>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {events.length > 0 && <ul className={styles.list}>{events.map(item => <li className={styles.item} key={item.eventId}>
      <strong>{"quantity" in item.award ? `${locale === "fr" ? "Quantité" : "Menge"}: ${item.award.quantity}` : `${locale === "fr" ? "Achat" : "Kaufbetrag"}: ${amount(item.award.purchaseAmountMinor, currency, locale)}`}</strong>
      <small id={`offline-card-${item.eventId}`}>{item.cardLocator ?? (locale === "fr" ? "Carte sans numéro" : "Karte ohne Nummer")} · {locale === "fr" ? new Date(item.eventAt).toLocaleString("fr-FR", { timeZone: BERLIN }) : germanDate(item.eventAt, "feed")}</small>
      <span className={item.state === "rejected" ? styles.rejected : styles.state}>{item.state === "pending" ? locale === "fr" ? "En attente du serveur" : "Wartet auf Server" : item.state === "accepted" ? locale === "fr" ? "Accepté par le serveur" : "Vom Server angenommen" : locale === "fr" ? `Refusé : ${item.reason ?? "inconnu"}` : `Abgelehnt: ${reasons[item.reason ?? ""] ?? "Unbekannter Grund."} Zählt nicht.`}</span>
      {/* A closed card, or a revoked team access, cannot book it again: only the check-off. */}
      {item.state === "rejected" && item.cardLocator && !["CARD_CLOSED", "STAFF_REVOKED"].includes(item.reason ?? "") && onOpenCard && <button type="button" className={`${buttonClassName({ variant: "secondary", size: "lg" })} ${styles.open}`} aria-describedby={`offline-card-${item.eventId}`} onClick={() => onOpenCard(item.cardLocator!)}>{locale === "fr" ? "Ouvrir la carte" : "Karte öffnen"}</button>}
      {/* Accepted rows leave by themselves at the next screen change (Design, 3 Dec); a refused one stays until checked. */}
      {item.state === "rejected" && <button type="button" className={`${buttonClassName({ variant: "quiet", size: "lg" })} ${styles.quiet}`} aria-describedby={`offline-card-${item.eventId}`} onClick={() => onAcknowledge(item.eventId)}>{locale === "fr" ? "Vérifié, retirer" : "Geprüft, aus Liste entfernen"}</button>}
    </li>)}</ul>}
  </section>;
}
