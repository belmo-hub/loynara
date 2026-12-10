import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import DatenschutzPage from "./datenschutz/page";
import TeilnahmebedingungenPage from "./teilnahmebedingungen/page";
import GeschaefteDatenschutzPage, { metadata as GeschaefteMetadata } from "./datenschutz/geschaefte/page";
import { InviteClient } from "@/components/invite-client";
import VertragsbedingungenPage, { metadata as TermsMetadata } from "./vertragsbedingungen/page";
import AvvPage, { metadata as AvvMetadata } from "./avv/page";
import { AVV_FILL_INS, BOOKING_AVV_VERSION, BOOKING_TERMS_VERSION, hasOpenMarks, NO_FREE_MONTH_TERMS, OWNER_AVV, OWNER_TERMS, SIGNUP_ACCEPTANCE_TEXT_VERSION } from "@/lib/owner-contract";
import { REBOOK_CONSENT } from "@/lib/booking/rebook-consent-text";
import { GUEST_NAME_AVV_VERSION, nameFieldText } from "@/lib/guest-name";

const search = vi.hoisted(() => ({ value: "" }));
// Lets a test show the pages with an open AVV fill-in; otherwise the real check.
const marks = vi.hoisted(() => ({ open: false }));
vi.mock("@/lib/owner-contract", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/owner-contract")>();
  return { ...real, hasOpenMarks: (...args: Parameters<typeof real.hasOpenMarks>) => marks.open || real.hasOpenMarks(...args) };
});
vi.mock("next/navigation", async importOriginal => ({ ...await importOriginal<typeof import("next/navigation")>(), useRouter: () => ({}), useSearchParams: () => new URLSearchParams(search.value) }));
const { default: RegisterPage } = await import("./register/page");

