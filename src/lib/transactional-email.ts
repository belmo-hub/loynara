import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { emailDeliveries, emailProviderEvents, emailSuppressions, emailUnsubscribes, outboxJobs } from "@/db/schema";
import { withdrawEmailMarketingConsent } from "./unsubscribe";
import { localMailAllowed, sendLocalMailpit, syntheticAddress, type LocalMessage } from "./email";
import { mailgunConfig } from "./email-configuration";

export type EmailMode = "disabled" | "mailpit" | "mailgun_eu";
export type DeliveryState = "accepted" | "delivered" | "temporary_failure" | "permanent_failure" | "ambiguous";
export type TransactionalMessage = LocalMessage;
export interface TransactionalEmailProvider {
  readonly name: "mailpit" | "mailgun_eu";
  send(message: TransactionalMessage): Promise<{ state: DeliveryState; messageId?: string } | { state: "rate_limited"; retryAt: Date; messageId?: never }>;
}

type ManagedResult = { status: "complete" } | { status: "blocked" | "suppressed"; reason: string };
type PromotionalResult = ManagedResult | { status: "retry"; reason: string; retryAt: Date };

/** Mailgun's reset header is UTC milliseconds. Reject unusable or excessive deadlines. */
function rateLimitRetryAt(value: string | null, now = Date.now()) {
  const reset = value !== null && /^\d+$/.test(value) ? Number(value) : NaN;
  return new Date(Number.isSafeInteger(reset) && reset > now && reset <= now + 3_600_000 ? reset : now + 60_000);
}

export function emailTransportMode(env = process.env): EmailMode {
  if (mailgunConfig(env)) return "mailgun_eu";
  if (env === process.env && localMailAllowed()) return "mailpit";
  return "disabled";
}

export function promotionalEmailMode(env = process.env): EmailMode {
  if (mailgunConfig(env, "promotional")) return "mailgun_eu";
  if (env.PROMOTIONAL_EXTERNAL_EMAIL_ENABLED === "true") return "disabled";
  if (env === process.env && localMailAllowed()) return "mailpit";
  return "disabled";
}

const hashWith = (secret: string | undefined, email: string) => {
  if (!secret || secret.length < 32) throw new Error("Recipient hash secret unavailable");
  return createHmac("sha256", secret).update("email-recipient-v1:\0").update(email.trim().toLowerCase()).digest("hex");
};

/** The address's hash for every new delivery, suppression and unsubscribe: its own key (ENG-170), so rotating the login secret changes nothing. */
export function recipientHash(email: string) {
  return hashWith(process.env.SUPPRESSION_HASH_SECRET || process.env.BETTER_AUTH_SECRET, email);
}

/**
 * Every hash a stored row for this address may carry: the current key, and rows written before ENG-170 under the login
 * secret of that time. A hash cannot be re-keyed, so lookups match both (§ 7 UWG: an opt-out must hold through a rotation).
 * That old key is SUPPRESSION_LEGACY_HASH_SECRET: before BETTER_AUTH_SECRET is rotated, copy its current value there, or every
 * pre-ENG-170 row stops matching. Unset, it is BETTER_AUTH_SECRET itself.
 * TODO(ENG-170): drop the old-key hash once every row written under it is older than 24 months (or now, if only demo rows
 * exist): count `email_suppressions` and `email_unsubscribes` rows created before the deploy that set SUPPRESSION_HASH_SECRET.
 */
export function recipientHashes(email: string) {
  return [...new Set([recipientHash(email), hashWith(process.env.SUPPRESSION_LEGACY_HASH_SECRET || process.env.BETTER_AUTH_SECRET, email)])];
}

