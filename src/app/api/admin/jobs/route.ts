import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { OutboundJobRow } from "@/db/types";
import { fail, requireTenant } from "@/lib/admin";
import { InputError, int } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUSES = ["PENDING", "PROCESSING", "SENT", "FAILED", "DEAD_LETTER", "NEEDS_REVIEW"];

/** Sending queue. ?status=NEEDS_REVIEW&limit=50 */
export async function GET(req: NextRequest) {
  try {
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;
    const status = req.nextUrl.searchParams.get("status");
    if (status && !STATUSES.includes(status)) throw new InputError("Unknown status");
    const limit = int(req.nextUrl.searchParams.get("limit"), "limit", 1, 200) ?? 50;
    const values: unknown[] = [tenant.id, limit];
    let filter = "";
    if (status) {
      values.push(status);
      filter = `AND status = $3`;
    }
    const res = await query<OutboundJobRow>(
      `SELECT * FROM outbound_jobs WHERE tenant_id = $1 ${filter} ORDER BY created_at DESC LIMIT $2`,
      values
    );
    return NextResponse.json({ ok: true, jobs: res.rows });
  } catch (err) {
    return fail(err);
  }
}