// Customers tick a checkbox linking to these pages when they create a card.
describe("customer legal pages", () => {
  it("the demo environment serves Legal's demo privacy notice instead; elsewhere the normal one", () => {
    const saved = process.env.DEMO_ENVIRONMENT;
    process.env.DEMO_ENVIRONMENT = "true";
    try {
      const html = renderToStaticMarkup(createElement(DatenschutzPage));
      expect(html).toContain("<h1>Datenschutzhinweise zur Demo</h1>");
      expect(html).toContain("Das Geschäft, dessen Name und Logo du siehst, betreibt diese Demo nicht.");
      expect(html).toContain("In der Demo gibt es keine E-Mails, keine Zahlungen und kein Google.");
    } finally { if (saved === undefined) delete process.env.DEMO_ENVIRONMENT; else process.env.DEMO_ENVIRONMENT = saved; }
    expect(renderToStaticMarkup(createElement(DatenschutzPage))).not.toContain("zur Demo");
  });

  const pages = [["Datenschutz", DatenschutzPage], ["Teilnahmebedingungen", TeilnahmebedingungenPage]] as const;

  it.each(pages)("%s is final text that names the operator", (_name, Page) => {
    const html = renderToStaticMarkup(createElement(Page));
    expect(html).not.toMatch(/Entwurf|Vor öffentlichem Start|ergänzen/i);
    expect(html).toContain("Friedrich-Ebert-Straße 70");
    expect(html).toContain("support@getloynara.com");
  });

  it("privacy notice uses the recovery email only to recover the card (ENG-171, push only)", () => {
    const html = renderToStaticMarkup(createElement(DatenschutzPage));
    expect(html).toContain("keine Einwilligung in Werbung");
    expect(html).toContain(">Optionale Wiederherstellungsadresse</h2>");
    expect(html).toContain("nur für diesen Zweck verwendet");
    expect(html).not.toContain("e-mail-angebote");
  });

  it("privacy notice has Legal's section on Wallet messages, verbatim", () => {
    const html = renderToStaticMarkup(createElement(DatenschutzPage));
    expect(html).toContain(">Nachrichten auf deiner Wallet-Karte</h2>");
    // ENG-049: Legal's birthday section (22 Oct), right after the Wallet messages.
    expect(html.indexOf(">Nachrichten auf deiner Wallet-Karte</h2>")).toBeLessThan(html.indexOf(">Geburtstag</h2>"));
    expect(html).toContain("Freiwillig kannst du auf deiner Karte Tag und Monat deines Geburtstags hinterlegen, ohne Jahr. Das Geschäft nutzt ihn nur für eine Geburtstagsprämie und, wenn du Nachrichten auf deiner Wallet-Karte erlaubt hast, für eine Erinnerung in deiner Geburtstagswoche. Du kannst ihn jederzeit auf deiner Karte löschen. Rechtsgrundlage ist die Durchführung des Kundenkartenprogramms (Art. 6 Abs. 1 Buchst. b DSGVO).");
    for (const part of ["höchstens zwei pro Woche und nicht nachts", "ohne die Karte aus deiner Wallet zu löschen", "Art. 6 Abs. 1 Buchst. a DSGVO"]) expect(html).toContain(part);
    expect(html).not.toContain("E-Mail-Angebote");
    // ENG-306a: Google is an independent controller for Wallet passes, not a Dienstleister.
    expect(html).toContain("Als Dienstleister setzen wir ein: Railway (Hosting der Anwendung und Datenbank), Cloudflare (Auslieferung und Schutz der Verbindung) und, wenn du eine Wiederherstellungsadresse hinterlegst, Mailgun (Versand der Bestätigungs- und Wiederherstellungs-E-Mails). Speicherst du deine Karte in Google Wallet, erhält Google die Inhalte des Passes (Name und Logo des Geschäfts, Kartennummer, QR-Code, Stand, nächste Prämie, deinen Vornamen, wenn du ihn eingetragen hast, und, wenn du eingewilligt hast, Nachrichten des Geschäfts) und verarbeitet sie als eigener Verantwortlicher nach den Datenschutzhinweisen von Google.");
    expect(html).not.toContain("bei Google-Wallet-Karten Google");
    expect(html).toContain("Eine Verarbeitung außerhalb der Europäischen Union kann bei diesen Anbietern nicht ausgeschlossen werden. Google kann die Inhalte des Passes auch in den USA verarbeiten; Grundlage ist der Angemessenheitsbeschluss der EU-Kommission zum EU-US Data Privacy Framework, nach dem die Google LLC zertifiziert ist.");
    expect(html).toContain("Wenn du es bei der Anmeldung oder auf deiner Karte ausdrücklich erlaubst, kann dir das Geschäft kurze Nachrichten mit Angeboten, Neuigkeiten und Erinnerungen auf deiner Wallet-Karte schicken, höchstens zwei pro Woche und nicht nachts. Dazu kann eine automatische Erinnerung gehören, wenn du länger nicht da warst. Diese Einwilligung ist freiwillig. Sie wird mit Zeitpunkt und Textversion protokolliert, und du kannst sie jederzeit auf deiner Karte widerrufen, ohne die Karte aus deiner Wallet zu löschen. Rechtsgrundlage ist deine Einwilligung (Art. 6 Abs. 1 Buchst. a DSGVO). Zugestellt werden die Nachrichten bei Apple Wallet über Apple, bei Google Wallet über Google.");
    expect(html).toContain("Läuft auf deiner Punktekarte ein Teil deiner Punkte bald ab, schickt dir das Geschäft vorher einen Hinweis auf deine Karte in Apple Wallet oder Google Wallet. Dafür musst du nichts erlauben; der Hinweis zählt zu den höchstens zwei Nachrichten pro Woche. Rechtsgrundlage ist die Durchführung des Kundenkartenprogramms (Art. 6 Abs. 1 Buchst. b DSGVO).");
  });

  it("privacy notice names Google for Google Wallet cards and splits the pass deactivation", () => {
    const html = renderToStaticMarkup(createElement(DatenschutzPage));
    expect(html).toContain("Wenn du deine Karte zu Google Wallet hinzufügst, übermitteln wir an Google: deine Kartennummer, den QR-Kartencode für die Kasse, deinen Stempel- oder Punktestand, den Fortschritt zur nächsten Prämie, deinen Vornamen, falls du ihn eingetragen hast, sowie Name, Logo, Farbe und gegebenenfalls Standort des Geschäfts. Der Name aus einer Terminbuchung, deine E-Mail-Adresse, deine Telefonnummer und dein privater Kartenlink werden nicht übermittelt. Google erstellt und aktualisiert den Pass über die Google Wallet API; die weitere Verarbeitung in deinem Google-Konto richtet sich nach Googles eigenen Bedingungen.");
    expect(html).toContain("Schließt du die Karte oder wird sie neu ausgestellt, werden gespeicherte Pässe nicht aus der Ferne gelöscht. Ein Apple-Wallet-Pass wird als ungültig markiert; QR-Code und Vorname werden entfernt. Ein Google-Wallet-Pass wird deaktiviert; Kartennummer, QR-Code, Stand und Vorname werden entfernt. Du kannst den Pass danach selbst aus deiner Wallet löschen.");
    expect(html).toContain("Bei Apple-Wallet-Karten erhält Apple für Aktualisierungen den Push-Token deines Geräts, aber keine Karteninhalte.");
    expect(html).toContain("erstellen wir den Pass mit deinem Kartenstand und, falls du ihn eingetragen hast, deinem Vornamen selbst, und dein Gerät lädt ihn von unserem Server.");
    expect(html).not.toContain("PassFast");
    // The first-name Stand (Legal, 10 Dec), the ship date like the AVV.
    expect(html).toContain("Stand: 11. Dezember 2026.");
    expect(html).not.toContain("Stand: 5. Dezember 2026.");
  });

  it("announces changes to the customer's disadvantage four weeks ahead (ENG-100, Legal §3 and Q-88)", () => {
    const html = renderToStaticMarkup(createElement(TeilnahmebedingungenPage));
    expect(html).toContain("Es gelten die Regeln, die auf deiner Karte angezeigt werden. Das Geschäft kann sie für die Zukunft ändern. Verbesserungen gelten sofort. Ändert das Geschäft etwas zu deinem Nachteil, zeigt deine Karte das mindestens vier Wochen vorher mit Datum an, zum Beispiel wenn eine Prämie mehr Stempel oder Punkte braucht, kleiner oder eingeschränkt wird oder wegfällt, oder wenn du für deinen Einkauf weniger bekommst. Bis dahin gilt die bisherige Regel. Deine gesammelten Stempel und Punkte bleiben erhalten. Extra-Boni wie den Willkommen-zurück- oder den Geburtstagsbonus kann das Geschäft jederzeit ändern oder beenden; schon gebuchte Boni bleiben dir.");
    // ENG-201: the Online-Termine Stand, a placeholder set to the ship date like the AVV (Legal, 22 Nov).
    expect(html).toContain("Stand: 5. Dezember 2026.");
    expect(html).not.toContain("Stand: 30. Oktober 2026.");
    // ENG-207 (Legal, 10 Nov): the Startbonus at sign-up is the one exception to "confirmed by the team", once per person.
    expect(html).toContain("Stempel und Punkte werden gutgeschrieben, wenn das Team des Geschäfts deinen Besuch oder Einkauf bestätigt hat. Ausnahme ist ein Startbonus bei der Anmeldung (siehe unten). Teilen oder Öffnen allein bringt nichts.");
    expect(html).toContain("Bietet das Geschäft einen Startbonus bei der Anmeldung an, bekommt deine neue Karte die Stempel oder Punkte, die auf der Anmeldeseite stehen, sobald sie erstellt ist. Den Startbonus gibt es einmal pro Person. Auf einer weiteren Karte derselben Person kann das Geschäft ihn mit Begründung zurückbuchen.");
    expect(html).not.toContain("die bei der Anmeldung für das gewählte Programm angezeigt werden");
    // Legal, 4 Dec: this release has no Überraschungsbonus, so the heading names the Startbonus only; the id stays.
    expect(html).toContain('<h2 id="startbonus-und-ueberraschungsbonus">Startbonus</h2>');
    expect(html).not.toContain("Überraschungsbonus");
  });
});

