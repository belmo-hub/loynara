import "dotenv/config";
import { Pool } from "pg";
import { pool } from "../src/db";
import { guardPoolErrors } from "../src/db/pool-errors";
import { claimOutboxJob, completeWalletOutboxJob, deferOutboxJob, markOutboxJob, renewOutboxJob, type OutboxJob, type OutboxStatus } from "../src/lib/outbox";
import { replayOutboxJob } from "../src/lib/outbox-replay";
import { productionConfigIssues } from "./config-check";
import { demoEnvironment } from "../src/lib/demo-environment";
import { appleCredentialStartupIssues } from "./apple-wallet-credential";
import { googleServiceAccountStartupIssues } from "./google-wallet-credential";
import { productionWalletRuntimeIssues } from "./wallet-runtime-config";
import { sendWorkerHeartbeat, validHeartbeatUrl } from "./ops-heartbeat";
import { boundedWorkerDatabase } from "./worker-database";
import { startWorkerMonitor } from "./worker-monitor";
import { superviseWalletJob, walletJobLifetimeMs, walletTimingLine } from "./worker-supervisor";
import { BOOKING_CONTACT_PRUNE_INTERVAL_MS } from "../src/lib/booking/retention";
import { RATE_LIMIT_PRUNE_INTERVAL_MS } from "../src/lib/rate-limit";

type Job = OutboxJob;

const leaseMinutes = 5;
const maxAttempts = 5;
const pollMilliseconds = 1000; // idle cost: two indexed UPDATEs per second on outbox_jobs (outbox_due_idx)
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let stopping = false;
let recoveryPrunedAt = 0;
let weeklyReportsCheckedAt = 0;
let programmesEndedAt = 0;
let winbackCheckedAt = 0;
let rebookCheckedAt = 0;
let pointsExpiredAt = 0;
let billingCheckedAt = 0;
let suppressionsPrunedAt = 0;
let rateLimitsPrunedAt = 0;
let bookingContactsClearedAt = 0;
let googleClassesSyncedAt = 0;
let erasureCheckedAt = 0;
let demosEndedAt = 0;
let prospectsPrunedAt = 0;
let prospectImportCheckedAt = 0;
let prospectImport: Promise<void> | null = null;
let logoFetchedAt = 0;
let logoFetch: Promise<void> | null = null;
let placesRefreshedAt = 0;
let staffPushPrunedAt = 0;
const shutdown = new AbortController();
const stop = () => { stopping = true; shutdown.abort(); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
const workerDatabase = boundedWorkerDatabase(pool);
// Housekeeping can roll back on shutdown without aborting an active job outcome.
const housekeepingDatabase = boundedWorkerDatabase(pool, { signal: shutdown.signal });
// Monitoring never occupies the parent pool needed to renew an active job. Guarded like every pool: a dropped idle
// connection here must not end the worker.
const monitorPool = guardPoolErrors(new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 }));

const claimJob = () => claimOutboxJob(workerDatabase, { maxAttempts, leaseMinutes });
const mark = async (job: Job, status: OutboxStatus, reason?: string, delaySeconds = 0) => {
  const owned = await markOutboxJob(workerDatabase, job, status, reason, delaySeconds);
  if (!owned) stop();
  return owned ? status : "lease_lost";
};
const defer = async (job: Job, reason: string, until: Date) => {
  const owned = await deferOutboxJob(workerDatabase, job, reason, until);
  if (!owned) stop();
  return owned ? "retry" : "lease_lost";
};

