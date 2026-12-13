import { query, withTransaction } from "@/db/client";
import type { OutboundJobRow, TenantRow } from "@/db/types";
import { decryptToken } from "@/lib/crypto";
import {
  MetaApiError,
  sendDirectMessage,
  sendPrivateReply,
  sendPublicCommentReply,
} from "@/lib/meta-api";

const MAX_ATTEMPTS_BACKOFF = 5;
const HARD_RATE_LIMIT_PER_MIN = 12;

export interface DrainSummary {
  claimed: number;
  sent: number;
  deferred: number;
  retried: number;
  failed: number;
}

export async function drainOutboundJobs(): Promise<DrainSummary> {
  const claimedJobs = await withTransaction(async (client) => {
    await client.query(
      `UPDATE outbound_jobs
       SET status = 'PENDING', updated_at = NOW()
       WHERE status = 'PROCESSING'
         AND updated_at < NOW() - INTERVAL '5 minutes'`
    );

    const res = await client.query<OutboundJobRow>(
      `SELECT * FROM outbound_jobs
       WHERE status = 'PENDING' AND scheduled_for <= NOW()
       ORDER BY scheduled_for ASC, created_at ASC
       LIMIT 10
       FOR UPDATE SKIP LOCKED`
    );

    if (res.rows.length === 0) {
      return [];
    }

    const ids = res.rows.map((r) => r.id);
    const updated = await client.query<OutboundJobRow>(
      `UPDATE outbound_jobs
       SET status = 'PROCESSING',
           attempts = attempts + 1,
           updated_at = NOW()
       WHERE id = ANY($1::uuid[])
       RETURNING *`,
      [ids]
    );

    return updated.rows;
  });

  const summary: DrainSummary = {
    claimed: claimedJobs.length,
    sent: 0,
    deferred: 0,
    retried: 0,
    failed: 0,
  };

  if (claimedJobs.length === 0) {
    return summary;
  }

  const tenantCache = new Map<string, TenantRow>();
  const sentCountCache = new Map<string, number>();

  for (const job of claimedJobs) {
    let tenant = tenantCache.get(job.tenant_id);
    if (!tenant) {
      const tRes = await query<TenantRow>(
        `SELECT * FROM tenants WHERE id = $1 LIMIT 1`,
        [job.tenant_id]
      );
      tenant = tRes.rows[0];
      if (tenant) {
        tenantCache.set(job.tenant_id, tenant);
      }
    }

    if (!tenant) {
      await query(
        `UPDATE outbound_jobs
         SET status = 'FAILED', last_error = 'Tenant not found', updated_at = NOW()
         WHERE id = $1`,
        [job.id]
      );
      summary.failed += 1;
      continue;
    }

    if (tenant.token_status !== "ACTIVE") {
      await query(
        `UPDATE outbound_jobs
         SET status = 'FAILED', last_error = $2, updated_at = NOW()
         WHERE id = $1`,
        [job.id, `Tenant token status is ${tenant.token_status}`]
      );
      summary.failed += 1;
      continue;
    }

    let sentInLastMin = sentCountCache.get(tenant.id);
    if (sentInLastMin === undefined) {
      const countRes = await query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
         FROM outbound_jobs
         WHERE tenant_id = $1
           AND status = 'SENT'
           AND sent_at >= NOW() - INTERVAL '60 seconds'`,
        [tenant.id]
      );
      sentInLastMin = Number(countRes.rows[0]?.cnt ?? "0");
      sentCountCache.set(tenant.id, sentInLastMin);
    }

    const effectiveLimit = Math.min(
      tenant.rate_limit_per_min,
      HARD_RATE_LIMIT_PER_MIN
    );
    if (sentInLastMin >= effectiveLimit) {
      await query(
        `UPDATE outbound_jobs
         SET status = 'PENDING',
             attempts = GREATEST(attempts - 1, 0),
             scheduled_for = NOW() + INTERVAL '20 seconds',
             last_error = 'Rate limit 12/min reached; deferred',
             updated_at = NOW()
         WHERE id = $1`,
        [job.id]
      );
      summary.deferred += 1;
      continue;
    }

    let accessToken: string;
    try {
      accessToken = decryptToken(tenant.access_token_enc);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Token decryption failed";
      await query(
        `UPDATE outbound_jobs
         SET status = 'FAILED', last_error = $2, updated_at = NOW()
         WHERE id = $1`,
        [job.id, msg]
      );
      summary.failed += 1;
      continue;
    }

    try {
      if (job.job_type === "PRIVATE_REPLY") {
        await sendPrivateReply(
          tenant.ig_account_id,
          accessToken,
          job.recipient_ref,
          {
            text: job.payload.text,
            quickReplyLabel: job.payload.quick_reply_label,
          }
        );
      } else if (job.job_type === "DM_REPLY") {
        await sendDirectMessage(
          tenant.ig_account_id,
          accessToken,
          job.recipient_ref,
          {
            text: job.payload.text,
            quickReplyLabel: job.payload.quick_reply_label,
          }
        );
      } else if (job.job_type === "PUBLIC_COMMENT_REPLY") {
        await sendPublicCommentReply(
          accessToken,
          job.recipient_ref,
          job.payload.text
        );
      }

      await query(
        `UPDATE outbound_jobs
         SET status = 'SENT',
             sent_at = NOW(),
             last_error = NULL,
             updated_at = NOW()
         WHERE id = $1`,
        [job.id]
      );
      sentCountCache.set(tenant.id, sentInLastMin + 1);
      summary.sent += 1;
    } catch (err) {
      if (err instanceof MetaApiError) {
        const errDesc = `Meta Error code=${err.code ?? "unknown"} subcode=${err.subcode ?? "none"}: ${err.message}`;

        if (err.code === 190) {
          await withTransaction(async (client) => {
            await client.query(
              `UPDATE tenants SET token_status = 'EXPIRED', updated_at = NOW() WHERE id = $1`,
              [tenant.id]
            );
            await client.query(
              `UPDATE outbound_jobs SET status = 'FAILED', last_error = $2, updated_at = NOW() WHERE id = $1`,
              [job.id, errDesc]
            );
          });
          tenant.token_status = "EXPIRED";
          summary.failed += 1;
          continue;
        }

        if (err.code === 10 || err.subcode === 2534022) {
          const igsid =
            job.payload.igsid ??
            (job.job_type === "DM_REPLY" ? job.recipient_ref : null);
          await withTransaction(async (client) => {
            if (igsid) {
              await client.query(
                `UPDATE conversations
                 SET fsm_state = 'WINDOW_CLOSED', updated_at = NOW()
                 WHERE tenant_id = $1 AND igsid = $2`,
                [tenant.id, igsid]
              );
            }
            await client.query(
              `UPDATE outbound_jobs SET status = 'FAILED', last_error = $2, updated_at = NOW() WHERE id = $1`,
              [job.id, errDesc]
            );
          });
          summary.failed += 1;
          continue;
        }

        if (
          err.code === 4 ||
          err.code === 17 ||
          err.code === 32 ||
          err.code === 429 ||
          err.httpStatus === 429
        ) {
          if (job.attempts < MAX_ATTEMPTS_BACKOFF) {
            const backoffSeconds = Math.pow(2, job.attempts) * 30;
            await query(
              `UPDATE outbound_jobs
               SET status = 'PENDING',
                   scheduled_for = NOW() + ($2 || ' seconds')::interval,
                   last_error = $3,
                   updated_at = NOW()
               WHERE id = $1`,
              [job.id, String(backoffSeconds), errDesc]
            );
            summary.retried += 1;
          } else {
            await query(
              `UPDATE outbound_jobs
               SET status = 'DEAD_LETTER', last_error = $2, updated_at = NOW()
               WHERE id = $1`,
              [job.id, errDesc]
            );
            summary.failed += 1;
          }
          continue;
        }

        await query(
          `UPDATE outbound_jobs
           SET status = 'FAILED', last_error = $2, updated_at = NOW()
           WHERE id = $1`,
          [job.id, errDesc]
        );
        summary.failed += 1;
        continue;
      }

      const msg = err instanceof Error ? err.message : "Unknown worker error";
      if (job.attempts < 3) {
        const backoffSeconds = Math.pow(2, job.attempts) * 15;
        await query(
          `UPDATE outbound_jobs
           SET status = 'PENDING',
               scheduled_for = NOW() + ($2 || ' seconds')::interval,
               last_error = $3,
               updated_at = NOW()
           WHERE id = $1`,
          [job.id, String(backoffSeconds), msg]
        );
        summary.retried += 1;
      } else {
        await query(
          `UPDATE outbound_jobs
           SET status = 'FAILED', last_error = $2, updated_at = NOW()
           WHERE id = $1`,
          [job.id, msg]
        );
        summary.failed += 1;
      }
    }
  }

  return summary;
}

