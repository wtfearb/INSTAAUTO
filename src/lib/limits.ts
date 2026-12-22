import type { PoolClient } from "pg";
import { query, withTransaction } from "@/db/client";
import type { OutboundJobRow, TenantRow, TenantSettingsRow } from "@/db/types";
import { env, publicBaseUrl } from "@/lib/config";
import { sendMail } from "@/lib/mailer";

/**
 * How fast an account may send, and what happens when Instagram pushes back. Nothing is dropped
 * here: a message that may not go now stays in the queue, and older ones go first.
 */

export interface PaceLimits {
  perMin: number;
  /** First DMs to comments. Replies after a tap don't count and don't wait for it. */
  perHour: number;
}

/** A place to send now (`probe`: this is the one message that tests whether that hold is over), or a wait. */
export type Slot = { ok: true; probe: HoldKind | null } | { ok: false; wait: number; reason: string; tellOwner: boolean };

type HoldKind = TenantSettingsRow["hold_kind"];

/** Minutes to wait after the first, second and later refusals in a row. */
const HOLD_MINUTES: Record<HoldKind, number[]> = { ALL: [15, 30, 60], COMMENT_DMS: [30, 60] };
/** Waiting messages look again this often at most, so a raised limit or an ended hold is noticed. */
const LOOK_AGAIN_SECONDS = 120;
/** Longer than one send can take, so only one message at a time tests an ended hold. */
const PROBE_SECONDS = 120;
/** This many people refused in this many minutes, with nothing delivered in between, is a block. */
const REFUSED_PEOPLE = 3;
const REFUSED_WINDOW_MINUTES = 10;
/** Starts last_error while a refused DM waits to be tried once more. */
const REFUSED = "Instagram refused this DM";

/** Reasons that start like this are only waiting; the sender leaves them for its next run. */
export const WAITING_PATTERN = "^((Pace|Hourly|Campaign) limit|Instagram limit|Sending is paused)";

const isCommentDm = (job: OutboundJobRow) => job.job_type === "PRIVATE_REPLY";
const lockPace = (client: PoolClient, tenantId: string) =>
  client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`pace:${tenantId}`]);

/** Seconds until fewer than `limit` messages went out in the window; null when there is room now. */
async function secondsUntilFree(
  client: PoolClient,
  tenantId: string,
  limit: number,
  windowSeconds: number,
  only: "all" | "commentDms" | { ruleId: string }
): Promise<number | null> {
  const row = (
    await client.query<{ wait: number }>(
      `SELECT GREATEST(CEIL(EXTRACT(EPOCH FROM sent_at - NOW()) + $3), 1)::int AS wait
       FROM outbound_jobs
       WHERE tenant_id = $1 AND status IN ('SENT', 'PROCESSING')
         AND sent_at > NOW() - make_interval(secs => $3)
         AND ($4 OR job_type = 'PRIVATE_REPLY') AND ($5::text IS NULL OR payload->>'rule_id' = $5)
       ORDER BY sent_at DESC OFFSET $2 - 1 LIMIT 1`,
      [tenantId, limit, windowSeconds, only === "all", typeof only === "object" ? only.ruleId : null]
    )
  ).rows[0];
  return row ? row.wait : null;
}

/**
 * Moves the other waiting messages that would hit the same limit to the same moment. Without this
 * a new comment could take a free place while older ones were still waiting to look again.
 */
async function holdBackOthers(
  client: PoolClient,
  tenantId: string,
  wait: number,
  reason: string,
  only: "all" | "commentDms" | { ruleId: string }
): Promise<void> {
  await client.query(
    `UPDATE outbound_jobs j SET scheduled_for = NOW() + make_interval(secs => $2), last_error = $3, updated_at = NOW()
     WHERE j.tenant_id = $1 AND j.status = 'PENDING' AND j.scheduled_for < NOW() + make_interval(secs => $2)
       AND ($5::text IS NULL OR j.payload->>'rule_id' = $5)
       AND ($4 OR j.job_type = 'PRIVATE_REPLY'
            OR (j.job_type = 'PUBLIC_COMMENT_REPLY' AND EXISTS (
                  SELECT 1 FROM outbound_jobs d
                  WHERE d.tenant_id = j.tenant_id AND d.recipient_ref = j.recipient_ref
                    AND d.job_type = 'PRIVATE_REPLY' AND d.status IN ('PENDING', 'PROCESSING'))))`,
    [tenantId, wait, reason, only === "all", typeof only === "object" ? only.ruleId : null]
  );
}

/**
 * Takes one place inside the limits, or says how long to wait. Several senders can run at once
 * (webhook, both checks, the queue worker), so the places are counted in the database under a
 * lock: sent_at is stamped here, before the send, and cleared again if the message didn't go.
 */