// ENG-277: Legal's owner privacy notice (legal-ops/2026-11-19-eng-277-owner-consent.md), and the invite sentence linking to it.
describe("owner privacy notice", () => {
  const html = renderToStaticMarkup(createElement(GeschaefteDatenschutzPage)).replaceAll("<!-- -->", "");

  it("is Legal's text with its Stand, the customer page and the Impressum linked", () => {
    expect(html).toContain("<h1>Datenschutzhinweise für Geschäfte</h1>");
    expect(GeschaefteMetadata.title).toBe("Datenschutzhinweise für Geschäfte – Loynara");
    expect(html).toContain("Stand: 24. November 2026. Diese Hinweise gelten für alle, die für ein Geschäft ein Konto bei Loynara haben: Inhaber:innen, Leitung und Kasse.");
    // Legal's final passkey text (23 Nov, #349): its own paragraph right after „Was wir speichern“ and before „Warum“, word for word.
    expect(html).toContain("</p><p><strong>Passkeys:</strong> Richtest du einen Passkey ein, speichern wir seinen öffentlichen Schlüssel, seine Kennung, einen Anmeldezähler, das Datum der Einrichtung und technische Angaben zum Speicherort (zum Beispiel, ob der Passkey in einem Passwortmanager gesichert ist). Dein Gerät prüft Face ID, Fingerabdruck oder Displaysperre selbst; wir erfahren nur, dass die Prüfung geklappt hat. Einen Passkey entfernst du unter Mehr › Konto, am Computer unter Einstellungen › Konto. Setzt du dein Passwort zurück, löschen wir alle Passkeys deines Kontos.</p><p><strong>Warum:</strong>");
    expect(html.indexOf("<strong>Was wir speichern:</strong>")).toBeLessThan(html.indexOf("<strong>Passkeys:</strong>"));
    expect(html).toContain('<a href="/datenschutz">Datenschutzhinweise zur Kundenkarte</a>');
    expect(html).toContain('href="https://getloynara.com/impressum/"');
    expect(html).toContain("Mailgun (E-Mail-Versand, über Server in der EU)");
    // ENG-338, Legal (legal-ops/2026-11-22-eng-201-termin-booking.md): kept by the worker's daily pruneStaffPushSubscriptions.
    expect(html).toContain("dafür speichern wir von der IP-Adresse nur einen Prüfwert. Erlaubst du auf einem Gerät Mitteilungen, speichern wir für dieses Gerät eine Push-Adresse. Wir löschen sie, wenn du die Mitteilungen ausschaltest oder dich abmeldest, spätestens einen Tag nachdem deine Anmeldung abgelaufen oder dein Zugang beendet ist. Die Mitteilungen gehen verschlüsselt und ohne Kundendaten über den Push-Dienst deines Browsers. Als Inhaber:in außerdem:");
    // ENG-323, Legal's T-1, right after „Empfänger“.
    expect(html).toContain(`Stripe (Zahlungen). Eine Verarbeitung außerhalb der Europäischen Union kann bei diesen Anbietern nicht ausgeschlossen werden.</p><p><strong>Standortsuche:</strong> Die Lage deines Geschäfts bestimmst du über eine Suche, sobald wir sie anbieten. Dafür schicken wir deinen Suchtext über unseren Server an Google (Google Places API) und rufen für den Vorschlag, den du wählst, dessen Koordinaten ab. Google erhält dabei weder deinen Namen noch deine E-Mail-Adresse noch deine IP-Adresse. Google verarbeitet den Suchtext als eigener Verantwortlicher nach der <a href="https://policies.google.com/privacy" target="_blank" rel="noopener">Datenschutzerklärung von Google</a> und kann ihn auch in den USA verarbeiten; Grundlage ist der Angemessenheitsbeschluss der EU-Kommission zum EU-US Data Privacy Framework, nach dem die Google LLC zertifiziert ist. Die Koordinaten speichern wir beim Standort, damit Wallet-Karten deiner Kundschaft in der Nähe des Geschäfts angezeigt werden können, und frischen sie regelmäßig bei Google auf.</p>`);
    expect(html).toContain("die Bestätigung deiner E-Mail-Adresse, das Zurücksetzen deines Passworts, Erinnerungen und Berichte zu deinem Programm. Werbung schicken wir dir nur mit deiner Einwilligung.");
    expect(html).not.toContain("Einladungen");
    expect(html).toContain("Für Loynara ist der Hessische Beauftragte für Datenschutz und Informationsfreiheit, Wilhelmstraße 7, 65185 Wiesbaden, zuständig.");
    expect(html).not.toMatch(/\{Datum\}|Entwurf/);
  });

  it("promises the push address goes a day after login or access ends only because the worker prunes daily (ENG-338)", () => {
    expect(readFileSync("scripts/worker.ts", "utf8")).toMatch(/staffPushPrunedAt >= 24 \* 60 \* 60_000[\s\S]{0,400}pruneStaffPushSubscriptions\(housekeepingDatabase\)[\s\S]{0,300}staffPushPrunedAt = Date\.now\(\)/);
  });

  it("promises the 48-hour counter deletion only because the worker runs the prune daily (ENG-281)", () => {
    expect(html).toContain("Die Zähler für Anmeldeversuche löschen wir spätestens 48 Stunden nach Ablauf ihres Zeitfensters.");
    const worker = readFileSync("scripts/worker.ts", "utf8");
    expect(worker).toMatch(/rateLimitsPrunedAt >= RATE_LIMIT_PRUNE_INTERVAL_MS[\s\S]{0,400}pruneExpiredRateLimits\(housekeepingDatabase\)/);
  });

  const invite = (role: "owner" | "manager" | "cashier") => renderToStaticMarkup(createElement(InviteClient, { token: "t", registrationOpen: false, invite: { email: "a@example.test", role, businessName: "Café Test", locationName: "Mitte" } })).replaceAll("<!-- -->", "").replace(/ class="[^"]*"/g, "");
  // A new tab, as on the join page, so a name typed into the form survives reading the notice (Design, #295).
  const link = '<a target="_blank" rel="noopener" href="/datenschutz/geschaefte">Datenschutzhinweisen für Geschäfte</a>';

  it("the owner invite names the notice under both buttons, without a checkbox", () => {
    const page = invite("owner");
    expect(page.split(`Wie Loynara deine Daten verarbeitet, steht in den ${link}.`)).toHaveLength(3);
    expect(page).not.toContain('type="checkbox"');
  });

  it.each(["manager", "cashier"] as const)("a %s invite says the data is processed for the shop", (role) => {
    expect(invite(role).split(`Wie Loynara deine Daten im Auftrag von Café Test verarbeitet, steht in den ${link}.`)).toHaveLength(3);
  });
});