async function processJob(job: Job, claimedAt: number) {
  if (job.kind === "email.verify") {
    try {
      const { deliverVerificationEmail } = await import("../src/lib/contact-verification-delivery");
      const result = await deliverVerificationEmail(job);
      return await mark(job, result.status, "reason" in result ? result.reason : undefined);
    } catch (error) {
      const marked = await mark(job, "blocked", "Verification outcome uncertain; operator review required");
      console.error(`Verification job ${job.id} blocked (${error instanceof Error ? error.name : "error"})`);
      return marked;
    }
  }
  if (job.kind === "email.recover") {
    try {
      const { deliverRecoveryEmail } = await import("../src/lib/card-recovery-delivery");
      const result = await deliverRecoveryEmail(job);
      return await mark(job, result.status, "reason" in result ? result.reason : undefined);
    } catch (error) {
      const marked = await mark(job, "blocked", "Recovery delivery outcome uncertain; operator review required");
      console.error(`Recovery job ${job.id} blocked (${error instanceof Error ? error.name : "error"})`);
      return marked;
    }
  }
  if (job.kind === "email.recovery_notice") {
    try {
      const { deliverRecoveryNotice } = await import("../src/lib/card-recovery-delivery");
      const result = await deliverRecoveryNotice(job);
      return await mark(job, result.status, "reason" in result ? result.reason : undefined);
    } catch (error) {
      const marked = await mark(job, "blocked", "Security notice outcome uncertain; operator review required");
      console.error(`Security notice job ${job.id} blocked (${error instanceof Error ? error.name : "error"})`);
      return marked;
    }
  }
  if (job.kind === "email.signin_lock") {
    try {
      const { deliverSignInLockNotice } = await import("../src/lib/sign-in-lock-notice");
      const result = await deliverSignInLockNotice(job);
      return await mark(job, result.status, "reason" in result ? result.reason : undefined);
    } catch (error) {
      const marked = await mark(job, "blocked", "Sign-in lock notice outcome uncertain; operator review required");
      console.error(`Sign-in lock notice job ${job.id} blocked (${error instanceof Error ? error.name : "error"})`);
      return marked;
    }
  }
  if (job.kind === "email.weekly_report") {
    try {
      const { deliverWeeklyOwnerReport } = await import("../src/lib/weekly-owner-report");
      const result = await deliverWeeklyOwnerReport(job);
      return await mark(job, result.status, "reason" in result ? result.reason : undefined);
    } catch (error) {
      // Safe to retry: the send is reserved by job id, so a retry after an uncertain send ends blocked, never sends twice.
      const permanent = job.attempts >= maxAttempts;
      const delay = Math.min(3600, 60 * 2 ** (job.attempts - 1));
      const marked = await mark(job, permanent ? "failed" : "retry", "Weekly report failed", permanent ? 0 : delay);
      console.error(`Weekly report job ${job.id} ${permanent ? "failed" : "scheduled for retry"} (${error instanceof Error ? error.name : "error"})`);
      return marked;
    }
  }
  if (job.kind === "email.contract_end") {
    try {
      const { deliverContractEndEmail } = await import("../src/lib/contract-end-email");
      const result = await deliverContractEndEmail(job);
      if (result.status === "deferred") return await defer(job, result.reason, result.until);
      return await mark(job, result.status, "reason" in result ? result.reason : undefined);
    } catch (error) {
      // Safe to retry: the send is reserved by job id, so a retry after an uncertain send ends blocked, never sends twice.
      const permanent = job.attempts >= maxAttempts;
      const delay = Math.min(3600, 60 * 2 ** (job.attempts - 1));
      const marked = await mark(job, permanent ? "failed" : "retry", "Contract-end email failed", permanent ? 0 : delay);
      console.error(`Contract-end email job ${job.id} ${permanent ? "failed" : "scheduled for retry"} (${error instanceof Error ? error.name : "error"})`);
      return marked;
    }
  }
  if (job.kind === "email.free_month") {
    try {
      const { deliverFreeMonthReminder } = await import("../src/lib/free-month-reminder");
      const result = await deliverFreeMonthReminder(job);
      return await mark(job, result.status, "reason" in result ? result.reason : undefined);
    } catch (error) {
      // Safe to retry: the send is reserved by job id, so a retry after an uncertain send ends blocked, never sends twice.
      const permanent = job.attempts >= maxAttempts;
      const delay = Math.min(3600, 60 * 2 ** (job.attempts - 1));
      const marked = await mark(job, permanent ? "failed" : "retry", "Free-month reminder failed", permanent ? 0 : delay);
      console.error(`Free-month reminder job ${job.id} ${permanent ? "failed" : "scheduled for retry"} (${error instanceof Error ? error.name : "error"})`);
      return marked;
    }
  }
  if (job.kind === "wallet.message") {
    try {
      const { deliverWalletMessage } = await import("../src/lib/wallet-messages");
      const result = await deliverWalletMessage(job);
      if (result.status === "deferred") return await defer(job, result.reason, result.until);
      return await mark(job, result.status, result.reason);
    } catch (error) {
      // Recipients are claimed before the provider is called, so a retry of the job can never send a second time.
      const permanent = job.attempts >= maxAttempts;
      const marked = await mark(job, permanent ? "failed" : "retry", "Wallet message failed", permanent ? 0 : Math.min(3600, 30 * 2 ** (job.attempts - 1)));
      console.error(`Wallet message job ${job.id} ${permanent ? "failed" : "scheduled for retry"} (${error instanceof Error ? error.name : "error"})`);
      return marked;
    }
  }
  if (job.kind === "campaign.dispatch") {
    try {
      const { dispatchCampaign } = await import("../src/lib/campaigns");
      const result = await dispatchCampaign(job);
      return await mark(job, result.status, result.reason);
    } catch (error) {
      const permanent = job.attempts >= maxAttempts;
      const delay = Math.min(3600, 10 * 2 ** (job.attempts - 1));
      const marked = await mark(job, permanent ? "failed" : "retry", "Campaign dispatch failed", permanent ? 0 : delay);
      console.error(`Campaign dispatch job ${job.id} ${permanent ? "failed" : "scheduled for retry"} (${error instanceof Error ? error.name : "error"})`);
      return marked;
    }
  }
  if (job.kind === "email.campaign") {
    try {
      const { deliverCampaignRecipient } = await import("../src/lib/campaigns");
      const result = await deliverCampaignRecipient(job);
      if (result.status === "deferred") return await defer(job, result.reason, result.until);
      const status = result.status === "retry" && job.attempts >= maxAttempts ? "failed" : result.status;
      const delay = status === "retry" ? Math.max(Math.min(3600, 10 * 2 ** (job.attempts - 1)),
        result.retryAt ? Math.ceil((result.retryAt.getTime() - Date.now()) / 1000) : 0) : 0;
      return await mark(job, status, result.reason, delay);
    } catch (error) {
      const permanent = job.attempts >= maxAttempts;
      const delay = Math.min(3600, 10 * 2 ** (job.attempts - 1));
      const marked = await mark(job, permanent ? "failed" : "retry", "Campaign delivery failed or is uncertain", permanent ? 0 : delay);
      console.error(`Campaign job ${job.id} ${permanent ? "failed" : "scheduled for retry"} (${error instanceof Error ? error.name : "error"})`);
      return marked;
    }
  }
  if (job.kind === "automation.event" || job.kind === "automation.scan" || job.kind === "email.automation") {
    try {
      const { processAutomationEvent, processAutomationScan, deliverAutomationRun } = await import("../src/lib/automations");
      const result = job.kind === "automation.event" ? await processAutomationEvent(job)
        : job.kind === "automation.scan" ? await processAutomationScan(job)
          : await deliverAutomationRun(job);
      if (result.status === "deferred") return await defer(job, result.reason, result.until);
      const status = result.status === "retry" && job.attempts >= maxAttempts ? "failed" : result.status;
      const delay = status === "retry" ? Math.max(Math.min(3600, 10 * 2 ** (job.attempts - 1)),
        result.retryAt ? Math.ceil((result.retryAt.getTime() - Date.now()) / 1000) : 0) : 0;
      return await mark(job, status, result.reason, delay);
    } catch (error) {
      const permanent = job.attempts >= maxAttempts;
      const delay = Math.min(3600, 10 * 2 ** (job.attempts - 1));
      const marked = await mark(job, permanent ? "failed" : "retry", "Automation processing failed", permanent ? 0 : delay);
      console.error(`Automation job ${job.id} ${permanent ? "failed" : "scheduled for retry"} (${error instanceof Error ? error.name : "error"})`);
      return marked;
    }
  }
  if (job.kind === "email.marketing") {
    try {
      const { deliverMarketingEmail } = await import("../src/lib/email");
      const result = await deliverMarketingEmail({ id: job.id, tenantId: job.tenantId, payload: job.payload });
      return await mark(job, result.status, result.reason);
    } catch (error) {
      const permanent = job.attempts >= maxAttempts;
      const delay = Math.min(3600, 10 * 2 ** (job.attempts - 1));
      const marked = await mark(job, permanent ? "failed" : "retry", "Local Mailpit delivery failed", permanent ? 0 : delay);
      console.error(`Local email job ${job.id} ${permanent ? "failed" : "scheduled for retry"} (${error instanceof Error ? error.name : "error"})`);
      return marked;
    }
  }
  if (job.kind === "push.tap_pending") {
    // NFC wake-up for cashier phones. Usually already sent by the web process right after the tap; this is the retry path.
    try {
      const { deliverTapPush } = await import("../src/lib/staff-push");
      const outcome = await deliverTapPush(job, { renew: () => renewOutboxJob(workerDatabase, job, 0.5) });
      const status = outcome.status === "retry" && job.attempts >= maxAttempts ? "failed" : outcome.status;
      return await mark(job, status, outcome.reason, status === "retry" ? outcome.delaySeconds ?? 15 : 0);
    } catch (error) {
      const permanent = job.attempts >= maxAttempts;
      const marked = await mark(job, permanent ? "failed" : "retry", "NFC push delivery failed", permanent ? 0 : 15);
      console.error(`NFC push job ${job.id} ${permanent ? "failed" : "scheduled for retry"} (${error instanceof Error ? error.name : "error"})`);
      return marked;
    }
  }
  if (job.kind === "booking.reminder" || job.kind === "booking.change" || job.kind === "booking.request" || job.kind === "booking.rebook") {
    // Customer Web Push for bookings (and the staff warning for an unconfirmed request); the push log makes a retry after a send a no-op.
    try {
      const { deliverBookingJob } = await import("../src/lib/booking/notify");
      const outcome = await deliverBookingJob(job);
      // Quiet hours are a wait, not a failed attempt.
      if (outcome.status === "deferred") return await defer(job, outcome.reason, outcome.until);
      const status = outcome.status === "retry" && job.attempts >= maxAttempts ? "failed" : outcome.status;
      return await mark(job, status, outcome.reason, status === "retry" ? outcome.delaySeconds ?? 60 : 0);
    } catch (error) {
      const permanent = job.attempts >= maxAttempts;
      const marked = await mark(job, permanent ? "failed" : "retry", "Booking push delivery failed", permanent ? 0 : 60);
      console.error(`Booking push job ${job.id} ${permanent ? "failed" : "scheduled for retry"} (${error instanceof Error ? error.name : "error"})`);
      return marked;
    }
  }
  if (job.kind === "wallet.program_refresh") {
    try {
      const { db } = await import("../src/db");
      const { runWalletProgramRefresh } = await import("../src/lib/wallet/enqueue");
      const result = await runWalletProgramRefresh(db, job);
      return await mark(job, result.status, "reason" in result ? result.reason : undefined);
    } catch (error) {
      // Safe to retry: it only queues coalesced card refreshes.
      const permanent = job.attempts >= maxAttempts;
      const marked = await mark(job, permanent ? "failed" : "retry", "Scheduled Wallet refresh failed", permanent ? 0 : Math.min(3600, 30 * 2 ** (job.attempts - 1)));
      console.error(`Scheduled Wallet refresh job ${job.id} ${permanent ? "failed" : "scheduled for retry"} (${error instanceof Error ? error.name : "error"})`);
      return marked;
    }
  }
  if (job.kind !== "wallet.refresh") {
    return await mark(job, "failed", "Unknown job kind");
  }
  const membershipId = job.payload?.membershipId;
  if (typeof membershipId !== "string" || !uuidPattern.test(membershipId)) {
    return await mark(job, "failed", "Invalid wallet job payload");
  }

  const deadline = claimedAt + walletJobLifetimeMs;
  const walletDatabase = boundedWorkerDatabase(pool, { deadline });
  const outcome = await superviseWalletJob({ job, deadline, signal: shutdown.signal,
    renew: () => renewOutboxJob(walletDatabase, job, leaseMinutes),
  });
  console.log(walletTimingLine({ queueWaitMs: job.queueWaitMs, totalMs: Date.now() - claimedAt, outcome: outcome.status, timing: outcome.timing }));
  if (outcome.status === "lease_lost") {
    // An unknown renewal result also loses local ownership. Reconciliation belongs to a later durable claim.
    stop();
    return "lease_lost";
  }
  if (outcome.status === "complete") {
    const owned = await completeWalletOutboxJob(walletDatabase, job);
    if (!owned) stop();
    return owned ? "complete" : "lease_lost";
  }
  const permanent = job.attempts >= maxAttempts;
  const status = outcome.status === "blocked" ? "blocked" : permanent ? "failed" : "retry";
  const delay = status === "retry" ? Math.min(3600, 60 * 4 ** (job.attempts - 1)) : 0;
  const owned = await markOutboxJob(walletDatabase, job, status,
    status === "blocked" ? "Wallet provider unavailable" : "Wallet provider update failed or is uncertain", delay);
  if (!owned) stop();
  return owned ? status : "lease_lost";
}