export async function reserveSlot(job: OutboundJobRow, limits: PaceLimits): Promise<Slot> {
  return withTransaction(async (client) => {
    await lockPace(client, job.tenant_id);
    const wait = async (seconds: number, reason: string, only: Parameters<typeof holdBackOthers>[4], tellOwner = false): Promise<Slot> => {
      const s = Math.min(seconds, LOOK_AGAIN_SECONDS);
      await holdBackOthers(client, job.tenant_id, s, reason, only);
      return { ok: false, wait: s, reason, tellOwner };
    };

    const hold = (
      await client.query<{ hold_kind: HoldKind; left: number }>(
        `SELECT hold_kind, CEIL(EXTRACT(EPOCH FROM hold_until - NOW()))::int AS left
         FROM tenant_settings WHERE tenant_id = $1 AND hold_count > 0`,
        [job.tenant_id]
      )
    ).rows[0];
    const held = hold && (hold.hold_kind === "ALL" || isCommentDm(job)) ? hold : null;
    if (held && held.left > 0) {
      return wait(held.left, "Instagram limit: waiting before the next try", held.hold_kind === "ALL" ? "all" : "commentDms", true);
    }

    const minute = await secondsUntilFree(client, job.tenant_id, limits.perMin, 60, "all");
    if (minute !== null) return wait(minute, `Pace limit ${limits.perMin}/min reached; waiting`, "all");
    if (isCommentDm(job)) {
      const hour = await secondsUntilFree(client, job.tenant_id, limits.perHour, 3600, "commentDms");
      if (hour !== null) return wait(hour, `Hourly limit ${limits.perHour}/hour reached; waiting`, "commentDms", true);
      const ruleId = job.payload.rule_id;
      const cap = ruleId
        ? (await client.query<{ max_per_hour: number | null }>(`SELECT max_per_hour FROM automation_rules WHERE id = $1`, [ruleId])).rows[0]?.max_per_hour
        : null;
      if (ruleId && cap) {
        const own = await secondsUntilFree(client, job.tenant_id, cap, 3600, { ruleId });
        if (own !== null) return wait(own, `Campaign limit ${cap}/hour reached; waiting`, { ruleId });
      }
    }

    if (held) {
      await client.query(`UPDATE tenant_settings SET hold_until = NOW() + make_interval(secs => $2) WHERE tenant_id = $1`, [
        job.tenant_id,
        PROBE_SECONDS,
      ]);
    }
    await client.query(`UPDATE outbound_jobs SET sent_at = NOW() WHERE id = $1`, [job.id]);
    return { ok: true, probe: held?.hold_kind ?? null };
  });
}

/** Starts a hold, or makes it longer when the message that tested it was refused too. */
async function startHold(client: PoolClient, tenantId: string, kind: HoldKind, probe: boolean): Promise<number> {
  await client.query(`INSERT INTO tenant_settings (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING`, [tenantId]);
  const now = (
    await client.query<{ hold_count: number; hold_kind: HoldKind; running: boolean }>(
      `SELECT hold_count, hold_kind, COALESCE(hold_until > NOW(), FALSE) AS running FROM tenant_settings WHERE tenant_id = $1`,
      [tenantId]
    )
  ).rows[0]!;
  // Another sender was refused a moment ago: same hold, not a second one.
  const count = now.hold_count > 0 && now.running && !probe ? now.hold_count : now.hold_count + 1;
  const wider: HoldKind = now.hold_count > 0 && now.hold_kind === "ALL" ? "ALL" : kind;
  const steps = HOLD_MINUTES[kind];
  const seconds = steps[Math.min(count, steps.length) - 1]! * 60;
  await client.query(
    `UPDATE tenant_settings SET hold_count = $2, hold_kind = $3,
       hold_until = GREATEST(NOW() + make_interval(secs => $4), CASE WHEN $5 THEN NULL ELSE hold_until END)
     WHERE tenant_id = $1`,
    [tenantId, count, wider, seconds, probe]
  );
  return seconds;
}

const WAIT_AGAIN = `UPDATE outbound_jobs SET status = 'PENDING', sent_at = NULL, updated_at = NOW(),
  attempts = $2, last_error = $3, scheduled_for = NOW() + make_interval(secs => $4) WHERE id = $1`;

/** Instagram said "too fast" or "restricted": stop the whole account and keep this message. */
export async function tooFast(job: OutboundJobRow, probe: boolean, error: string): Promise<void> {
  await withTransaction(async (client) => {
    await lockPace(client, job.tenant_id);
    await startHold(client, job.tenant_id, "ALL", probe);
    await client.query(WAIT_AGAIN, [job.id, Math.max(job.attempts - 1, 0), `Instagram limit: ${error}`, LOOK_AGAIN_SECONDS]);
  });
}

