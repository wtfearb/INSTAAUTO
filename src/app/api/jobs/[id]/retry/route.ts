import { after, NextRequest, NextResponse } from "next/server";
import { withTransaction } from "@/db/client";
import type { OutboundJobRow } from "@/db/types";
import { fail, requireTenant } from "@/lib/admin";
import { requireConnected } from "@/lib/comment-actions";
import { requireId } from "@/lib/validate";
import { sendDueSoon, sendWindow } from "@/lib/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The last try got no clear answer. If Meta then says "already replied", that try had arrived. */
const UNCLEAR = "code=(1|2) |Meta API HTTP 5|Meta request failed";
const refuse = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status });

/** Bug fix: retry is refused for jobs that already went out (it used to repost public replies). */
export async function POST(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const deadline = sendWindow();
  try {
    const id = requireId((await context.params).id);
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;

    const answer = await withTransaction(async (db) => {
      const job = (
        await db.query<OutboundJobRow>(`SELECT * FROM outbound_jobs WHERE id = $1 AND tenant_id = $2 FOR UPDATE`, [id, tenant.id])
      ).rows[0];
      if (!job) return refuse("Message not found", 404);
      if (!["FAILED", "DEAD_LETTER", "NEEDS_REVIEW"].includes(job.status)) {
        return refuse(`Only failed messages can be retried; this one is ${job.status.toLowerCase()}`, 409);
      }
      const disconnected = requireConnected(tenant);
      if (disconnected) return disconnected;
      if (job.job_type === "PRIVATE_REPLY") {
        // Same lock as sending from the Comments page, so both can't queue a DM at once.
        await db.query(`SELECT 1 FROM comments WHERE tenant_id = $1 AND comment_id = $2 FOR UPDATE`, [tenant.id, job.recipient_ref]);
        const newer = await db.query(
          `SELECT 1 FROM outbound_jobs WHERE tenant_id = $1 AND job_type = 'PRIVATE_REPLY' AND recipient_ref = $2
             AND id <> $3 AND status IN ('PENDING', 'PROCESSING', 'SENT', 'NEEDS_REVIEW')`,
          [tenant.id, job.recipient_ref, job.id]
        );
        if (newer.rows.length > 0) return refuse("Another DM to this comment was already sent or is waiting", 409);
      }
      const res = await db.query<OutboundJobRow>(
        `UPDATE outbound_jobs
         SET status = 'PENDING', scheduled_for = NOW(), last_error = NULL,
             attempts = CASE WHEN last_error ~ $2 THEN 1 ELSE 0 END, updated_at = NOW()
         WHERE id = $1 RETURNING *`,
        [id, UNCLEAR]
      );
      if (job.job_type === "PRIVATE_REPLY") {
        await db.query(
          `UPDATE comments SET status = 'QUEUED', reason = NULL, updated_at = NOW() WHERE tenant_id = $1 AND comment_id = $2`,
          [tenant.id, job.recipient_ref]
        );
      }
      return NextResponse.json({ ok: true, job: res.rows[0] });
    });
    if (answer.ok) after(() => sendDueSoon(deadline));
    return answer;
  } catch (err) {
    return fail(err);
  }
}