export function mailgunEuProvider(env = process.env, http: typeof fetch = fetch, purpose: "transactional" | "promotional" = "transactional"): TransactionalEmailProvider | null {
  const config = mailgunConfig(env, purpose);
  if (!config) return null;
  return { name: "mailgun_eu", async send(message) {
    const body = new FormData();
    // RFC 5322 quoted display name: control characters (header breaks) become spaces, quotes and backslashes are escaped.
    const name = message.fromName?.replace(/\p{Cc}/gu, " ").replace(/["\\]/g, "\\$&");
    body.set("from", name ? `"${name}" <${config.from}>` : config.from);
    body.set("to", message.to);
    body.set("subject", message.subject);
    body.set("text", message.body);
    if (message.html) body.set("html", message.html);
    body.set("v:job_id", message.jobId);
    body.set("o:tracking", "no");
    if (purpose === "promotional") {
      if (!message.unsubscribeUrl) return { state: "permanent_failure" };
      body.set("h:List-Unsubscribe", `<${message.unsubscribeUrl}>`);
    }
    let response: Response;
    try {
      response = await http(`https://api.eu.mailgun.net/v3/${config.domain}/messages`, {
        method: "POST", headers: { Authorization: `Basic ${Buffer.from(`api:${config.apiKey}`).toString("base64")}` },
        body, signal: AbortSignal.timeout(10_000),
      });
    } catch { return { state: "ambiguous" }; }
    if (response.status === 429) return { state: "rate_limited", retryAt: rateLimitRetryAt(response.headers.get("X-RateLimit-Reset")) };
    if (response.status >= 500) return { state: "ambiguous" };
    if (!response.ok) return { state: "permanent_failure" };
    try {
      const parsed = z.object({ id: z.string().min(1).max(255) }).parse(await response.json());
      return { state: "accepted", messageId: parsed.id };
    } catch { return { state: "ambiguous" }; }
  } };
}

export function transactionalProvider(): TransactionalEmailProvider | null {
  if (emailTransportMode() === "mailpit") return { name: "mailpit", async send(message) {
    if (!syntheticAddress(message.to)) return { state: "permanent_failure" };
    await sendLocalMailpit(message);
    return { state: "accepted", messageId: `local:${message.jobId}` };
  } };
  return mailgunEuProvider();
}

export function promotionalProvider(env = process.env, http: typeof fetch = fetch): TransactionalEmailProvider | null {
  if (env === process.env && promotionalEmailMode() === "mailpit") return { name: "mailpit", async send(message) {
    if (!syntheticAddress(message.to)) return { state: "permanent_failure" };
    await sendLocalMailpit(message);
    return { state: "accepted", messageId: `local:${message.jobId}` };
  } };
  return mailgunEuProvider(env, http, "promotional");
}

/** Reserve before network I/O. A lost response remains ambiguous and never auto-retries. */
function sendManaged(message: TransactionalMessage, provider: TransactionalEmailProvider | null, purpose: "transactional"): Promise<ManagedResult>;
function sendManaged(message: TransactionalMessage, provider: TransactionalEmailProvider | null, purpose: "promotional"): Promise<PromotionalResult>;
async function sendManaged(message: TransactionalMessage, provider: TransactionalEmailProvider | null, purpose: "transactional" | "promotional"): Promise<PromotionalResult> {
  if (!provider) return { status: "blocked" as const, reason: "Email provider unavailable" };
  const hash = recipientHash(message.to);
  // Global rows: permanent failures and complaints, plus pre-ENG-170 unsubscribes no shop could be found for (marketing only).
  // A shop's own unsubscribe is checked by its campaigns and automations. An unsubscribe never withdraws requested recovery mail.
  const [suppression] = await db.select().from(emailSuppressions).where(inArray(emailSuppressions.recipientHash, recipientHashes(message.to)));
  if (suppression && (purpose === "promotional" || suppression.reason !== "unsubscribed")) return { status: "suppressed" as const, reason: "Recipient suppressed" };
  const reservation = db.insert(emailDeliveries).values({ jobId: message.jobId, provider: provider.name, recipientHash: hash, status: "sending" });
  const sameRejectedDelivery = and(eq(emailDeliveries.jobId, message.jobId), eq(emailDeliveries.provider, provider.name),
    eq(emailDeliveries.recipientHash, hash), eq(emailDeliveries.status, "rate_limited"), isNull(emailDeliveries.providerMessageId));
  // PostgreSQL locks the conflicting row and rechecks the predicate: only one due retry wins.
  const reserved = await (purpose === "promotional" ? reservation.onConflictDoUpdate({
    target: emailDeliveries.jobId, set: { status: "sending", retryAt: null, updatedAt: sql`clock_timestamp()` },
    setWhere: and(sameRejectedDelivery, lte(emailDeliveries.retryAt, sql`clock_timestamp()`)),
  }) : reservation.onConflictDoNothing()).returning({ jobId: emailDeliveries.jobId });
  if (!reserved.length) {
    if (purpose === "promotional") {
      const [waiting] = await db.select({ retryAt: emailDeliveries.retryAt }).from(emailDeliveries).where(sameRejectedDelivery);
      if (waiting?.retryAt) return { status: "retry", reason: "Provider rate limit", retryAt: waiting.retryAt };
    }
    return { status: "blocked", reason: "Previous delivery attempt requires review" };
  }
  const result = await provider.send(message);
  const rateLimited = purpose === "promotional" && result.state === "rate_limited";
  const retryAt = rateLimited ? rateLimitRetryAt(String(result.retryAt.getTime())) : null;
  // Recovery/verification retains its non-retriable result and return type even on explicit 429.
  const status = result.state === "rate_limited" && !rateLimited ? "ambiguous" : result.state;
  await db.update(emailDeliveries).set({ status, retryAt, providerMessageId: result.messageId, updatedAt: new Date() })
    .where(and(eq(emailDeliveries.jobId, message.jobId), eq(emailDeliveries.status, "sending")));
  if (result.messageId) await db.update(emailDeliveries).set({ providerMessageId: result.messageId })
    .where(eq(emailDeliveries.jobId, message.jobId));
  const [recorded] = await db.select({ status: emailDeliveries.status, retryAt: emailDeliveries.retryAt }).from(emailDeliveries).where(eq(emailDeliveries.jobId, message.jobId));
  if (rateLimited && recorded?.status === "rate_limited" && recorded.retryAt) return { status: "retry", reason: "Provider rate limit", retryAt: recorded.retryAt };
  if (result.state === "ambiguous" && ["accepted", "delivered"].includes(recorded?.status ?? "")) return { status: "complete" as const };
  return result.state === "accepted" || result.state === "delivered"
    ? { status: "complete" as const }
    : { status: "blocked" as const, reason: result.state === "ambiguous" ? "Provider outcome uncertain; reconcile before replay" : "Provider rejected delivery" };
}

export async function sendTransactional(message: TransactionalMessage, provider = transactionalProvider()) {
  return sendManaged(message, provider, "transactional");
}

export async function sendPromotional(message: TransactionalMessage, provider = promotionalProvider()) {
  return sendManaged(message, provider, "promotional");
}

const webhookEventFields = {
  id: z.string().min(1).max(128),
  recipient: z.email().max(320).optional(),
  // Mailgun represents absent custom variables as an empty array. Never infer a job ID.
  "user-variables": z.union([z.record(z.string(), z.unknown()), z.tuple([]).transform((): Record<string, unknown> => ({}))]).optional(),
  message: z.object({ headers: z.record(z.string(), z.unknown()).optional() }).optional(),
};
const webhookSchema = z.object({
  signature: z.object({ timestamp: z.string().regex(/^\d{10,11}$/), token: z.string().min(20).max(128), signature: z.string().regex(/^[a-f0-9]{64}$/i) }),
  "event-data": z.discriminatedUnion("event", [
    z.object({ ...webhookEventFields, event: z.enum(["accepted", "delivered", "temporary_fail", "permanent_fail", "unsubscribed", "complained"]) }).passthrough(),
    z.object({ ...webhookEventFields, event: z.literal("failed"), severity: z.enum(["temporary", "permanent"]), recipient: z.email().max(320) }).passthrough(),
  ]),
});

export function verifyMailgunWebhook(input: unknown, env = process.env, now = Date.now()) {
  // Delivery reports must remain verifiable when outbound sending is paused.
  const signingKey = env.MAILGUN_EU_WEBHOOK_SIGNING_KEY;
  if (!signingKey || signingKey.length < 32) return null;
  const parsed = webhookSchema.safeParse(input);
  if (!parsed.success) return null;
  const { timestamp, token, signature } = parsed.data.signature;
  if (Math.abs(now - Number(timestamp) * 1000) > 15 * 60_000) return null;
  const expected = createHmac("sha256", signingKey).update(timestamp + token).digest();
  const actual = Buffer.from(signature, "hex");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  const event = parsed.data["event-data"];
  // Normalize only after signature verification; retain canonical event/state semantics.
  return { ...parsed.data, "event-data": event.event === "failed"
    ? { ...event, event: event.severity === "temporary" ? "temporary_fail" as const : "permanent_fail" as const }
    : event };
}

export async function recordMailgunWebhook(input: unknown) {
  const payload = verifyMailgunWebhook(input);
  if (!payload) return { accepted: false as const };
  const event = payload["event-data"];
  const jobId = event["user-variables"]?.job_id;
  const messageId = event.message?.headers?.["message-id"];
  // Provider API IDs can include RFC Message-ID brackets; webhook headers omit them.
  const unwrapped = typeof messageId === "string" && messageId.length > 0 && messageId.length <= 255
    ? messageId.replace(/^<([^<>]+)>$/, "$1") : null;
  const messageIds = unwrapped ? [...new Set([messageId as string, unwrapped, `<${unwrapped}>`])] : [];
  const mapped = event.event === "temporary_fail" ? "temporary_failure" : event.event === "permanent_fail" ? "permanent_failure" : event.event;
  const id = createHash("sha256").update(event.id).digest("hex");
  const signatureTokenHash = createHash("sha256").update(payload.signature.token).digest("hex");
  await db.transaction(async tx => {
    const jobMatch = typeof jobId === "string" && z.uuid().safeParse(jobId).success ? eq(emailDeliveries.jobId, jobId) : null;
    const messageMatch = messageIds.length ? inArray(emailDeliveries.providerMessageId, messageIds) : null;
    const where = jobMatch && messageMatch ? or(jobMatch, messageMatch) : jobMatch ?? messageMatch;
    const matches = where ? await tx.select().from(emailDeliveries).where(and(where, eq(emailDeliveries.provider, "mailgun_eu"))).orderBy(asc(emailDeliveries.jobId)).limit(2).for("update") : [];
    // An ambiguous message ID or contradictory correlation must never select a tenant.
    if (matches.length > 1) return;
    const delivery = matches[0];
    if (delivery && jobMatch && delivery.jobId !== jobId) return;
    if (delivery?.providerMessageId && messageIds.length && !messageIds.includes(delivery.providerMessageId)) return;
    // A delivery reserved before ENG-170 carries the old-key hash.
    const sameRecipient = (recipient: string | undefined) => !!recipient && !!delivery && recipientHashes(recipient).includes(delivery.recipientHash);
    if (delivery && event.recipient && !sameRecipient(event.recipient)) return;
    const inserted = await tx.insert(emailProviderEvents).values({ id, signatureTokenHash, jobId: delivery?.jobId ?? null, event: event.event }).onConflictDoNothing().returning({ id: emailProviderEvents.id });
    if (!inserted.length) return;
    if (!delivery) return;
    const current = delivery.status;
    const shouldAdvance = ["permanent_fail", "complained"].includes(event.event)
      || (event.event === "unsubscribed" && !["permanent_failure", "complained"].includes(current))
      || (event.event === "delivered" && !["permanent_failure", "complained", "unsubscribed"].includes(current))
      || (event.event === "temporary_fail" && ["sending", "ambiguous", "accepted", "temporary_failure", "rate_limited"].includes(current))
      || (event.event === "accepted" && ["sending", "ambiguous", "accepted", "rate_limited"].includes(current));
    if (shouldAdvance) {
      await tx.update(emailDeliveries).set({ status: mapped, retryAt: null, updatedAt: new Date() }).where(eq(emailDeliveries.jobId, delivery.jobId));
    }
    if (event.recipient && sameRecipient(event.recipient)) {
      // New rows always carry the current key's hash, whichever key the delivery was reserved under.
      const hash = recipientHash(event.recipient);
      if (event.event === "unsubscribed") {
        // The shop is the one whose job sent this mail, from our own record, never from the provider's payload.
        const [job] = await tx.select({ tenantId: outboxJobs.tenantId, kind: outboxJobs.kind, payload: outboxJobs.payload }).from(outboxJobs).where(eq(outboxJobs.id, delivery.jobId));
        if (job) {
          await tx.insert(emailUnsubscribes).values({ tenantId: job.tenantId, recipientHash: hash }).onConflictDoNothing();
          // Like the shop's own unsubscribe link: the withdrawal holds even if every hash were lost (§ 7 UWG).
          if (["email.campaign", "email.automation"].includes(job.kind) && typeof job.payload.membershipId === "string") await withdrawEmailMarketingConsent(tx, job.tenantId, job.payload.membershipId);
        }
      } else if (["permanent_fail", "complained"].includes(event.event)) {
        await tx.insert(emailSuppressions).values({ recipientHash: hash, reason: event.event }).onConflictDoUpdate({
          target: emailSuppressions.recipientHash, set: { reason: event.event, lastEventAt: sql`now()` },
        });
      }
    }
  });
  return { accepted: true as const };
}

/** Daily: a permanent failure or complaint is forgotten 24 months after its last event (Legal, ENG-170). */
export async function pruneEmailSuppressions(now = new Date()) {
  const removed = await db.delete(emailSuppressions).where(lt(emailSuppressions.lastEventAt, sql`${now}::timestamptz - interval '24 months'`)).returning({ hash: emailSuppressions.recipientHash });
  return removed.length;
}
