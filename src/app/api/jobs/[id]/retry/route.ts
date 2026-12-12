import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { OutboundJobRow } from "@/db/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const res = await query<OutboundJobRow>(
    `UPDATE outbound_jobs
     SET status = 'PENDING',
         scheduled_for = NOW(),
         last_error = NULL,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [id]
  );

  if (res.rows.length === 0) {
    return NextResponse.json({ error: "Job not found" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, job: res.rows[0] });
}
