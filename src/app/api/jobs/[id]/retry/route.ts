import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { OutboundJobRow } from "@/db/types";
import { errorResponse, requireId } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Bug fix: retry is refused for jobs that already went out (it used to repost public replies). */
export async function POST(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  let id: string;
  try {
    id = requireId((await context.params).id);
  } catch (err) {
    const { status, body } = errorResponse(err);
    return NextResponse.json(body, { status });
  }
  const res = await query<OutboundJobRow>(
    `UPDATE outbound_jobs
     SET status = 'PENDING', scheduled_for = NOW(), attempts = 0, last_error = NULL, updated_at = NOW()
     WHERE id = $1 AND status IN ('FAILED', 'DEAD_LETTER', 'NEEDS_REVIEW')
     RETURNING *`,
    [id]
  );
  if (res.rows.length === 0) {
    const exists = await query<{ status: string }>(`SELECT status FROM outbound_jobs WHERE id = $1`, [id]);
    if (exists.rows.length === 0) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }
    return NextResponse.json(
      { error: `Only failed jobs can be retried; this one is ${exists.rows[0]!.status}` },
      { status: 409 }
    );
  }
  return NextResponse.json({ ok: true, job: res.rows[0] });
}