async function replay(jobId: string) {
  const status = await replayOutboxJob(pool, jobId);
  console.log(status === "suppressed" ? `Job ${jobId} is covered by an existing Wallet refresh` : `Requeued job ${jobId}`);
}

async function main() {
  const configurationIssues = productionConfigIssues(process.env);
  // Same order as the web guard: Wallet keys delivered as values are written only after the configuration passed.
  if (!configurationIssues.length) configurationIssues.push(...googleServiceAccountStartupIssues(process.env), ...appleCredentialStartupIssues(process.env));
  configurationIssues.push(...productionWalletRuntimeIssues(process.env));
  if (process.env.NODE_ENV === "production" && !validHeartbeatUrl(process.env.WORKER_HEARTBEAT_URL)) {
    configurationIssues.push("Production worker requires a reviewed HTTPS heartbeat monitor URL");
  }
  if (configurationIssues.length) throw new Error(`Worker configuration rejected: ${configurationIssues.join("; ")}`);
  const args = process.argv.slice(2);
  if (args[0] === "--replay") {
    if (args.length !== 2) throw new Error("Usage: npm run worker -- --replay <job-uuid>");
    await replay(args[1]);
    return;
  }
  if (args.length > 1 || (args.length === 1 && args[0] !== "--once")) throw new Error("Usage: npm run worker -- [--once | --replay <job-uuid>]");
  const once = args[0] === "--once";
  const stopMonitor = !once && process.env.NODE_ENV === "production" ? startWorkerMonitor({
    heartbeat: async signal => {
      await boundedWorkerDatabase(monitorPool, { signal }).query("select 1");
      if (!signal.aborted) await sendWorkerHeartbeat(process.env.WORKER_HEARTBEAT_URL, fetch, signal);
    },
    onFailure: () => { console.error("Worker monitoring deadline exceeded"); stop(); },
  }) : async () => {};
  try {
    do {
      if (Date.now() - recoveryPrunedAt >= 60 * 60_000) {
        try {
          await housekeepingDatabase.query("DELETE FROM card_recovery_challenges WHERE expires_at <= now() OR consumed_at IS NOT NULL");
          await housekeepingDatabase.query("DELETE FROM contact_verification_challenges WHERE expires_at <= now() OR consumed_at IS NOT NULL");
          const { pruneRevokedAppleRegistrations } = await import("../src/lib/wallet/refresh");
          await pruneRevokedAppleRegistrations(housekeepingDatabase);
          recoveryPrunedAt = Date.now();
        } catch (error) {
          if (shutdown.signal.aborted) return;
          throw error;
        }
      }
      if (Date.now() - weeklyReportsCheckedAt >= 5 * 60_000) {
        try {
          const { queueWeeklyOwnerReports } = await import("../src/lib/weekly-owner-report");
          await queueWeeklyOwnerReports(housekeepingDatabase);
          // ENG-123: free-month reminders, 7 days before the end; idempotent per business and free month.
          const { queueFreeMonthReminders } = await import("../src/lib/free-month-reminder");
          await queueFreeMonthReminders(housekeepingDatabase);
          weeklyReportsCheckedAt = Date.now();
        } catch (error) {
          if (shutdown.signal.aborted) return;
          throw error;
        }
      }
      if (Date.now() - programmesEndedAt >= 60_000) {
        try {
          // Idempotent: each programme is ended once, under its row lock, so replicas and retries do no harm.
          const { endDueProgrammes } = await import("../src/lib/programme-end");
          await endDueProgrammes();
          programmesEndedAt = Date.now();
        } catch (error) {
          if (shutdown.signal.aborted) return;
          throw error;
        }
      }
      if (Date.now() - winbackCheckedAt >= 5 * 60_000) {
        try {
          // Idempotent under the tenant lock: a card gets one reminder per lapse, reward cycle or birthday, so replicas and retries do no harm.
          const { queueWinbackMessages } = await import("../src/lib/winback");
          const { queueAlmostMessages } = await import("../src/lib/almost-there");
          const { queueBirthdayMessages } = await import("../src/lib/birthday");
          await queueWinbackMessages();
          await queueAlmostMessages();
          await queueBirthdayMessages();
          winbackCheckedAt = Date.now();
        } catch (error) {
          if (shutdown.signal.aborted) return;
          throw error;
        }
      }
      if (Date.now() - rebookCheckedAt >= 5 * 60_000) {
        try {
          // Idempotent: each done appointment is claimed once (rebook_sent_at) under the Wallet-message tenant lock.
          const { queueRebookPushes } = await import("../src/lib/booking/notify");
          await queueRebookPushes();
        } catch (error) {
          if (shutdown.signal.aborted) return;
          // Booking pushes are optional: a failing scan is logged and retried, it never stops stamping jobs.
          console.error(`Rebook push scan failed (${error instanceof Error ? error.name : "error"}); retrying in five minutes`);
        }
        rebookCheckedAt = Date.now();
      }
      if (Date.now() - pointsExpiredAt >= 15 * 60_000) {
        try {
          // Idempotent: each card's expiry is booked under its card lock from the ledger itself, so replicas and retries do no harm.
          const { runPointsExpiry } = await import("../src/lib/points-expiry");
          await runPointsExpiry();
          pointsExpiredAt = Date.now();
        } catch (error) {
          if (shutdown.signal.aborted) return;
          throw error;
        }
      }
      if (Date.now() - googleClassesSyncedAt >= 15 * 60_000) {
        try {
          // Idempotent, and a no-op unless Google is on and published: each active programme gets its class, each changed shop its fields.
          const { syncGoogleClasses } = await import("../src/lib/wallet/google-classes");
          const result = await syncGoogleClasses(process.env, fetch, { signal: shutdown.signal });
          if (result.synced || result.failed) console.log(`Google Wallet classes: ${result.synced} synced, ${result.failed} failed`);
          googleClassesSyncedAt = Date.now();
        } catch (error) {
          if (shutdown.signal.aborted) return;
          // Google must not stop stamping jobs: a fixed line, and the next round tries again.
          console.error(`Google Wallet class sync failed (${error instanceof Error ? error.name : "error"})`);
          googleClassesSyncedAt = Date.now();
        }
      }
      if (Date.now() - suppressionsPrunedAt >= 24 * 60 * 60_000) {
        try {
          // Daily and idempotent: permanent failures and complaints are kept 24 months after their last event (Legal, ENG-170).
          const { pruneEmailSuppressions } = await import("../src/lib/transactional-email");
          const removed = await pruneEmailSuppressions();
          if (removed) console.log(`Email suppressions: ${removed} expired after 24 months`);
          suppressionsPrunedAt = Date.now();
        } catch (error) {
          if (shutdown.signal.aborted) return;
          throw error;
        }
      }
      if (Date.now() - placesRefreshedAt >= 24 * 60 * 60_000) {
        try {
          // Daily and idempotent (ENG-323): Google points are refreshed after 25 days and cleared from day 27 (Google's EEA terms).
          const { refreshPlaceLocations } = await import("../src/lib/place-refresh");
          const result = await refreshPlaceLocations();
          if (result.refreshed || result.cleared) console.log(`Shop places: ${result.refreshed} refreshed, ${result.cleared} cleared`);
          placesRefreshedAt = Date.now();
        } catch (error) {
          if (shutdown.signal.aborted) return;
          throw error;
        }
      }
      if (Date.now() - staffPushPrunedAt >= 24 * 60 * 60_000) {
        try {
          // Daily and idempotent (ENG-338): the owner privacy page promises a device's push address goes at the latest a day
          // after its login expired or its access ended.
          const { pruneStaffPushSubscriptions } = await import("../src/lib/staff-push");
          const removed = await pruneStaffPushSubscriptions(housekeepingDatabase);
          if (removed) console.log(`Staff push: ${removed} device(s) without a valid login or access removed`);
          staffPushPrunedAt = Date.now();
        } catch (error) {
          if (shutdown.signal.aborted) return;
          throw error;
        }
      }
      if (Date.now() - rateLimitsPrunedAt >= RATE_LIMIT_PRUNE_INTERVAL_MS) {
        try {
          // Daily and idempotent (ENG-281): the owner privacy page promises counters go within 48 hours of their window.
          const { pruneExpiredRateLimits } = await import("../src/lib/rate-limit");
          const removed = await pruneExpiredRateLimits(housekeepingDatabase);
          if (removed) console.log(`Rate limits: ${removed} expired counter(s) pruned`);
          rateLimitsPrunedAt = Date.now();
        } catch (error) {
          if (shutdown.signal.aborted) return;
          throw error;
        }
      }
      if (Date.now() - bookingContactsClearedAt >= BOOKING_CONTACT_PRUNE_INTERVAL_MS) {
        try {
          // Daily and idempotent (ENG-371, founder Q-114): booking name and phone go 12 months after the appointment.
          const { clearOldBookingContacts } = await import("../src/lib/booking/retention");
          const cleared = await clearOldBookingContacts(new Date(), housekeepingDatabase);
          if (cleared) console.log(`Booking contacts: ${cleared} appointment(s) cleared after 12 months`);
          bookingContactsClearedAt = Date.now();
        } catch (error) {
          if (shutdown.signal.aborted) return;
          throw error;
        }
      }
      if (Date.now() - billingCheckedAt >= 24 * 60 * 60_000) {
        try {
          // Daily and idempotent (Stripe end = confirmed shop end, owed guarantee credits, Stripe quantity = location count); a no-op unless Stripe billing is enabled.
          const { runBillingJob } = await import("../src/lib/billing-stripe");
          const result = await runBillingJob();
          if (result.quantities) console.log(`Billing: location quantity updated for ${result.quantities} subscription(s)`);
          if (result.failed) console.error(`Billing: ${result.failed} subscription(s) not synced, retried on the next run`);
          if (result.credited) console.log(`Billing: ${result.credited} owed start-guarantee credit(s) issued`);
          if (result.ends) console.log(`Billing: Stripe end updated for ${result.ends} shop(s) after a programme end`);
          billingCheckedAt = Date.now();
        } catch (error) {
          if (shutdown.signal.aborted) return;
          // A provider outage must not stop stamping jobs: log a fixed line and retry within the hour.
          const code = error instanceof Error && "code" in error ? ` ${String(error.code)}` : "";
          console.error(`Billing job failed (${error instanceof Error ? error.name : "error"}${code}); retrying in an hour`);
          billingCheckedAt = Date.now() - 23 * 60 * 60_000;
        }
      }
      if (Date.now() - erasureCheckedAt >= 24 * 60 * 60_000) {
        erasureCheckedAt = Date.now();
        try {
          // ENG-166 (DS-05): says daily which ended shops to erase, by when, and which confirmations are still to send; the
          // operator erases them (operator-shop-erasure).
          const { dueShopErasures } = await import("../src/lib/shop-erasure");
          const { due, confirmations } = await dueShopErasures();
          if (due.length) console.log(`Erasure: ${due.length} ended shop(s) to erase (${due.map(shop => `${shop.tenantId} by ${shop.deadline}${shop.overdue ? " OVERDUE" : ""}${shop.billing ? ", Stripe still running" : ""}`).join(", ")}); run operator-shop-erasure`);
          if (confirmations.length) console.log(`Erasure: ${confirmations.length} confirmation(s) to the owner still to send (${confirmations.map(shop => shop.tenantId).join(", ")})`);
        } catch (error) {
          if (shutdown.signal.aborted) return;
          console.error(`Erasure check failed (${error instanceof Error ? error.name : "error"}); retrying tomorrow`);
        }
      }
      // Demo environment only (design v3): production never loads the module. endDemos checks the same again.
      if (demoEnvironment() && Date.now() - demosEndedAt >= 60 * 60_000) {
        demosEndedAt = Date.now();
        try {
          // Passes of demos past 24 hours are voided, demos past 25 hours erased.
          const { endDemos } = await import("../src/lib/demo");
          const { voided, erased } = await endDemos();
          if (voided || erased) console.log(`Demo: ${voided} card(s) voided, ${erased} demo shop(s) erased`);
        } catch (error) {
          if (shutdown.signal.aborted) return;
          console.error(`Demo end failed (${error instanceof Error ? error.name : "error"}); retrying in an hour`);
        }
      }
      // Demo prospects design: a prospect added more than 90 days ago is deleted, daily, demo environment only.
      if (demoEnvironment() && Date.now() - prospectsPrunedAt >= 24 * 60 * 60_000) {
        prospectsPrunedAt = Date.now();
        try {
          const { deleteOldProspects } = await import("../src/lib/demo-prospects");
          const deleted = await deleteOldProspects();
          if (deleted) console.log(`Demo: ${deleted} prospect(s) older than 90 days deleted`);
        } catch (error) {
          if (shutdown.signal.aborted) return;
          console.error(`Prospect deletion failed (${error instanceof Error ? error.name : "error"}); retrying tomorrow`);
        }
      }
      // „Kassel laden“ (demo prospects, scope change 1 Dec 2026): a queued OpenStreetMap import, checked every 10 seconds.
      // In the background, one at a time: the query can take two minutes and must not hold up the demo's stamping jobs.
      // A run cut off by a shutdown is claimed again after 10 minutes.
      if (demoEnvironment() && !prospectImport && Date.now() - prospectImportCheckedAt >= 10_000) {
        prospectImportCheckedAt = Date.now();
        prospectImport = import("../src/lib/demo-prospects").then(({ runQueuedImport }) => runQueuedImport()).then(result => {
          if (result) console.log(result.status === "done" ? `Demo: ${result.count} shop(s) loaded from OpenStreetMap` : "Demo: OpenStreetMap import failed");
        }, error => {
          if (!shutdown.signal.aborted) console.error(`Prospect import failed (${error instanceof Error ? error.name : "error"})`);
        }).finally(() => { prospectImport = null; });
      }
      // Demo prospects, PR B: logo and colour from one shop every 3 seconds (each a different site), one request chain at a time, beside the jobs.
      if (demoEnvironment() && !logoFetch && Date.now() - logoFetchedAt >= 3_000) {
        logoFetchedAt = Date.now();
        logoFetch = import("../src/lib/demo-prospects").then(({ fetchNextLogo }) => fetchNextLogo()).then(() => undefined, error => {
          if (!shutdown.signal.aborted) console.error(`Prospect logo fetch failed (${error instanceof Error ? error.name : "error"})`);
        }).finally(() => { logoFetch = null; });
      }
      let processed = 0;
      const counts: Record<string, number> = {};
      while (!stopping && processed < 1000) {
        const claimedAt = Date.now();
        const job = await claimJob();
        if (!job) break;
        const outcome = await processJob(job, claimedAt);
        counts[outcome] = (counts[outcome] ?? 0) + 1;
        processed += 1;
      }
      if (once) {
        console.log(`Worker examined ${processed} due job(s): ${JSON.stringify(counts)}`);
        break;
      }
      if (!stopping) await new Promise<void>(resolve => {
        const onStop = () => { clearTimeout(timer); resolve(); };
        const timer = setTimeout(() => { shutdown.signal.removeEventListener("abort", onStop); resolve(); }, pollMilliseconds);
        shutdown.signal.addEventListener("abort", onStop, { once: true });
      });
    } while (!stopping);
  } finally { await stopMonitor(); }
}

async function closePools() {
  const timer = setTimeout(() => process.exit(1), 5000);
  await Promise.all([pool.end(), monitorPool.end()]);
  clearTimeout(timer);
}
main().then(closePools, async () => {
  // Failures can originate in database connection strings; log only a fixed message.
  console.error("Worker failed; check reviewed configuration and database availability");
  stop();
  await closePools();
  process.exitCode = 1;
});
