import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { billingInvoices, bookingAppointments, bookingServices, bookingStaff, billingLocationPlans, cardBirthdays, cardSecurityEvents, consentEvents, ledgerEntries, locations, memberships, programRuleVersions, programs, redemptions, rewardVersions, rewards, staffAuditEvents, staffRoles, subscriptions, tenants, walletMessageConsents } from "@/db/schema";
import { DomainError } from "./loyalty";
import { validCardToken } from "./card-lifecycle";
import { formatCardLocator } from "./card-locator";
import { assertExportOpen } from "./programme-end";
import { uuidPattern } from "./retention";
import { programInForce } from "./rule-versions";
import { CONSENT_TEXTS } from "./wallet-message-rules";

const MAX_ROWS = 50_000;
function checked<T>(rows: T[], label: string) {
  if (rows.length > MAX_ROWS) throw new DomainError("EXPORT_TOO_LARGE", `${label} exceeds the single-file export limit`);
  return rows;
}
/**
 * The wording behind a stored version, with today's names. A version without wording (a rollback past the release that added
 * it) must not cost the owner the export: its row stays, its text is null, and the log names the version.
 */
function consentWording(version: string, shop: string, location: string) {
  if (Object.hasOwn(CONSENT_TEXTS, version)) return CONSENT_TEXTS[version](shop, location);
  console.error(`Consent text version ${version} has no wording`);
  return null;
}
/** One entry per version and location: the wording names the location, and a shop can have several. */
function shopConsentTexts(consents: Array<{ textVersion: string; membershipId: string }>, members: Array<{ id: string; programId: string }>, programList: Array<{ id: string; locationId: string }>, locationList: Array<{ id: string; name: string }>, shop: string) {
  const programOf = new Map(members.map(member => [member.id, member.programId]));
  const locationOf = new Map(programList.map(program => [program.id, program.locationId]));
  const names = new Map(locationList.map(location => [location.id, location.name]));
  const pairs = new Map(consents.map(({ textVersion, membershipId }) => {
    const locationId = locationOf.get(programOf.get(membershipId)!)!;
    return [`${textVersion}\0${locationId}`, { version: textVersion, locationId }];
  }));
  return [...pairs.values()].map(({ version, locationId }) => ({ version, locationId, text: consentWording(version, shop, names.get(locationId)!) }));
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function ownerTenantId(tx: Tx, actorUserId: string) {
  const [owner] = await tx.select().from(staffRoles).where(and(eq(staffRoles.userId, actorUserId), eq(staffRoles.role, "owner"), eq(staffRoles.active, true))).limit(1);
  if (!owner) throw new DomainError("FORBIDDEN", "Das darf nur die Inhaberin oder der Inhaber.");
  return owner.tenantId;
}

export async function getMerchantExport(actorUserId: string) {
  // Owner authorization and every exported category share one committed snapshot.
  return db.transaction(async (tx) => {
    const tenantId = await ownerTenantId(tx, actorUserId);
    await assertExportOpen(tx, tenantId);
    const [[tenant], [subscription], locationRows, programRows, rewardRows, versionRows, membershipRows, ledgerRows, redemptionRows, consentRows, roleRows, auditRows, planRows, invoiceRows, securityRows, walletConsentRows, ruleVersionRows] = await Promise.all([
      tx.select().from(tenants).where(eq(tenants.id, tenantId)),
      tx.select().from(subscriptions).where(eq(subscriptions.tenantId, tenantId)),
      tx.select({ id: locations.id, name: locations.name, city: locations.city, country: locations.country, timezone: locations.timezone, brandColor: locations.brandColor, latitude: locations.latitude, longitude: locations.longitude, googlePlaceId: locations.googlePlaceId, placeLocationFetchedAt: locations.placeLocationFetchedAt, createdAt: locations.createdAt }).from(locations).where(eq(locations.tenantId, tenantId)).limit(MAX_ROWS + 1),
      tx.select().from(programs).where(eq(programs.tenantId, tenantId)).limit(MAX_ROWS + 1),
      tx.select().from(rewards).where(eq(rewards.tenantId, tenantId)).limit(MAX_ROWS + 1),
      tx.select().from(rewardVersions).where(eq(rewardVersions.tenantId, tenantId)).limit(MAX_ROWS + 1),
      tx.select({ id: memberships.id, cardLocator: memberships.cardLocator, firstName: memberships.firstName, programId: memberships.programId, balance: memberships.balance, createdAt: memberships.createdAt, closedAt: memberships.closedAt }).from(memberships).where(eq(memberships.tenantId, tenantId)).limit(MAX_ROWS + 1),
      tx.select().from(ledgerEntries).where(eq(ledgerEntries.tenantId, tenantId)).limit(MAX_ROWS + 1),
      tx.select().from(redemptions).where(eq(redemptions.tenantId, tenantId)).limit(MAX_ROWS + 1),
      tx.select().from(consentEvents).where(eq(consentEvents.tenantId, tenantId)).limit(MAX_ROWS + 1),
      tx.select({ userId: staffRoles.userId, role: staffRoles.role, locationId: staffRoles.locationId, active: staffRoles.active, createdAt: staffRoles.createdAt }).from(staffRoles).where(eq(staffRoles.tenantId, tenantId)).limit(MAX_ROWS + 1),
      tx.select().from(staffAuditEvents).where(eq(staffAuditEvents.tenantId, tenantId)).orderBy(desc(staffAuditEvents.createdAt), desc(staffAuditEvents.id)).limit(MAX_ROWS + 1),
      tx.select().from(billingLocationPlans).where(eq(billingLocationPlans.tenantId, tenantId)).limit(MAX_ROWS + 1),
      tx.select().from(billingInvoices).where(eq(billingInvoices.tenantId, tenantId)).limit(MAX_ROWS + 1),
      tx.select().from(cardSecurityEvents).where(eq(cardSecurityEvents.tenantId, tenantId)).orderBy(desc(cardSecurityEvents.createdAt)).limit(MAX_ROWS + 1),
      tx.select().from(walletMessageConsents).where(eq(walletMessageConsents.tenantId, tenantId)).limit(MAX_ROWS + 1),
      tx.select().from(programRuleVersions).where(eq(programRuleVersions.tenantId, tenantId)).limit(MAX_ROWS + 1),
    ]);
    if (!tenant) throw new DomainError("NOT_FOUND", "Dieses Geschäft haben wir nicht gefunden.");
    return {
      // 4: card locators on memberships; card security events (reissues with actor, reason and verification method).
      // 5: Wallet message consents, the shop's proof of each customer's opt-in and withdrawal (ENG-174).
      // 6: consentTexts, the wording behind each consent version (ENG-174b).
      // 7: programRuleVersions, the rules as they stood at each version, so a shop can show what applied when (ENG-174c).
      formatVersion: 7,
      exportedAt: new Date().toISOString(),
      scope: "owner-business-data-without-card-or-contact-credentials",
      tenant,
      subscription,
      // A point from Google (a fetch time) is Google's content, kept 30 days at most: the export names its place id instead (Legal, ENG-323).
      locations: checked(locationRows, "Locations").map(({ placeLocationFetchedAt, latitude, longitude, ...location }) => placeLocationFetchedAt ? location : { ...location, latitude, longitude }),
      programs: checked(programRows, "Programs"),
      programRuleVersions: checked(ruleVersionRows, "Program rule versions"),
      rewards: checked(rewardRows, "Rewards"),
      rewardVersions: checked(versionRows, "Reward versions"),
      memberships: checked(membershipRows, "Memberships").map(row => ({ ...row, cardLocator: formatCardLocator(row.cardLocator) })),
      ledger: checked(ledgerRows, "Ledger"),
      redemptions: checked(redemptionRows, "Redemptions"),
      consentEvents: checked(consentRows, "Consent events"),
      walletMessageConsents: checked(walletConsentRows, "Wallet message consents"),
      consentTexts: shopConsentTexts(walletConsentRows, membershipRows, programRows, locationRows, tenant.name),
      staff: checked(roleRows, "Staff roles"),
      staffAuditEvents: checked(auditRows, "Staff audit events"),
      billingLocationPlans: checked(planRows, "Billing location plans"),
      billingInvoices: checked(invoiceRows, "Billing fixture invoices"),
      cardSecurityEvents: checked(securityRows, "Card security events"),
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

// ENG-004: Excel-ready CSV for German shop owners (UTF-8 with BOM, semicolons, German dates in Europe/Berlin).
export type MerchantCsvKind = "karten" | "buchungen" | "appointments";
const berlinDate = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" });
const berlinTime = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const berlinIsoDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" });
const day = (at: Date | null) => at ? berlinDate.format(at) : "";

/** A text cell. A leading = + - @, tab or carriage return (OWASP) gets an apostrophe so Excel never runs it as a formula; quotes wrap separators. */
export function csvText(value: string | null | undefined) {
  const text = value ?? "";
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[";\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
const csv = (header: string[], rows: string[][]) => "﻿" + [header, ...rows].map(row => row.join(";")).join("\r\n") + "\r\n";

/** Vorgang wording from Product's ENG-004 note (18 Oct). */
export function ledgerVorgang(kind: string, source: string, programType: string) {
  const unit = programType === "points" ? "Punkte" : "Stempel";
  if (source === "synthetic_seed" || source === "legacy_unclassified") return "Sonstige Buchung";
  if (kind === "redeem") return "Prämie eingelöst";
  if (kind === "reversal") return "Korrektur";
  if (kind === "expiry" || source === "expiry") return "Punkte verfallen";
  if (source === "staff_online") return unit;
  if (source === "staff_offline") return `${unit} (offline)`;
  if (source === "welcome_bonus" || source === "head_start") return "Startbonus";
  if (source === "happy_hour") return "Happy Hour";
  if (source === "nfc_tap") return `${unit} (NFC automatisch)`;
  if (source === "referral_bonus") return "Empfehlungsbonus";
  if (source === "challenge_bonus") return "Challenge-Bonus";
  if (source === "winback_bonus") return "Willkommen-zurück-Bonus";
  if (source === "birthday_bonus") return "Geburtstags-Bonus";
  return "Sonstige Buchung";
}

const APPOINTMENT_STATUS: Record<string, string> = { requested: "Angefragt", confirmed: "Bestätigt", done: "Erledigt", no_show: "Nicht erschienen", cancelled_by_customer: "Vom Kunden abgesagt", cancelled_by_shop: "Vom Geschäft abgesagt" };
const euros = (minor: number) => (minor / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });

/**
 * Owner-only CSV of the owner's own tenant: card numbers (locators) only, never card tokens or scan codes. Karten and
 * Buchungen carry no contact data; Termine carry the name and phone the customer gave the shop for the appointment.
 * `locationId` (the selected location, else the oldest) only scopes the appointments.
 */
export async function getMerchantCsv(actorUserId: string, kind: MerchantCsvKind, locationId: string | null = null) {
  return db.transaction(async (tx) => {
    const tenantId = await ownerTenantId(tx, actorUserId);
    await assertExportOpen(tx, tenantId);
    const filename = `loynara-${kind}-${berlinIsoDate.format(new Date())}.csv`;
    if (kind === "appointments") {
      const [location] = await tx.select({ id: locations.id, timezone: locations.timezone }).from(locations)
        .where(and(eq(locations.tenantId, tenantId), locationId && uuidPattern.test(locationId) ? eq(locations.id, locationId) : undefined))
        .orderBy(asc(locations.createdAt), asc(locations.id)).limit(1);
      if (!location) throw new DomainError("NOT_FOUND", "Diesen Standort haben wir nicht gefunden.");
      const rows = checked(await tx.select({ start: sql<Date>`lower(${bookingAppointments.during})`.mapWith(value => new Date(value)), service: bookingServices.name, staff: bookingStaff.name, customerName: bookingAppointments.customerName, customerPhone: bookingAppointments.customerPhone, cardLocator: memberships.cardLocator, status: bookingAppointments.status, lateCancel: bookingAppointments.lateCancel, priceMinor: bookingAppointments.priceMinor, durationMin: bookingAppointments.durationMin, createdAt: bookingAppointments.createdAt, cancelledAt: bookingAppointments.cancelledAt })
        .from(bookingAppointments)
        .innerJoin(bookingServices, and(eq(bookingServices.tenantId, bookingAppointments.tenantId), eq(bookingServices.id, bookingAppointments.serviceId)))
        .innerJoin(bookingStaff, and(eq(bookingStaff.tenantId, bookingAppointments.tenantId), eq(bookingStaff.id, bookingAppointments.staffId)))
        .innerJoin(memberships, and(eq(memberships.tenantId, bookingAppointments.tenantId), eq(memberships.id, bookingAppointments.membershipId)))
        .where(and(eq(bookingAppointments.tenantId, tenantId), eq(bookingAppointments.locationId, location.id)))
        .orderBy(desc(sql`lower(${bookingAppointments.during})`), desc(bookingAppointments.id)).limit(MAX_ROWS + 1), "Appointments");
      const localDate = new Intl.DateTimeFormat("de-DE", { timeZone: location.timezone, day: "2-digit", month: "2-digit", year: "numeric" });
      const localTime = new Intl.DateTimeFormat("de-DE", { timeZone: location.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
      const localDay = (at: Date | null) => at ? localDate.format(at) : "";
      return { filename, body: csv(["Datum", "Uhrzeit", "Leistung", "Team", "Kunde", "Telefon", "Kartennummer", "Status", "Preis (Listenpreis, €)", "Dauer (Minuten)", "Erstellt am", "Abgesagt am"], rows.map(row => [
        localDay(row.start), localTime.format(row.start), csvText(row.service), csvText(row.staff), csvText(row.customerName), csvText(row.customerPhone), csvText(formatCardLocator(row.cardLocator)),
        `${APPOINTMENT_STATUS[row.status] ?? row.status}${row.lateCancel ? " (kurzfristig)" : ""}`, euros(row.priceMinor), String(row.durationMin), localDay(row.createdAt), localDay(row.cancelledAt),
      ])) };
    }
    if (kind === "karten") {
      const rows = checked(await tx.select({ cardLocator: memberships.cardLocator, program: programs.name, balance: memberships.balance, createdAt: memberships.createdAt, closedAt: memberships.closedAt })
        .from(memberships).innerJoin(programs, and(eq(programs.tenantId, memberships.tenantId), eq(programs.id, memberships.programId)))
        .where(eq(memberships.tenantId, tenantId)).orderBy(asc(memberships.createdAt), asc(memberships.id)).limit(MAX_ROWS + 1), "Memberships");
      return { filename, body: csv(["Kartennummer", "Programm", "Aktueller Stand", "Ausgestellt am", "Geschlossen am"], rows.map(row => [csvText(formatCardLocator(row.cardLocator)), csvText(row.program), String(row.balance), day(row.createdAt), day(row.closedAt)])) };
    }
    const [rows, staff] = await Promise.all([
      tx.select({ createdAt: ledgerEntries.createdAt, cardLocator: memberships.cardLocator, location: locations.name, kind: ledgerEntries.kind, source: ledgerEntries.source, programType: programs.type, delta: ledgerEntries.delta, reason: ledgerEntries.reason, actorUserId: ledgerEntries.actorUserId })
        .from(ledgerEntries)
        .innerJoin(memberships, and(eq(memberships.tenantId, ledgerEntries.tenantId), eq(memberships.id, ledgerEntries.membershipId)))
        .innerJoin(programs, and(eq(programs.tenantId, memberships.tenantId), eq(programs.id, memberships.programId)))
        .innerJoin(locations, and(eq(locations.tenantId, ledgerEntries.tenantId), eq(locations.id, ledgerEntries.locationId)))
        .where(eq(ledgerEntries.tenantId, tenantId)).orderBy(asc(ledgerEntries.createdAt), asc(ledgerEntries.id)).limit(MAX_ROWS + 1),
      // Name only, never email, and only for people with a role in this tenant; anyone else reads "unbekannt".
      tx.execute<{ id: string; name: string }>(sql`SELECT u.id, u.name FROM "user" u JOIN staff_roles r ON r.user_id = u.id WHERE r.tenant_id = ${tenantId}`),
    ]);
    const names = new Map(staff.rows.map(row => [row.id, row.name.trim()]));
    return { filename, body: csv(["Datum", "Uhrzeit", "Kartennummer", "Standort", "Vorgang", "Menge", "Grund", "Bestätigt von"], checked(rows, "Ledger").map(row => [
      day(row.createdAt), berlinTime.format(row.createdAt), csvText(formatCardLocator(row.cardLocator)), csvText(row.location), ledgerVorgang(row.kind, row.source, row.programType), String(row.delta), csvText(row.reason),
      csvText(row.source === "nfc_tap" ? "NFC automatisch" : (row.actorUserId && names.get(row.actorUserId)) || "unbekannt"),
    ])) };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function getCustomerExport(cardToken: string) {
  if (!validCardToken(cardToken)) throw new DomainError("NOT_FOUND", "Diese Karte haben wir nicht gefunden.");
  // Membership balance and exported activity must come from one committed
  // snapshot, including when an award/redeem completes between these reads.
  return db.transaction(async (tx) => {
    const [card] = await tx.select({ id: memberships.id, cardLocator: memberships.cardLocator, firstName: memberships.firstName, tenantId: memberships.tenantId, programId: memberships.programId, balance: memberships.balance, createdAt: memberships.createdAt }).from(memberships).where(and(eq(memberships.cardToken, cardToken), isNull(memberships.closedAt)));
    if (!card) throw new DomainError("NOT_FOUND", "Diese Karte haben wir nicht gefunden.");
    const [[program], entries, redemptionRows, consentRows, walletConsentRows, [birthday], [names], appointmentRows] = await Promise.all([
      tx.select().from(programs).where(and(eq(programs.id, card.programId), eq(programs.tenantId, card.tenantId))),
      tx.select({ id: ledgerEntries.id, delta: ledgerEntries.delta, kind: ledgerEntries.kind, reason: ledgerEntries.reason, reversalOfId: ledgerEntries.reversalOfId, createdAt: ledgerEntries.createdAt }).from(ledgerEntries).where(and(eq(ledgerEntries.tenantId, card.tenantId), eq(ledgerEntries.membershipId, card.id))).limit(MAX_ROWS + 1),
      tx.select({ rewardTitle: redemptions.rewardTitle, cost: redemptions.cost, createdAt: redemptions.createdAt }).from(redemptions).where(and(eq(redemptions.tenantId, card.tenantId), eq(redemptions.membershipId, card.id))).limit(MAX_ROWS + 1),
      tx.select({ channel: consentEvents.channel, purpose: consentEvents.purpose, granted: consentEvents.granted, noticeVersion: consentEvents.noticeVersion, source: consentEvents.source, createdAt: consentEvents.createdAt }).from(consentEvents).where(and(eq(consentEvents.tenantId, card.tenantId), eq(consentEvents.membershipId, card.id))).limit(MAX_ROWS + 1),
      tx.select({ textVersion: walletMessageConsents.textVersion, givenAt: walletMessageConsents.givenAt, withdrawnAt: walletMessageConsents.withdrawnAt }).from(walletMessageConsents).where(and(eq(walletMessageConsents.tenantId, card.tenantId), eq(walletMessageConsents.membershipId, card.id))).limit(MAX_ROWS + 1),
      // The customer's own stored birthday (ENG-049, Art. 15/20); never in the shop's exports.
      tx.select({ day: cardBirthdays.day, month: cardBirthdays.month }).from(cardBirthdays).where(and(eq(cardBirthdays.tenantId, card.tenantId), eq(cardBirthdays.membershipId, card.id))),
      tx.select({ shop: tenants.name, location: locations.name }).from(programs).innerJoin(locations, and(eq(locations.id, programs.locationId), eq(locations.tenantId, programs.tenantId))).innerJoin(tenants, eq(tenants.id, programs.tenantId)).where(and(eq(programs.id, card.programId), eq(programs.tenantId, card.tenantId))),
      tx.select({ start: sql<Date>`lower(${bookingAppointments.during})`.mapWith(value => new Date(value)), service: bookingServices.name, staff: bookingStaff.name, status: bookingAppointments.status, priceMinor: bookingAppointments.priceMinor, customerName: bookingAppointments.customerName, customerPhone: bookingAppointments.customerPhone })
        .from(bookingAppointments)
        .innerJoin(bookingServices, and(eq(bookingServices.tenantId, bookingAppointments.tenantId), eq(bookingServices.id, bookingAppointments.serviceId)))
        .innerJoin(bookingStaff, and(eq(bookingStaff.tenantId, bookingAppointments.tenantId), eq(bookingStaff.id, bookingAppointments.staffId)))
        .where(and(eq(bookingAppointments.tenantId, card.tenantId), eq(bookingAppointments.membershipId, card.id))).orderBy(asc(sql`lower(${bookingAppointments.during})`)).limit(MAX_ROWS + 1),
    ]);
    // The rule in force (ENG-100), not a change still waiting for its date.
    const { name, type, rulesText } = await programInForce(tx, program);
    return { formatVersion: 1, exportedAt: new Date().toISOString(), scope: "card-activity-with-booking-contact-details", membership: { id: card.id, cardLocator: formatCardLocator(card.cardLocator), firstName: card.firstName, balance: card.balance, createdAt: card.createdAt }, program: { name, type, rulesText }, ledger: checked(entries, "Card ledger"), redemptions: checked(redemptionRows, "Card redemptions"), consentEvents: checked(consentRows, "Card consent events"), walletMessageConsents: checked(walletConsentRows, "Card Wallet message consents"), consentTexts: [...new Set(walletConsentRows.map(row => row.textVersion))].map(version => ({ version, text: consentWording(version, names.shop, names.location) })), birthday: birthday ?? null, appointments: checked(appointmentRows, "Card appointments") };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
