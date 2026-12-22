import { query, withTransaction } from "@/db/client";
import type { OutboundJobRow, TenantRow, TenantSettingsRow } from "@/db/types";
import { decryptToken } from "@/lib/crypto";
import { logFunnelEvent } from "@/lib/funnel";
import {
  MetaApiError,
  MetaNetworkError,
  sendDirectMessage,
  sendPrivateReply,
  sendPublicCommentReply,
} from "@/lib/meta-api";
import { getSettings } from "@/lib/tenant";

/** Meta allows about 750 private replies an hour per account, roughly 12.5 a minute. */
export const HARD_RATE_LIMIT_PER_MIN = 12;
export const HARD_RATE_LIMIT_PER_HOUR = 750;

/** Rate-limit retries: 4, 8, 16, 32, 64 seconds (bug fix: was 60s+ from the first retry). */
const RATE_LIMIT_BACKOFF_SECONDS = [4, 8, 16, 32, 64];
/** Other transient errors: 15, 30, 60 seconds. */
const GENERIC_BACKOFF_SECONDS = [15, 30, 60];

/** Every sending route may run for 60 seconds; no new send starts after this many. */
const SEND_WINDOW_MS = 45_000;
/** Call when a request starts: the time after which it must not start another send. */
export const sendWindow = () => Date.now() + SEND_WINDOW_MS;
/** Meta: this comment already has its one private reply. */
const ALREADY_REPLIED = 10900;

export interface DrainSummary {
  claimed: number;
  sent: number;
  deferred: number;
  retried: number;
  failed: number;
  needsReview: number;
}

async function finishJob(
  job: OutboundJobRow,
  status: "FAILED" | "DEAD_LETTER" | "NEEDS_REVIEW",
  error: string
): Promise<void> {
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE outbound_jobs SET status = $2, last_error = $3, sent_at = NULL, updated_at = NOW() WHERE id = $1`,
      [job.id, status, error]
    );
    if (job.job_type === "PRIVATE_REPLY" && job.payload.comment_id) {
      await client.query(
        `UPDATE comments SET status = 'FAILED', reason = $3, updated_at = NOW()
         WHERE tenant_id = $1 AND comment_id = $2`,
        [job.tenant_id, job.payload.comment_id, error.slice(0, 300)]
      );
    }
  });
}

async function reschedule(job: OutboundJobRow, seconds: number, error: string, keepAttempt: boolean) {
  await query(
    `UPDATE outbound_jobs
     SET status = 'PENDING',
         attempts = CASE WHEN $4 THEN attempts ELSE GREATEST(attempts - 1, 0) END,
         scheduled_for = NOW() + ($2 || ' seconds')::interval,
         last_error = $3,
         sent_at = NULL,
         updated_at = NOW()
     WHERE id = $1`,
    [job.id, String(seconds), error, keepAttempt]
  );
}

interface PaceLimits {
  perMin: number;
  perHour: number;
}

/**
 * Takes one place inside the pace limits, or says how long to wait. Several senders can run at
 * once (webhook, both checks, the queue worker), so the places are counted in the database under
 * a lock: sent_at is stamped here, before the send, and cleared again if the message didn't go.
 */
async function reserveSlot(job: OutboundJobRow, limits: PaceLimits): Promise<{ wait: number; reason: string } | null> {
  return withTransaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`pace:${job.tenant_id}`]);
    const ruleId = job.job_type === "PRIVATE_REPLY" ? (job.payload.rule_id ?? null) : null;
    const used = (
      await client.query<{ minute: number; dms: number; rule: number }>(
        `SELECT COUNT(*) FILTER (WHERE sent_at >= NOW() - INTERVAL '60 seconds')::int AS minute,
                COUNT(*) FILTER (WHERE job_type IN ('PRIVATE_REPLY', 'DM_REPLY'))::int AS dms,
                COUNT(*) FILTER (WHERE job_type = 'PRIVATE_REPLY' AND payload->>'rule_id' = $2)::int AS rule
         FROM outbound_jobs
         WHERE tenant_id = $1 AND status IN ('SENT', 'PROCESSING') AND sent_at >= NOW() - INTERVAL '60 minutes'`,
        [job.tenant_id, ruleId]
      )
    ).rows[0]!;
    if (used.minute >= limits.perMin) return { wait: 20, reason: `Pace limit ${limits.perMin}/min reached; waiting` };
    if (job.job_type !== "PUBLIC_COMMENT_REPLY" && used.dms >= limits.perHour) {
      return { wait: 120, reason: `Hourly limit ${limits.perHour}/hour reached; waiting` };
    }
    if (ruleId) {
      const cap = (
        await client.query<{ max_per_hour: number | null }>(`SELECT max_per_hour FROM automation_rules WHERE id = $1`, [ruleId])
      ).rows[0]?.max_per_hour;
      if (cap && used.rule >= cap) return { wait: 120, reason: `Campaign limit ${cap}/hour reached; waiting` };
    }
    await client.query(`UPDATE outbound_jobs SET sent_at = NOW() WHERE id = $1`, [job.id]);
    return null;
  });
}

async function markSent(job: OutboundJobRow): Promise<void> {
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE outbound_jobs SET status = 'SENT', sent_at = NOW(), last_error = NULL, updated_at = NOW()
       WHERE id = $1`,
      [job.id]
    );
    if (job.job_type === "PRIVATE_REPLY" && job.payload.comment_id) {
      await client.query(
        `UPDATE comments SET status = 'SENT', reason = NULL, updated_at = NOW()
         WHERE tenant_id = $1 AND comment_id = $2`,
        [job.tenant_id, job.payload.comment_id]
      );
    }
    const laterFlowMessage = job.payload.kind === "FLOW_STEP" && (job.payload.seq ?? 0) > 0;
    if (job.job_type !== "PUBLIC_COMMENT_REPLY" && !laterFlowMessage) {
      await logFunnelEvent(
        {
          tenantId: job.tenant_id,
          kind: job.payload.kind === "FOLLOWUP" || job.payload.kind === "FLOW_STEP" ? "FOLLOWUP_SENT" : "DM_SENT",
          ruleId: job.payload.rule_id ?? null,
          linkToken: job.payload.link_token ?? null,
        },
        client
      );
    }
  });
}

