import { after, NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { CommentRow, CommentStatus } from "@/db/types";
import { fail, readJson, requireTenant } from "@/lib/admin";
import { actOnComment, requireConnected, whyWaiting, type ActionResult } from "@/lib/comment-actions";
import { InputError, int, requireId, uuidOrNull } from "@/lib/validate";
import { sendDueMessages, sendWindow } from "@/lib/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUSES: CommentStatus[] = ["NEW", "AWAITING_APPROVAL", "QUEUED", "SENT", "SKIPPED", "FAILED"];

/** Comments inbox. Filters: ?status=AWAITING_APPROVAL&media_id=...&limit=50&before=<ISO time> */
export async function GET(req: NextRequest) {
  try {
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;
    const sp = req.nextUrl.searchParams;
    const status = sp.get("status");
    if (status && !STATUSES.includes(status as CommentStatus)) throw new InputError("Unknown status");
    const mediaId = sp.get("media_id");
    if (mediaId && !/^[A-Za-z0-9_]{1,64}$/.test(mediaId)) throw new InputError("Unknown post");
    const limit = int(sp.get("limit"), "limit", 1, 200) ?? 50;
    const before = sp.get("before");
    if (before && Number.isNaN(new Date(before).getTime())) throw new InputError("before must be a date");

    const where = ["c.tenant_id = $1"];
    const values: unknown[] = [tenant.id];
    if (status) {
      values.push(status);
      where.push(`c.status = $${values.length}`);
    }
    if (mediaId) {
      values.push(mediaId);
      where.push(`c.media_id = $${values.length}`);
    }
    if (before) {
      values.push(new Date(before).toISOString());
      where.push(`c.created_at < $${values.length}`);
    }
    values.push(limit);
    const res = await query<CommentRow & { rule_name: string | null; post_caption: string | null }>(
      `SELECT c.*, COALESCE(NULLIF(r.name, ''), r.trigger_keyword) AS rule_name, m.caption AS post_caption
       FROM comments c
       LEFT JOIN automation_rules r ON r.id = c.rule_id
       LEFT JOIN tracked_media m ON m.tenant_id = c.tenant_id AND m.media_id = c.media_id
       WHERE ${where.join(" AND ")}
       ORDER BY c.created_at DESC
       LIMIT $${values.length}`,
      values
    );
    const counts = await query<{ status: CommentStatus; n: number }>(
      `SELECT status, COUNT(*)::int AS n FROM comments WHERE tenant_id = $1 GROUP BY status`,
      [tenant.id]
    );
    return NextResponse.json({
      ok: true,
      comments: res.rows,
      counts: Object.fromEntries(counts.rows.map((r) => [r.status, r.n])),
    });
  } catch (err) {
    return fail(err);
  }
}

/** Bulk approve or skip: { action: "approve" | "skip", ids: [...], rule_id?: campaign to send } */
export async function POST(req: NextRequest) {
  const deadline = sendWindow();
  try {
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;
    const body = await readJson(req);
    const action = body.action;
    if (action !== "approve" && action !== "skip") throw new InputError("action must be approve or skip");
    if (!Array.isArray(body.ids) || body.ids.length === 0) throw new InputError("Choose at least one comment");
    if (body.ids.length > 100) throw new InputError("At most 100 comments at a time");
    const ids = body.ids.map(requireId);
    const ruleId = uuidOrNull(body.rule_id, "rule_id");

    const disconnected = action === "approve" ? requireConnected(tenant) : null;
    if (disconnected) return disconnected;

    const results: ActionResult[] = [];
    for (const id of ids) {
      results.push(await actOnComment(tenant, id, action, ruleId));
    }
    let waiting: string | null = null;
    if (action === "approve" && results.some((r) => r.ok)) {
      waiting = await whyWaiting(tenant);
      after(async () => {
        try {
          await sendDueMessages(deadline);
        } catch (err) {
          console.error("after() sendDueMessages error:", err);
        }
      });
    }
    return NextResponse.json({
      ok: true,
      done: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
      waiting,
    });
  } catch (err) {
    return fail(err);
  }
}