// ENG-277: Legal's sentence above „Konto erstellen“ (legal-ops/2026-11-20-eng-277-signup-acceptance.md) and the two pages.
describe("owner sign-up acceptance", () => {
  const register = (query = "") => {
    search.value = query;
    return renderToStaticMarkup(createElement(RegisterPage)).replaceAll("<!-- -->", "").replace(/ class="[^"]*"/g, "");
  };
  const link = (href: string, text: string) => `<a target="_blank" rel="noopener" href="${href}">${text}</a>`;

  it("states the contract above the button, links the three owner documents in a new tab, and has no checkbox", () => {
    const page = register();
    expect(page).toContain(`<p>Mit „Konto erstellen“ schließt du für dein Geschäft den Vertrag mit Loynara nach den ${link("/vertragsbedingungen", "Vertragsbedingungen für Geschäfte")} und dem ${link("/avv", "Vertrag zur Auftragsverarbeitung")}. Loynara kostet netto 39 € pro Monat und Standort, dazu einmalig 30 € für das erste NFC-Schild. Den ersten Monat zahlst du per Lastschrift oder Karte, bevor dein Programm startet, danach jeden Monat, bis du kündigst. Kündigen kannst du mit 14 Tagen Frist zum Ende eines Abrechnungsmonats. Wie wir deine Daten verarbeiten, steht in den ${link("/datenschutz/geschaefte", "Datenschutzhinweisen für Geschäfte")}.</p>`);
    expect(page.indexOf("Mit „Konto erstellen“")).toBeLessThan(page.indexOf('type="submit"'));
    expect(page).not.toContain("Es wird keine Zahlung ausgelöst.");
    expect(page).not.toContain('type="checkbox"');
  });

  it("shows staff coming from an invitation no contract sentence", () => {
    const page = register(`next=${encodeURIComponent(`/invite/${"a".repeat(43)}`)}`);
    expect(page).not.toContain("Mit „Konto erstellen“");
    expect(page).toContain("Es wird keine Zahlung ausgelöst.");
  });

  const open = (Page: () => unknown, registration?: string) => {
    const saved = process.env.PUBLIC_REGISTRATION_ENABLED;
    if (registration === undefined) delete process.env.PUBLIC_REGISTRATION_ENABLED; else process.env.PUBLIC_REGISTRATION_ENABLED = registration;
    try { return renderToStaticMarkup(createElement(Page as () => null)).replaceAll("<!-- -->", ""); }
    finally { if (saved === undefined) delete process.env.PUBLIC_REGISTRATION_ENABLED; else process.env.PUBLIC_REGISTRATION_ENABLED = saved; }
  };

  // Legal, 20 Nov: never served with an open fill-in; otherwise always, whether /register is open or closed.
  it.each([["terms", VertragsbedingungenPage], ["AVV", AvvPage]] as const)("the %s page answers 404 while the AVV has an open fill-in, and is served otherwise, sign-up open or closed", (_name, Page) => {
    marks.open = true;
    try { for (const registration of [undefined, "false", "true"]) expect(() => open(Page, registration)).toThrow(expect.objectContaining({ digest: expect.stringContaining("404") })); }
    finally { marks.open = false; }
    for (const registration of [undefined, "false"]) expect(open(Page, registration)).toContain("<h1>");
    expect(open(Page, "true")).toContain("Youssef Belmokhtar, Loynara, Friedrich-Ebert-Straße 70, 34119 Kassel, Deutschland, E-Mail: support@getloynara.com.");
  });

  it("the terms page is Legal's part 1 with its Stand, version and the AVV linked", () => {
    const html = open(VertragsbedingungenPage, "true");
    expect(TermsMetadata.title).toBe("Vertragsbedingungen für Geschäfte – Loynara");
    expect(html).toContain("<h1>Vertragsbedingungen für Geschäfte</h1>");
    expect(html).toContain(`Stand: ${OWNER_TERMS.stand}. Fassung ${OWNER_TERMS.version}.`);
    // Every sign-up from this Fassung on is recorded on it, and an older /register text (with the free month) is refused.
    expect(OWNER_TERMS.version >= NO_FREE_MONTH_TERMS).toBe(true);
    expect(SIGNUP_ACCEPTANCE_TEXT_VERSION >= NO_FREE_MONTH_TERMS).toBe(true);
    // Legal (3 Dec): shipped together, both texts carry the same day; shipped apart, booking's day is later on its own.
    expect(OWNER_TERMS.version >= BOOKING_TERMS_VERSION && BOOKING_TERMS_VERSION >= NO_FREE_MONTH_TERMS).toBe(true);
    // No free month (Legal, legal-ops/2026-12-02-no-free-month-wording.md, variant B): checkout makes the Starttag;
    // shops that accepted an older Fassung keep its first-month rules.
    expect(html).toContain(`<p>(1) Der Vertrag kommt zustande, wenn der Betrieb bei der Registrierung „Konto erstellen“ wählt. Starttag ist der Tag, an dem der Betrieb das Abo abschließt (§ 3 Abs. 3). Erst danach schaltet der Anbieter das erste Programm frei; tut er das nach dem Starttag, schreibt er dem Betrieb das Entgelt für die Tage dazwischen gut. Jeder Abrechnungsmonat beginnt am Kalendertag des Starttags; hat ein Monat diesen Tag nicht, am letzten Tag des Monats. Im Jahrestarif ist der Abrechnungszeitraum ein Vertragsjahr ab dem Starttag, im Monatstarif ein Abrechnungsmonat.</p>`);
    expect(html).toContain(`<p>(3) Im Monatstarif läuft der Vertrag auf unbestimmte Zeit. Jede Seite kann mit einer Frist von 14 Tagen zum Ende eines Abrechnungsmonats kündigen. Textform genügt, zum Beispiel eine E-Mail. Nutzt der Betrieb den Dienst nach Vertragsende weiter, verlängert sich der Vertrag dadurch nicht (§ 545 BGB gilt nicht). Die Kündigung aus wichtigem Grund bleibt unberührt.</p>`);
    expect(html).toContain(`<p>(1) Das Entgelt beträgt je Standort im Monatstarif 39 € im Monat, für Standorte mit „Termin + Treue“ (§ 1 Abs. 6) 59 €; im Jahrestarif 299 € im Jahr, für Standorte mit „Termin + Treue“ 449 €. Für Standorte, die der Betrieb später hinzunimmt, zahlt er ab ihrem Starttag, im laufenden Abrechnungszeitraum anteilig nach Tagen.</p>`);
    // Legal, 10 Dec (founder Q-132): Jahrestarif renews with 14 days' notice and a reminder; the plate is sold; no setup fee line any more.
    expect(html).toContain("<p>(4) Im Jahrestarif läuft der Vertrag ein Vertragsjahr und verlängert sich jeweils um ein weiteres, wenn keine Seite mit einer Frist von 14 Tagen zum Ende des Vertragsjahres kündigt.");
    expect(html).toContain("Sonst wird nichts erstattet.</p>");
    expect(html).toContain("<p>(6) Das erste NFC-Schild kauft der Betrieb für einmalig 30 €; es gehört ihm, sobald es bezahlt ist.");
    expect(html).toContain("Weitere Schilder, auch als Ersatz, kosten je 30 €.</p>");
    expect(html).not.toContain("Einrichtungsgebühr");
    expect(html).toContain("Stellt der Anbieter einen Aufsteller, bleibt er sein Eigentum und wird nach Vertragsende auf Anfrage zurückgegeben. Für das NFC-Schild gilt § 3 Abs. 6.</p>");
    expect(html).toContain(`<p>(3) Das Entgelt für den ersten Abrechnungszeitraum zahlt der Betrieb beim Abschluss des Abos per SEPA-Lastschrift oder Karte über den Zahlungsdienstleister Stripe, im Inhaberbereich oder über einen Zahlungslink des Anbieters; dafür erteilt er ein SEPA-Lastschriftmandat oder hinterlegt eine Karte. Danach zieht der Anbieter das Entgelt jeweils zu Beginn des Abrechnungszeitraums auf demselben Weg ein und kündigt eine Lastschrift abweichend von der üblichen Frist mindestens zwei Tage vorher an. Die Rechnung erhält der Betrieb per E-Mail.</p>`);
    expect(html).toContain(`(2) Vor dem Starttag fällt kein Entgelt an; das NFC-Schild berechnet der Anbieter nach § 3 Abs. 6. Kündigt der Betrieb vor dem Starttag, endet der Vertrag mit Zugang der Kündigung. Hat der Betrieb „Konto erstellen“ vor dem ${OWNER_TERMS.stand} gewählt, gelten für seinen ersten Abrechnungsmonat weiter die Regeln der Fassung, die er damals angenommen hat.</p>`);
    expect(html).not.toMatch(/Monat kostenlos|kostenlose[nr]? Monat|gratis|zweiten Abrechnungsmonat|Programm beenden/);
    // ENG-339, Legal § 5 (23 Nov): Termin + Treue, word for word.
    expect(html).toContain("</p><p>(6) Auf Wunsch des Betriebs kann der Anbieter für einzelne Standorte „Termin + Treue“ einschalten. Für diese Standorte kommt die Terminbuchung hinzu: Die Kundschaft bucht Termine über ihre Karte und kann Erinnerungen einschalten, soweit Browser und Gerät Mitteilungen erlauben. Der Betrieb kann telefonisch vereinbarte Termine bei der Karte eintragen und die Online-Buchung für Karten mit nicht wahrgenommenen Terminen pausieren. Diese Funktionen bleiben erhalten, solange der Standort „Termin + Treue“ hat. Zahlungen und Anzahlungen für Termine sind nicht enthalten.</p><h2>§ 2 Start, Laufzeit, Kündigung</h2>");
    expect(html).toContain("</p><p>(5) „Termin + Treue“ gilt ab dem Tag, an dem der Anbieter es für den Standort einschaltet; für den Rest des laufenden Abrechnungszeitraums berechnet er den Unterschied anteilig nach Tagen mit der nächsten Rechnung. Der Betrieb kann in Textform zum Ende des laufenden Abrechnungszeitraums zurück zum Entgelt ohne „Termin + Treue“ wechseln. Ab dann können für den Standort keine neuen Termine gebucht oder eingetragen werden; bereits gebuchte Termine bleiben im Inhaberbereich sichtbar und exportierbar.</p><p>(6) Das erste NFC-Schild");
    // ENG-323, Legal's T-2 as § 1 (5), right after (4).
    expect(html).toContain(`zu diesem Zeitpunkt in Textform kündigen.</p><p>(5) Die Lage eines Standorts bestimmt der Betrieb über eine Suche, die Google Maps nutzt, sobald der Anbieter sie anbietet. Für diese Suche gelten die <a href="https://maps.google.com/help/terms_maps/" target="_blank" rel="noopener">Zusätzlichen Nutzungsbedingungen für Google Maps/Google Earth</a> und die <a href="https://policies.google.com/privacy" target="_blank" rel="noopener">Datenschutzerklärung von Google</a>.</p>`);
    expect(html).toContain("(1) Der Vertrag kommt zustande, wenn der Betrieb bei der Registrierung „Konto erstellen“ wählt.");
    // Legal § 7: the in-app cancellation is still hidden, so § 2 (3) names only the email.
    expect(html).toContain("Textform genügt, zum Beispiel eine E-Mail.");
    expect(html).not.toContain("„Programm beenden“ im Inhaberbereich");
    expect(html).toContain('Der <a href="/avv">Vertrag zur Auftragsverarbeitung</a> (AVV) ist Teil dieses Vertrags');
    expect(html).toContain("Diese Bedingungen kann der Betrieb auf dieser Seite jederzeit ausdrucken oder speichern. Frühere Fassungen schickt der Anbieter auf Anfrage.");
    expect(html).not.toMatch(/\{[^}]*\}|Entwurf/);
  });

  it("the AVV page is the web AVV: made with the terms, no signature block, no counsel marks", () => {
    const html = open(AvvPage, "true");
    expect(AvvMetadata.title).toBe("Vertrag zur Auftragsverarbeitung – Loynara");
    expect(html).toContain("<h1>Vertrag zur Auftragsverarbeitung</h1>");
    expect(html).toContain("nach den Vertragsbedingungen für Geschäfte (Hauptvertrag)");
    expect(html).toContain("Dieser Vertrag kommt zusammen mit dem Hauptvertrag zustande, wenn der Betrieb ihn bei der Registrierung annimmt. Das elektronische Format genügt (Art. 28 Abs. 9 DSGVO).");
    expect(html).toContain(">Anlage 3 · Unterauftragsverarbeiter</h2>");
    expect(html).toContain("Leistung: Versand von E-Mails an die Kundschaft (Bestätigung und Wiederherstellung; E-Mail-Angebote nur wenn freigeschaltet) und an das Team (Bestätigung der E-Mail-Adresse, Zurücksetzen des Passworts).");
    expect(html).not.toMatch(/⚖|Pilotvereinbarung|Unterschrift|\{\{/);
    // Reviewer F-1: the page's open fill-ins are exactly the ones the configuration gate reads.
    expect(html.includes("[[")).toBe(hasOpenMarks());
    for (const mark of Object.values(AVV_FILL_INS)) expect(html).toContain(mark);
    // Founder, 20 Nov: Google Wallet is in the AVV, with Google as its own controller (Legal's text B), not a sub-processor.
    expect(html).toContain("<p><strong>Google (nur wenn Google Wallet für den Betrieb freigeschaltet ist).</strong> Fügt eine Kundin oder ein Kunde die Karte zu Google Wallet hinzu, übermittelt der Anbieter auf Weisung des Betriebs über die Google Wallet API an Google. Vertragspartner der Google Wallet API ist die Google LLC, 1600 Amphitheatre Parkway, Mountain View, CA 94043, USA; für Daten aus dem Europäischen Wirtschaftsraum ist Google Ireland Limited, Gordon House, Barrow Street, Dublin 4, Irland, verantwortlich. Übermittelt werden zum Programm Name und Logo des Betriebs, Programmname, Farbe und, falls eingetragen, die Lage des Standorts; zur Karte Kartennummer, QR-Kartencode, Stempel- oder Punktestand, die nächste Prämie mit ihrem Status, den Vornamen, falls eingetragen, und, nur mit Einwilligung, Nachrichten des Betriebs auf dem Pass. Google verarbeitet diese Daten als eigener Verantwortlicher nach seinen eigenen Bedingungen und Datenschutzhinweisen; Google ist kein Unterauftragsverarbeiter im Sinne von § 5. Grundlage für den Drittlandbezug: EU-US Data Privacy Framework (Zertifizierung der Google LLC). Wird die Karte geschlossen oder neu ausgestellt, setzt der Anbieter den Pass auf ungültig und entfernt Kartennummer, QR-Kartencode, Stand und Vorname.</p>");
    expect(html.indexOf("<strong>Apple.</strong>")).toBeLessThan(html.indexOf("<strong>Google (nur wenn"));
    expect(html).toContain("<p><strong>Art der Verarbeitung:</strong> Erheben, Speichern, Abfragen, Verwenden, Anzeigen für das Team, Übermitteln an Unterauftragsverarbeiter und, soweit Google Wallet freigeschaltet ist, an Google als eigenen Verantwortlichen (Anlage 3), Export, Löschen.</p>");
    expect(html).toContain("Einträge eines Programms bei Google Wallet lassen sich nicht löschen; der Anbieter deaktiviert die Pässe und überschreibt den Eintrag mit neutralen Angaben ohne Namen und Logo des Betriebs.</p>");
    expect(html).not.toMatch(/UV-1[012]|<strong>Google<\/strong>,/);
    expect(html).toContain("Push-Dienste der Kassengeräte (Apple, Google, Mozilla)");
    expect(html).toContain("die physische Sicherheit verantworten diese Anbieter. Die Festplatten der Arbeitsgeräte sind verschlüsselt (FileVault); der Bildschirm sperrt sich nach 5 Minuten.</p>");
    expect(html).toContain("bei den Dienstleistern erreichbar. Zwei-Faktor-Anmeldung ist bei Railway, Cloudflare, Mailgun, dem Apple-Entwicklerkonto und GitHub eingeschaltet, ebenso beim Google-Konto, über das sich der Anbieter bei Dienstleistern anmeldet. Schlüssel und Passwörter");
    // Legal § 6 (20 Nov): Annex 2 says only what is true today; the restore test is a dated commitment, not a claim.
    expect(html).toContain("<strong>Verfügbarkeit und Wiederherstellung.</strong> Tägliche automatische Datenbanksicherung, verschlüsselt (age) und außerhalb des Hosters gespeichert. Der Anbieter prüft die Wiederherstellung aus einer Sicherung in einer getrennten Umgebung, erstmals bis zum 31. Dezember 2026, danach mindestens einmal im Kalendervierteljahr, und hält jeden Test mit Datum und Ergebnis fest. Jede Freigabe hält die vorherigen Versionen als Ziel für eine Rücknahme fest. Erreichbarkeit, Hintergrunddienst und Sicherung werden überwacht; bei einem Ausfall wird der Anbieter benachrichtigt.</p>");
    expect(html).toContain("Verbindungen zur Anwendung und zu den Dienstleistern laufen über HTTPS (TLS).");
    expect(html).toContain("Leistung: DNS, TLS und Schutz der Verbindung; Speicher für verschlüsselte Sicherungen (R2).");
    expect(html).not.toMatch(/bereits angewendet|öffentlichen Port|Cloudflare-Tunnel|Wiederherstellungsperson|Release-Protokoll|Alle Verbindungen|zuletzt am|Mobiltelefone/);
    expect(html).toContain("<strong>Mailgun</strong>, Mailgun Technologies, Inc., 112 E Pecan Street #1135, San Antonio, TX 78205, USA.");
    expect(Object.values(AVV_FILL_INS).filter(text => text.includes("[[")).map(text => text.slice(2, 7))).toEqual([]);
  });
});

// ENG-201: Legal's Loynara Termin texts, verbatim (legal-ops/2026-11-22-eng-201-termin-booking.md, B-1 to B-4).
describe("Loynara Termin legal texts", () => {
  it("the storage section no longer says the booking page keeps name and phone on the device (Legal, 22 Nov, § 25 TDDDG)", () => {
    const html = renderToStaticMarkup(createElement(DatenschutzPage)).replaceAll("<!-- -->", "");
    expect(html).toContain("<p>Loynara setzt auf deinem Gerät nur technisch notwendige Cookies und Browserspeicher ein. Sie verbinden dein Gerät mit deiner Karte, damit du sie wieder öffnen kannst und das Team einen Besuch für die richtige Karte bestätigen kann. Es gibt keine Werbe- oder Analyse-Cookies und keine Tracker von Drittanbietern.</p>");
    expect(html).not.toContain("bleiben auf deinem Gerät gespeichert, damit sie beim nächsten Termin schon eingetragen sind");
    expect(html).toContain("Stand: 11. Dezember 2026.");
  });

  it("the privacy notice's Terminbuchung section is Legal's five paragraphs, in order, and nothing of the old one", () => {
    const html = renderToStaticMarkup(createElement(DatenschutzPage)).replaceAll("<!-- -->", "");
    const section = html.slice(html.indexOf('<h2 id="terminbuchung">'), html.indexOf('<h2 id="vorname">'));
    expect(section).toBe(['<h2 id="terminbuchung">Terminbuchung</h2>',
      "<p><strong>Terminbuchung.</strong> Bietet das Geschäft Online-Termine an, kannst du über deine Karte einen Termin buchen. Vereinbarst du einen Termin am Telefon, kann das Geschäft ihn über deine Kartennummer bei deiner Karte eintragen. Dafür speichern wir deinen Namen, freiwillig deine Telefonnummer, die gebuchte Leistung mit Mitarbeiterin oder Mitarbeiter, Datum und Uhrzeit sowie den Verlauf des Termins (angefragt, bestätigt, verschoben, abgesagt, erledigt oder nicht erschienen). Das Geschäft sieht Name und Telefonnummer bei seinen Terminen und kann sie exportieren. Rechtsgrundlage ist die Durchführung des Termins (Art. 6 Abs. 1 Buchst. b DSGVO).</p>",
      "<p><strong>Erinnerungen.</strong> Schaltest du auf deiner Karte Erinnerungen ein, speichern wir die Push-Adresse deines Browsers. Du bekommst dann einen Tag und zwei Stunden vor dem Termin eine Mitteilung, außerdem eine, wenn das Geschäft deinen Termin bestätigt, verschiebt oder absagt. Zwischen 21 und 8 Uhr schicken wir keine Mitteilungen, außer das Geschäft sagt einen Termin vor 8 Uhr ab, verschiebt oder bestätigt ihn. Sie gehen verschlüsselt über den Push-Dienst deines Browsers (zum Beispiel von Apple, Google oder Mozilla). Schaltest du die Erinnerungen aus, löschen wir die Push-Adresse. Rechtsgrundlage ist die Durchführung des Termins (Art. 6 Abs. 1 Buchst. b DSGVO).</p>",
      "<p><strong>Zeit für den nächsten Termin.</strong> Eine Mitteilung, wenn es Zeit für den nächsten Termin wäre, bekommst du nur mit deiner ausdrücklichen Einwilligung: höchstens einmal nach jedem Termin, zwischen 8 und 20 Uhr, und sie zählt zu den höchstens zwei Nachrichten pro Woche. Die Einwilligung wird mit Zeitpunkt und Textversion protokolliert, und du kannst sie jederzeit auf deiner Karte widerrufen. Rechtsgrundlage ist deine Einwilligung (Art. 6 Abs. 1 Buchst. a DSGVO).</p>",
      "<p><strong>Nicht erschienen.</strong> Das Geschäft sieht, wie oft du in den letzten zwölf Monaten nicht zu einem gebuchten Termin gekommen bist. Hat das Geschäft eine Grenze eingestellt (zum Beispiel drei Mal), pausiert die Online-Buchung für deine Karte danach automatisch; das Geschäft kann sie auch selbst pausieren und wieder freigeben. Anrufen kannst du das Geschäft weiterhin, und Stempel oder Punkte bleiben unberührt. Rechtsgrundlage ist das berechtigte Interesse des Geschäfts, frei gehaltene Termine nicht zu verlieren (Art. 6 Abs. 1 Buchst. f DSGVO).</p>",
      "<p><strong>Speicherdauer.</strong> Name und Telefonnummer löschen wir zwölf Monate nach dem Termin, spätestens wenn du die Karte schließt oder das Geschäft seinen Vertrag mit Loynara beendet. Schließt du die Karte, löschen wir Name, Telefonnummer und Push-Adresse und sagen offene Termine ab; der Verlauf bleibt ohne Namen bei den Buchungen deiner Karte.</p>",
    ].join(""));
  });

  it("the participation terms carry the Online-Termine paragraph in Teilnahme", () => {
    const html = renderToStaticMarkup(createElement(TeilnahmebedingungenPage));
    const teilnahme = html.slice(html.indexOf('<h2 id="teilnahme">'), html.indexOf('<h2 id="stempel-punkte-und-praemien">'));
    expect(teilnahme).toContain("<p><strong>Online-Termine.</strong> Bietet das Geschäft Online-Termine an, vereinbarst du den Termin direkt mit dem Geschäft. Vor dem Buchen siehst du seine Regeln: bis wann du absagen kannst, wie oft du verschieben kannst und was gilt, wenn du nicht erscheinst. Kommst du mehrmals nicht zu gebuchten Terminen, kann das Geschäft die Online-Buchung für deine Karte pausieren; Stempel und Punkte bleiben erhalten.</p>");
  });

  it("the AVV Fassung with Terminbuchung: Anlage 1 and 3 additions, and the booking switch needs this Fassung", () => {
    const html = renderToStaticMarkup(createElement(AvvPage)).replaceAll("<!-- -->", "");
    for (const part of [
      "<p><strong>Betroffene Personen:</strong> (a) Kundinnen und Kunden des Betriebs, die eine Karte anlegen, einschließlich Personen, die über eine Empfehlung kommen. (b) Beschäftigte und andere Personen, denen der Betrieb Zugang gibt (Leitung, Kasse), sowie Beschäftigte, die der Betrieb für Termine einträgt, auch ohne eigenen Zugang.</p>",
      "; Terminbuchung: Name, freiwillig Telefonnummer, Leistung, Mitarbeiterin oder Mitarbeiter, Datum und Uhrzeit, Verlauf des Termins, Zahl nicht wahrgenommener Termine in zwölf Monaten, Pause der Online-Buchung mit Grund; Push-Adresse des Browsers für Erinnerungen; Einwilligung in die Mitteilung zum nächsten Termin mit Zeitpunkt und Textversion; Art und Zeitpunkt versendeter Mitteilungen",
      "<p><strong>Nicht erhoben:</strong> Anschrift, Geburtsdatum und Zahlungsdaten der Kundschaft; Name und Telefonnummer nur bei einer Terminbuchung, ein Vorname nur, wenn die Kundin oder der Kunde ihn selbst einträgt.",
      "Push-Abonnement des Kassengeräts (falls genutzt); Anmeldedaten: Passwort nur als Prüfwert, bei Passkeys öffentlicher Schlüssel, Kennung, Zähler und Angaben zum Speicherort; für Termine: Name, Arbeitszeiten und Leistungen, auch für Beschäftigte ohne Zugang.</p>",
      "Benachrichtigung auf dem Kassengerät, Online-Terminbuchung und Eintragen telefonisch vereinbarter Termine bei der Karte, mit Erinnerungen und Umgang mit nicht wahrgenommenen Terminen; Anrede mit einem Vornamen, den die Kundin oder der Kunde mit Einwilligung selbst einträgt, auf der Karte, dem Wallet-Pass und für das Team.</p>",
      "Push-Dienste der Kassengeräte (Apple, Google, Mozilla) erhalten nur eine verschlüsselte Benachrichtigung ohne Kundendaten. Mitteilungen zu Terminen gehen verschlüsselt über den Push-Dienst des Browsers der Kundin oder des Kunden; diesen Dienst wählt der Browser, nicht der Anbieter.",
    ]) expect(html).toContain(part);
    expect(html).not.toContain("Nicht erhoben:</strong> Name, Telefonnummer");
    expect(OWNER_AVV.version >= BOOKING_AVV_VERSION).toBe(true);
    // ENG-371 (Legal § 5): the deletion after 12 months is a processing step the instruction names.
    expect(html).toContain("Vorname, Kontakt- und Wiederherstellungsdaten entfernt. Name und Telefonnummer aus Terminbuchungen werden zwölf Monate nach dem Termin gelöscht. Buchungen,");
    // ENG-339: new sign-ups accept the terms Fassung with „Termin + Treue“ (OWNER_TERMS is what /register records).
    expect(OWNER_TERMS.version >= BOOKING_TERMS_VERSION).toBe(true);
    expect(html).toContain(OWNER_AVV.stand);
  });

  it("the rebook consent box is Legal's v2 text", () => {
    expect(REBOOK_CONSENT).toEqual({ version: "booking-rebook-v2", label: "Das Geschäft darf mir eine Mitteilung schicken, wenn es Zeit für den nächsten Termin wäre.", description: "Höchstens einmal nach jedem Termin, nie nachts. Freiwillig, jederzeit hier abschaltbar." });
  });
});

// Guest first name: Legal's texts, verbatim (legal-ops/2026-12-10-guest-first-name.md).
describe("guest first name legal texts", () => {
  it("the privacy notice has the „Vorname“ section before „Geburtstag“, on consent", () => {
    const html = renderToStaticMarkup(createElement(DatenschutzPage)).replaceAll("<!-- -->", "");
    expect(html).toContain('<h2 id="vorname">Vorname</h2><p>Nach deinem ersten Stempel fragt dich deine Karte einmal nach deinem Vornamen. Die Angabe ist freiwillig; die Karte funktioniert auch ohne. Trägst du einen Vornamen ein, zeigen ihn deine Karte und deine Wallet-Karte, und das Team des Geschäfts sieht ihn an der Kasse, bei Terminen, in der Kundenübersicht und in seinem Datenexport. Für Nachrichten oder Werbung wird er nicht genutzt. Du kannst ihn auf deiner Karte jederzeit ändern oder löschen. Löschst du ihn, entfernen wir ihn sofort; deine Wallet-Karte zeigt ihn nach ihrer nächsten Aktualisierung nicht mehr. Spätestens wenn du die Karte schließt oder das Geschäft seinen Vertrag mit Loynara beendet, löschen wir ihn. Rechtsgrundlage ist deine Einwilligung (Art. 6 Abs. 1 Buchst. a DSGVO). Sie wird mit Zeitpunkt und Textversion protokolliert; mit dem Löschen widerrufst du sie.</p><h2 id="geburtstag">');
    for (const part of ["(zu Vorname und Terminbuchung siehe unten)", "Das Geschäft sieht den Stand und den Verlauf deiner Karte, deinen Vornamen, wenn du ihn eingetragen hast, sowie Namen und Telefonnummer, die du bei einer Terminbuchung angibst.",
      "Beim Schließen werden Link und QR-Code ungültig, dein Vorname und hinterlegte Kontakt- und Wiederherstellungsdaten werden entfernt."]) expect(html).toContain(part);
    expect(html).not.toContain("aber keinen Namen");
  });

  it("the AVV lists the first name in Anlage 1 and 2, and names turn on only with this Fassung or a later one", () => {
    const html = renderToStaticMarkup(createElement(AvvPage)).replaceAll("<!-- -->", "");
    for (const part of ["; Vorname, den die Kundin oder der Kunde selbst einträgt, mit Zeitpunkt und Textversion der Einwilligung.</p>",
      "Kein Pflichtname und keine Pflicht-E-Mail für die Karte. Das Team sieht Kartennummern und einen Vornamen nur, wenn die Kundin oder der Kunde ihn selbst eingetragen hat."]) expect(html).toContain(part);
    expect(html).not.toContain("Kartennummern statt Namen");
    expect(GUEST_NAME_AVV_VERSION).toBe(OWNER_AVV.version);
  });

  it("the line under the field is Legal's", () => {
    expect(nameFieldText("Café Kurz")).toBe("Freiwillig. Dein Vorname steht dann auf deiner Karte und in deiner Wallet, und das Team von Café Kurz sieht ihn. Du kannst ihn jederzeit ändern oder löschen.");
  });
});