/**
 * Sends what is due and keeps going until nothing is due soon, so a queue longer than one batch
 * and messages after a pause go out now instead of at the next scheduled run. Messages held back
 * by a pace limit or by "pause sending" are left for that run.
 */
export async function sendDueMessages(deadline = sendWindow()): Promise<void> {
  for (;;) {
    await drainOutboundJobs(10, deadline);
    const next = (
      await query<{ ms: number | null }>(
        `SELECT (EXTRACT(EPOCH FROM MIN(scheduled_for) - NOW()) * 1000)::float8 AS ms FROM outbound_jobs
         WHERE status = 'PENDING'
           AND (scheduled_for <= NOW() OR last_error IS NULL
                OR last_error !~ '^((Pace|Hourly|Campaign) limit|Sending is paused)')`
      )
    ).rows[0]?.ms;
    if (next === null || next === undefined) return;
    const wait = Math.max(next, 100);
    if (Date.now() + wait >= deadline) return;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

/** One batch. Jobs not started by the deadline go back to the queue untouched. */
export async function drainOutboundJobs(limit = 10, deadline = sendWindow()): Promise<DrainSummary> {
  const claimedJobs = await withTransaction(async (client) => {
    // Bug fix: the sweeper used to put EVERY stuck job back to PENDING, so a public reply that
    // had already gone out was posted again. A second private reply to the same comment is
    // refused by Meta, so only those are safe to retry; the rest wait for a human.
    await client.query(
      `UPDATE outbound_jobs SET status = 'PENDING', sent_at = NULL, updated_at = NOW()
       WHERE status = 'PROCESSING' AND job_type = 'PRIVATE_REPLY'
         AND updated_at < NOW() - INTERVAL '5 minutes'`
    );
    await client.query(
      `UPDATE outbound_jobs
       SET status = 'NEEDS_REVIEW',
           last_error = 'Worker stopped mid-send; it may already have gone out. Check Instagram, then retry or leave it.',
           updated_at = NOW()
       WHERE status = 'PROCESSING' AND job_type <> 'PRIVATE_REPLY'
         AND updated_at < NOW() - INTERVAL '5 minutes'`
    );

    const res = await client.query<OutboundJobRow>(
      `SELECT * FROM outbound_jobs
       WHERE status = 'PENDING' AND scheduled_for <= NOW()
       ORDER BY scheduled_for ASC, created_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [limit]
    );
    if (res.rows.length === 0) {
      return [];
    }
    const updated = await client.query<OutboundJobRow>(
      `UPDATE outbound_jobs
       SET status = 'PROCESSING', attempts = attempts + 1, updated_at = NOW()
       WHERE id = ANY($1::uuid[])
       RETURNING *`,
      [res.rows.map((r) => r.id)]
    );
    return updated.rows.sort(
      (a, b) =>
        new Date(a.scheduled_for).getTime() - new Date(b.scheduled_for).getTime() ||
        new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    );
  });

  const summary: DrainSummary = {
    claimed: claimedJobs.length,
    sent: 0,
    deferred: 0,
    retried: 0,
    failed: 0,
    needsReview: 0,
  };

  const tenantCache = new Map<string, TenantRow>();
  const settingsCache = new Map<string, TenantSettingsRow>();

  for (const [i, job] of claimedJobs.entries()) {
    if (Date.now() >= deadline) {
      const left = claimedJobs.slice(i).map((j) => j.id);
      await query(
        `UPDATE outbound_jobs SET status = 'PENDING', attempts = GREATEST(attempts - 1, 0), updated_at = NOW()
         WHERE id = ANY($1::uuid[])`,
        [left]
      );
      summary.deferred += left.length;
      break;
    }
    let tenant = tenantCache.get(job.tenant_id);
    if (!tenant) {
      tenant = (await query<TenantRow>(`SELECT * FROM tenants WHERE id = $1`, [job.tenant_id])).rows[0];
      if (tenant) tenantCache.set(job.tenant_id, tenant);
    }
    if (!tenant) {
      await finishJob(job, "FAILED", "Tenant not found");
      summary.failed += 1;
      continue;
    }
    if (tenant.token_status !== "ACTIVE") {
      await finishJob(job, "FAILED", `Instagram connection is ${tenant.token_status}; reconnect the account`);
      summary.failed += 1;
      continue;
    }

    let settings = settingsCache.get(tenant.id);
    if (!settings) {
      settings = await getSettings(tenant.id);
      settingsCache.set(tenant.id, settings);
    }

    if (settings.paused) {
      await reschedule(job, 60, "Sending is paused in settings", false);
      summary.deferred += 1;
      continue;
    }

    // Flow steps: message N waits for message N-1 of the same step, so the person reads them
    // in order even when one was held back by a pace limit. If an earlier one failed, the rest
    // are dropped rather than sent out of context.
    if (job.payload.group && (job.payload.seq ?? 0) > 0) {
      const prev = (
        await query<{ status: string }>(
          `SELECT status FROM outbound_jobs
           WHERE tenant_id = $1 AND payload->>'group' = $2 AND (payload->>'seq')::int = $3
           LIMIT 1`,
          [job.tenant_id, job.payload.group, (job.payload.seq ?? 0) - 1]
        )
      ).rows[0];
      if (prev && prev.status !== "SENT") {
        if (prev.status === "PENDING" || prev.status === "PROCESSING") {
          await reschedule(job, 3, "Waiting for the message before it in this step", false);
          summary.deferred += 1;
        } else {
          await finishJob(job, "FAILED", "The message before it in this step was not sent");
          summary.failed += 1;
        }
        continue;
      }
    }

    // "Sent you a DM!" must be true: the public reply waits for the DM to the same comment.
    if (job.job_type === "PUBLIC_COMMENT_REPLY") {
      const dm = (
        await query<{ status: string; wait: number }>(
          `SELECT status, GREATEST(CEIL(EXTRACT(EPOCH FROM scheduled_for - NOW())), 3)::int AS wait
           FROM outbound_jobs
           WHERE tenant_id = $1 AND job_type = 'PRIVATE_REPLY' AND recipient_ref = $2
           ORDER BY created_at DESC LIMIT 1`,
          [job.tenant_id, job.recipient_ref]
        )
      ).rows[0];
      if (dm && dm.status !== "SENT") {
        if (dm.status === "PENDING" || dm.status === "PROCESSING") {
          await reschedule(job, dm.wait, "Waiting for the DM to this comment", false);
          summary.deferred += 1;
        } else {
          await finishJob(job, "FAILED", "Not posted, because the DM to this comment was not sent");
          summary.failed += 1;
        }
        continue;
      }
    }

    let accessToken: string;
    try {
      accessToken = decryptToken(tenant.access_token_enc);
    } catch (err) {
      await finishJob(job, "FAILED", err instanceof Error ? err.message : "Token decryption failed");
      summary.failed += 1;
      continue;
    }

    const full = await reserveSlot(job, {
      perMin: Math.min(settings.pace_per_min, tenant.rate_limit_per_min, HARD_RATE_LIMIT_PER_MIN),
      perHour: Math.min(settings.pace_per_hour, HARD_RATE_LIMIT_PER_HOUR),
    });
    if (full) {
      await reschedule(job, full.wait, full.reason, false);
      summary.deferred += 1;
      continue;
    }

    try {
      const message = {
        text: job.payload.text,
        quickReplyLabel: job.payload.quick_reply_label,
        quickReplyPayload: job.payload.quick_reply_payload,
        message: job.payload.message ?? null,
      };
      if (job.job_type === "PRIVATE_REPLY") {
        await sendPrivateReply(tenant.ig_account_id, accessToken, job.recipient_ref, message);
      } else if (job.job_type === "DM_REPLY") {
        await sendDirectMessage(tenant.ig_account_id, accessToken, job.recipient_ref, message);
      } else {
        await sendPublicCommentReply(accessToken, job.recipient_ref, job.payload.text);
      }

      await markSent(job);
      summary.sent += 1;
    } catch (err) {
      if (err instanceof MetaApiError) {
        const errDesc = `Meta error code=${err.code ?? "unknown"} subcode=${err.subcode ?? "none"}: ${err.message}`;

        // An earlier try got no clear answer, and Meta now says the reply is there: it was sent.
        if (err.code === ALREADY_REPLIED && job.job_type === "PRIVATE_REPLY" && job.attempts > 1) {
          await markSent(job);
          summary.sent += 1;
          continue;
        }

        if (err.code === 190) {
          await query(`UPDATE tenants SET token_status = 'EXPIRED', updated_at = NOW() WHERE id = $1`, [
            tenant.id,
          ]);
          tenant.token_status = "EXPIRED";
          await finishJob(job, "FAILED", errDesc);
          summary.failed += 1;
          continue;
        }

        if (err.code === 10 || err.subcode === 2534022) {
          const igsid = job.payload.igsid ?? (job.job_type === "DM_REPLY" ? job.recipient_ref : null);
          if (igsid) {
            await query(
              `UPDATE conversations SET fsm_state = 'WINDOW_CLOSED', updated_at = NOW()
               WHERE tenant_id = $1 AND igsid = $2`,
              [tenant.id, igsid]
            );
          }
          await finishJob(job, "FAILED", errDesc);
          summary.failed += 1;
          continue;
        }

        const rateLimited =
          err.code === 4 || err.code === 17 || err.code === 32 || err.code === 613 ||
          err.code === 429 || err.httpStatus === 429;
        if (rateLimited) {
          const delay = RATE_LIMIT_BACKOFF_SECONDS[job.attempts - 1];
          if (delay !== undefined) {
            await reschedule(job, delay, errDesc, true);
            summary.retried += 1;
          } else {
            await finishJob(job, "DEAD_LETTER", errDesc);
            summary.failed += 1;
          }
          continue;
        }

        if (err.httpStatus >= 500) {
          const delay = GENERIC_BACKOFF_SECONDS[job.attempts - 1];
          if (delay !== undefined && job.job_type === "PRIVATE_REPLY") {
            await reschedule(job, delay, errDesc, true);
            summary.retried += 1;
            continue;
          }
          if (job.job_type !== "PRIVATE_REPLY") {
            await finishJob(job, "NEEDS_REVIEW", `${errDesc} (may have been delivered)`);
            summary.needsReview += 1;
            continue;
          }
        }

        await finishJob(job, "FAILED", errDesc);
        summary.failed += 1;
        continue;
      }

      const msg = err instanceof Error ? err.message : "Unknown worker error";
      // A timeout may have reached Meta. Private replies are safe to retry (Meta allows only one);
      // a DM or public reply could be duplicated, so a human decides.
      if (err instanceof MetaNetworkError && job.job_type !== "PRIVATE_REPLY") {
        await finishJob(job, "NEEDS_REVIEW", `${msg} (may have been delivered)`);
        summary.needsReview += 1;
        continue;
      }
      const delay = GENERIC_BACKOFF_SECONDS[job.attempts - 1];
      if (delay !== undefined) {
        await reschedule(job, delay, msg, true);
        summary.retried += 1;
      } else {
        await finishJob(job, "FAILED", msg);
        summary.failed += 1;
      }
    }
  }

  return summary;
}
