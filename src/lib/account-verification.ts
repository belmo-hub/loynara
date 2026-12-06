import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { emailSuppressions } from "@/db/schema";
import { operatorLines } from "./operator-footer";
import { enforceRateLimit, RateLimitError } from "./rate-limit";
import { recipientHashes, transactionalProvider } from "./transactional-email";

/**
 * ENG-278/ENG-279: mail about the account itself, in fixed words. Nothing the person typed (their name, a shop name) goes
 * into it, and each link is built here from the token, so no request can choose where it leads. Per address and kind,
 * whoever asks, at most three mails an hour per kind and five a day across both kinds.
 */
async function sendAccountMail(scope: string, email: string, subject: string, body: string, html: string): Promise<"sent" | "limited" | "unavailable"> {
  const limits = [{ scope, max: 3, windowSeconds: 60 * 60 }, { scope: "auth_account_email_day", max: 5, windowSeconds: 24 * 60 * 60 }];
  try { for (const limit of limits) await enforceRateLimit({ ...limit, identity: email.toLowerCase() }); }
  catch (error) { if (error instanceof RateLimitError) return "limited"; throw error; }
  const provider = transactionalProvider();
  if (!provider) return "unavailable";
  // Not reserved in email_deliveries, which keys on a shop's outbox job: an account has no shop yet. Suppressions hold.
  const [suppressed] = await db.select().from(emailSuppressions).where(inArray(emailSuppressions.recipientHash, recipientHashes(email)));
  if (suppressed && suppressed.reason !== "unsubscribed") return "unavailable";
  const result = await provider.send({ to: email, jobId: randomUUID(), subject, body, html });
  return result.state === "accepted" || result.state === "delivered" ? "sent" : "unavailable";
}

const appLink = (path: string, query: Record<string, string>, fragment?: Record<string, string>) => {
  const link = new URL(path, process.env.BETTER_AUTH_URL ?? "http://localhost:3000");
  for (const [key, value] of Object.entries(query)) link.searchParams.set(key, value);
  // A fragment never reaches a server or proxy log; the page reads it in the browser.
  if (fragment) link.hash = new URLSearchParams(fragment).toString();
  return link.toString();
};

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character] ?? character);

type AccountMail = { lead: string; button: string; href: string; notes: string[] };

const SUPPORT = "support@getloynara.com";
const LINK_INTRO = "Oder öffne diesen Link in deinem Browser:";
const SUPPORT_LINE = `Bei Fragen schreibe uns an ${SUPPORT}.`;

/**
 * The HTML part (sales review 4, Design 3 Dec): the same fixed words as the text part, one button, the link written out
 * under it for clients that drop buttons. Inline styles and tables only, nothing loaded from anywhere (a remote image or
 * font would tell us the mail was opened); light only.
 */
function accountMailHtml(mail: AccountMail) {
  const small = "margin:0 0 12px;font-size:14px;line-height:20px;color:#58645C";
  const href = escapeHtml(mail.href);
  const link = (target: string, text: string) => `<a href="${target}" style="color:#245D47">${text}</a>`;
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"></head>
<body style="margin:0;padding:0;background:#EEF0EF"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EEF0EF"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#FFFFFF;border-radius:20px"><tr><td style="padding:24px;font-family:Manrope,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:24px;color:#17291F">
<p style="margin:0 0 24px;font-size:20px;line-height:28px;font-weight:800">Loynara</p>
<p style="margin:0 0 24px">Hallo,<br>${escapeHtml(mail.lead)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px"><tr><td align="center" style="height:48px;border-radius:28px;background:#245D47"><a href="${href}" style="display:block;padding:12px 16px;text-align:center;line-height:24px;border-radius:28px;color:#FFFFFF;font-size:16px;font-weight:700;text-decoration:none">${escapeHtml(mail.button)}</a></td></tr></table>
<p style="margin:0 0 4px;font-size:14px;line-height:20px;color:#58645C">${escapeHtml(LINK_INTRO)}</p>
<p style="margin:0 0 24px;font-size:14px;line-height:20px;word-break:break-all">${link(href, href)}</p>
${mail.notes.map(text => `<p style="${small}">${escapeHtml(text)}</p>`).join("\n")}
<p style="${small}">${escapeHtml(SUPPORT_LINE).replace(SUPPORT, link(`mailto:${SUPPORT}`, SUPPORT))}</p>
<p style="margin:24px 0 0">Viele Grüße<br>Loynara</p>
${operatorLines().map(line => `<p style="margin:24px 0 0;font-size:14px;line-height:20px;color:#58645C">${escapeHtml(line).replace(/(\d{5}) /g, "$1&nbsp;")}</p>`).join("\n")}
</td></tr></table></td></tr></table></body></html>`;
}

/** Text and HTML parts from the same words: the text part keeps the link on a line of its own. */
const parts = (mail: AccountMail) => ({
  body: ["Hallo,", mail.lead, mail.href, ...mail.notes, SUPPORT_LINE, "Viele Grüße\nLoynara", ...operatorLines()].join("\n\n"),
  html: accountMailHtml(mail),
});

export function sendAccountVerification(email: string, token: string) {
  const { body, html } = parts({
    lead: "bitte bestätige, dass diese E-Mail-Adresse zu deinem Loynara-Konto gehört.",
    button: "E-Mail-Adresse bestätigen",
    href: appLink("/api/auth/verify-email", { token, callbackURL: "/login?verified=1" }),
    notes: ["Der Link gilt eine Stunde. Erst nach der Bestätigung schicken wir dir E-Mails zu deinem Geschäft, zum Beispiel den Wochenbericht.",
      "Hast du kein Konto bei Loynara angelegt? Dann ignoriere diese E-Mail einfach. Ohne Klick passiert nichts."],
  });
  return sendAccountMail("auth_verify_email", email, "Bestätige deine E-Mail-Adresse für Loynara", body, html);
}

export function sendPasswordReset(email: string, token: string) {
  const { body, html } = parts({
    lead: "für dein Loynara-Konto wurde ein neues Passwort angefordert.",
    button: "Neues Passwort festlegen",
    href: appLink("/reset-password", {}, { token }),
    notes: ["Der Link gilt eine Stunde und funktioniert nur einmal. Sobald du das neue Passwort festgelegt hast, bist du auf allen Geräten abgemeldet und meldest dich damit neu an.",
      "Hast du das nicht angefordert? Dann ignoriere diese E-Mail einfach. Dein Passwort bleibt, wie es ist."],
  });
  return sendAccountMail("auth_reset_email", email, "Neues Passwort für Loynara", body, html);
}