/**
 * Instagram said this chat isn't available. From one person that is about them; from several
 * different people in a row it means the account is blocked, so everyone waits.
 * "gave up": it is only this person, and they were already tried again.
 */
export async function chatRefused(job: OutboundJobRow, probe: boolean, error: string): Promise<"held" | "later" | "gave up"> {
  return withTransaction(async (client) => {
    await lockPace(client, job.tenant_id);
    if (probe) {
      const seconds = await startHold(client, job.tenant_id, "COMMENT_DMS", true);
      // A little behind the others, so a chat that will never work isn't the next one tried.
      await client.query(WAIT_AGAIN, [job.id, 0, `Instagram limit: ${error}`, seconds + 300]);
      return "held";
    }
    const refused = (
      await client.query<{ id: string; person: string }>(
        `SELECT id, COALESCE(payload->>'igsid', recipient_ref) AS person FROM outbound_jobs
         WHERE tenant_id = $1 AND job_type = 'PRIVATE_REPLY' AND status = 'PENDING' AND starts_with(last_error, $2)
           AND updated_at > NOW() - make_interval(mins => $3)
           AND updated_at > COALESCE((SELECT MAX(sent_at) FROM outbound_jobs
                                      WHERE tenant_id = $1 AND job_type = 'PRIVATE_REPLY' AND status = 'SENT'), '-infinity')`,
        [job.tenant_id, REFUSED, REFUSED_WINDOW_MINUTES]
      )
    ).rows;
    const people = new Set([...refused.map((r) => r.person), job.payload.igsid ?? job.recipient_ref]);
    const running = (
      await client.query(`SELECT 1 FROM tenant_settings WHERE tenant_id = $1 AND hold_count > 0`, [job.tenant_id])
    ).rows.length > 0;
    if (running || people.size >= REFUSED_PEOPLE) {
      const seconds = await startHold(client, job.tenant_id, "COMMENT_DMS", false);
      for (const id of [job.id, ...refused.map((r) => r.id)]) {
        await client.query(WAIT_AGAIN, [id, 0, `Instagram limit: ${error}`, seconds + 300]);
      }
      return "held";
    }
    if (job.attempts >= 2) return "gave up";
    await client.query(WAIT_AGAIN, [job.id, job.attempts, `${REFUSED}: ${error}`, REFUSED_WINDOW_MINUTES * 60]);
    return "later";
  });
}

/** The message that tested the hold got through: everything may go again. */
export async function endHold(tenantId: string): Promise<void> {
  await query(`UPDATE tenant_settings SET hold_count = 0, hold_until = NULL, hold_kind = 'ALL' WHERE tenant_id = $1`, [tenantId]);
}

/** At most one email this often. */
const ALERT_EVERY_MINUTES = 6 * 60;
const ALERT_RETRY_MINUTES = 15;

export interface QueueStatus {
  /** First DMs to comments that haven't gone out yet, and replies after a tap during a hold. */
  waiting: number;
  perHour: number;
  /** Minutes until the next try, while Instagram is holding the account back. */
  holdMinutes: number | null;
  /** Minutes until the last waiting DM goes out, while the hourly limit is what they wait for. */
  hourlyDoneMinutes: number | null;
}

export async function queueStatus(tenantId: string): Promise<QueueStatus> {
  const row = (
    await query<{ per_hour: number; per_min: number; hold: number | null; waiting: number; hourly: number; ages: number[] }>(
      `SELECT s.pace_per_hour AS per_hour, s.pace_per_min AS per_min,
              CASE WHEN s.hold_count > 0 THEN EXTRACT(EPOCH FROM s.hold_until - NOW()) / 60 END::float8 AS hold,
              w.waiting, w.hourly,
              ARRAY(SELECT (EXTRACT(EPOCH FROM NOW() - sent_at) / 60)::float8 FROM outbound_jobs
                    WHERE tenant_id = $1 AND job_type = 'PRIVATE_REPLY' AND status IN ('SENT', 'PROCESSING')
                      AND sent_at > NOW() - INTERVAL '60 minutes'
                    ORDER BY sent_at DESC LIMIT s.pace_per_hour) AS ages
       FROM tenant_settings s,
            (SELECT COUNT(*)::int AS waiting,
                    COUNT(*) FILTER (WHERE starts_with(last_error, 'Hourly limit'))::int AS hourly
             FROM outbound_jobs
             WHERE tenant_id = $1 AND status = 'PENDING'
               AND (job_type = 'PRIVATE_REPLY' OR (job_type = 'DM_REPLY' AND starts_with(last_error, 'Instagram limit')))) w
       WHERE s.tenant_id = $1`,
      [tenantId]
    )
  ).rows[0];
  if (!row || row.waiting === 0) return { waiting: 0, perHour: row?.per_hour ?? 0, holdMinutes: null, hourlyDoneMinutes: null };

  // Each DM sent in the last hour frees its place after an hour; places never used are free now.
  // The places then come round again every hour.
  const freeIn = [...row.ages.map((age) => 60 - age), ...Array<number>(row.per_hour - row.ages.length).fill(0)].sort((a, b) => a - b);
  const last = row.waiting - 1;
  const done = freeIn[last % row.per_hour]! + 60 * Math.floor(last / row.per_hour);
  return {
    waiting: row.waiting,
    perHour: row.per_hour,
    holdMinutes: row.hold === null ? null : Math.max(row.hold, 1),
    hourlyDoneMinutes: row.hourly > 0 ? Math.max(done, row.waiting / row.per_min, 1) : null,
  };
}

