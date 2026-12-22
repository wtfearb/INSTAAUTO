import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { OutboundJobRow } from "@/db/types";
import { fail, readJson, requireTenant } from "@/lib/admin";
import { InputError, uuidOrNull } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Settle a job that needs a look. The owner checks Instagram and says what happened:
 *  - mark_sent: it did go out (stops it from being counted as stuck)
 *  - cancel: don't send it
 * Retrying lives at /api/jobs/[id]/retry.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;
    const { id } = await ctx.params;
    const jobId = uuidOrNull(id, "id");
    if (!jobId) throw new InputError("Unknown job");
    const body = await readJson(req);
    let newStatus: string;
    let note: string;
    if (body.action === "mark_sent") {
      newStatus = "SENT";
      note = "Marked as sent by you";
    } else if (body.action === "cancel") {
      newStatus = "DEAD_LETTER";
      note = "Cancelled by you";
    } else {
      throw new InputError("action must be mark_sent or cancel");
    }
    const res = await query<OutboundJobRow>(
      `UPDATE outbound_jobs SET status = $3, last_error = $4,
         sent_at = CASE WHEN $3 = 'SENT' THEN COALESCE(sent_at, updated_at) END, updated_at = NOW()
       WHERE tenant_id = $1 AND id = $2 AND status IN ('NEEDS_REVIEW', 'FAILED', 'DEAD_LETTER', 'PENDING')
       RETURNING *`,
      [tenant.id, jobId, newStatus, note]
    );
    if (res.rows.length === 0) {
      return NextResponse.json({ ok: false, error: "This job can't be changed now" }, { status: 409 });
    }
    const job = res.rows[0]!;
    const commentId = (job.payload as { comment_id?: string } | null)?.comment_id;
    if (job.job_type === "PRIVATE_REPLY" && commentId) {
      await query(
        `UPDATE comments SET status = $3, reason = $4, updated_at = NOW() WHERE tenant_id = $1 AND comment_id = $2`,
        [tenant.id, commentId, newStatus === "SENT" ? "SENT" : "SKIPPED", note]
      );
    }
    return NextResponse.json({ ok: true, job });
  } catch (err) {
    return fail(err);
  }
}
