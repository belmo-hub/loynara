// ENG-277: the documents an owner accepts at open sign-up (Legal, 20 Nov 2026). A new text gets a new version and „Stand“;
// the repo history keeps the old one. All Fassungen below carry the ship date, 5 Dec 2026. The sentence on /register has its own version, like JOIN_CONSENT_TEXT_VERSION.
/** The first Fassung without the free month (Legal, 2 Dec 2026): shops whose 'register' acceptance is this or later pay by
 *  checkout before go-live; older Fassungen and paper contracts keep the free month. */
export const NO_FREE_MONTH_TERMS = "2026-12-05";
// The ship date (Legal, 2 Dec): one Fassung carries both the no-free-month text and „Termin + Treue“
// (§ 1 (6), § 3 (1) and (5)). Shipped together, all four constants take the same day: no Fassung without booking clauses carries it.
// The price Fassung (Legal, 10 Dec: 39/59 €, Jahrestarif, NFC-Schild): shipped 11 Dec 2026.
export const OWNER_TERMS = { version: "2026-12-11", stand: "11. Dezember 2026", href: "/vertragsbedingungen" } as const;
// The ship date (Legal, 10 Dec): the Fassung that adds the guest's first name to Anlage 1 to 3 (lib/guest-name
// GUEST_NAME_AVV_VERSION). Shipped with the price Fassung, both take that release's day.
export const OWNER_AVV = { version: "2026-12-10", stand: "10. Dezember 2026", href: "/avv" } as const;
/** The first AVV Fassung that covers Terminbuchung: the operator's booking switch needs a shop acceptance of it or a later one (B-1). */
export const BOOKING_AVV_VERSION = "2026-12-05";
/** The first terms Fassung with „Termin + Treue“; the booking acceptance and the operator's switch need it too (Legal § 5). */
export const BOOKING_TERMS_VERSION = "2026-12-05";
export const SIGNUP_ACCEPTANCE_TEXT_VERSION = "2026-12-11";
/** Sent by /register with the sentence's version; staff coming from an invitation see no sentence and send none. */
export const SIGNUP_ACCEPTANCE_HEADER = "x-loynara-acceptance";

/**
 * The AVV's fill-ins still open (Legal, 20 Nov). /avv renders them from here, and the configuration gate refuses open
 * sign-up while any is left (Reviewer F-1): an AVV with open brackets is no AVV. Fill one by replacing its text.
 * Provider values: CTO, company/cto/2026-11-20-avv-provider-fill-ins.md (public sources and the DPF list, 20 Nov); Mailgun's
 * address from its DPF profile. DS-08 and DS-09: the founder (20 Nov).
 */
export const AVV_FILL_INS = {
  devices: "Die Festplatten der Arbeitsgeräte sind verschlüsselt (FileVault); der Bildschirm sperrt sich nach 5 Minuten.",
  twoFactor: "Zwei-Faktor-Anmeldung ist bei Railway, Cloudflare, Mailgun, dem Apple-Entwicklerkonto und GitHub eingeschaltet, ebenso beim Google-Konto, über das sich der Anbieter bei Dienstleistern anmeldet.",
  railway: "Railway Corporation, 548 Market St PMB 68956, San Francisco, CA 94104, USA",
  railwayBasis: "EU-US Data Privacy Framework (Zertifizierung der Railway Corporation); zusätzlich Standardvertragsklauseln der EU (Durchführungsbeschluss (EU) 2021/914, Modul 2 bzw. 3), Bestandteil des Railway-DPA",
  cloudflare: "Cloudflare, Inc., 101 Townsend Street, San Francisco, CA 94107, USA",
  cloudflareBasis: "EU-US Data Privacy Framework (Zertifizierung der Cloudflare, Inc.); bei Wegfall Standardvertragsklauseln der EU (Durchführungsbeschluss (EU) 2021/914, Modul 2 bzw. 3)",
  mailgun: "Mailgun Technologies, Inc., 112 E Pecan Street #1135, San Antonio, TX 78205, USA",
  mailgunBasis: "EU-US Data Privacy Framework (Zertifizierung der Mailgun Technologies, Inc.) und Standardvertragsklauseln der EU (Durchführungsbeschluss (EU) 2021/914, Modul 2 bzw. 3); Daten der EU-Region liegen in Rechenzentren in Belgien",
} as const;
export const hasOpenMarks = (fillIns: Record<string, string> = AVV_FILL_INS) => Object.values(fillIns).some(text => text.includes("[["));