/** "about 2 hours 10 minutes" */
export function aboutTime(minutes: number): string {
  // A few seconds under a whole number still reads as that number.
  const m = Math.max(1, minutes >= 60 ? Math.round(minutes / 5) * 5 : Math.ceil(minutes - 0.05));
  const part = (n: number, word: string) => (n === 0 ? "" : `${n} ${word}${n === 1 ? "" : "s"}`);
  return `about ${[part(Math.floor(m / 60), "hour"), part(m % 60, "minute")].filter(Boolean).join(" ")}`;
}

const dms = (n: number) => (n === 1 ? "1 DM is" : `${n} DMs are`);

/** The same facts as a sentence for the admin page, or null when nothing is held back. */
export function queueWarning(q: QueueStatus): string | null {
  if (q.holdMinutes !== null) {
    return `Instagram is limiting this account: ${dms(q.waiting)} waiting. Next try in ${aboutTime(q.holdMinutes)}. Nothing is lost.`;
  }
  if (q.hourlyDoneMinutes !== null) {
    return `Hourly limit of ${q.perHour} reached: ${dms(q.waiting)} waiting, and the last one goes out in ${aboutTime(q.hourlyDoneMinutes)}. You can change the limit in Settings.`;
  }
  return null;
}

/** Emails the owner that DMs are waiting. A failed email never stops the sending. */
export async function alertOwner(tenant: TenantRow): Promise<void> {
  const owner = env("OWNER_EMAIL");
  if (!owner) return;
  const q = await queueStatus(tenant.id);
  if (q.holdMinutes === null && q.hourlyDoneMinutes === null) return;
  // Taken before sending, so two senders at once can't both send it.
  const mine = await query<{ at: string }>(
    `UPDATE tenant_settings SET limit_alert_at = NOW()
     WHERE tenant_id = $1 AND (limit_alert_at IS NULL OR limit_alert_at <= NOW() - make_interval(mins => $2))
     RETURNING limit_alert_at::text AS at`,
    [tenant.id, ALERT_EVERY_MINUTES]
  );
  if (mine.rows.length === 0) return;

  const settingsLink = `${publicBaseUrl()}/admin#settings`;
  const held = q.holdMinutes !== null;
  try {
    await sendMail({
      to: owner,
      idempotencyKey: `limit/${tenant.id}/${mine.rows[0]!.at}`,
      subject: held
        ? `Instagram is limiting @${tenant.ig_username}, DMs are waiting`
        : `Hourly limit reached for @${tenant.ig_username}: ${dms(q.waiting)} waiting`,
      text: held
        ? [
            `Instagram is refusing DMs from @${tenant.ig_username} for now, so sending has stopped. ${dms(q.waiting)} waiting.`,
            "",
            `INSTAAUTO tries again in ${aboutTime(q.holdMinutes!)}, with one DM first. When that one gets through, the rest follow. You don't need to do anything.`,
            "",
            "If this happens often, lower the DMs per hour:",
            settingsLink,
          ].join("\n")
        : [
            `@${tenant.ig_username} reached its hourly limit of ${q.perHour} DMs to comments. ${dms(q.waiting)} waiting.`,
            "",
            `Nothing is lost: at this speed the last one goes out in ${aboutTime(q.hourlyDoneMinutes!)}.`,
            "",
            "To send faster, raise the DMs per hour. A higher number also makes it more likely that Instagram will block the account's DMs for a while:",
            settingsLink,
          ].join("\n"),
    });
  } catch (err) {
    console.error("limit alert mail failed:", err);
    await query(`UPDATE tenant_settings SET limit_alert_at = NOW() - make_interval(mins => $2) WHERE tenant_id = $1`, [
      tenant.id,
      ALERT_EVERY_MINUTES - ALERT_RETRY_MINUTES,
    ]);
  }
}
