import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { TrackedMediaRow } from "@/db/types";
import { fail, requireTenant } from "@/lib/admin";
import { decryptToken } from "@/lib/crypto";
import { listRecentMedia } from "@/lib/meta-api";
import { markIfEnded } from "@/lib/tenant";
import { upsertMediaList } from "@/lib/poller";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Posts the owner can choose from. ?refresh=1 reads the latest 25 posts from Instagram first.
 * Each post carries how many comments came in and how many got a DM.
 */
export async function GET(req: NextRequest) {
  try {
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;
    let refreshError: string | null = null;
    if (req.nextUrl.searchParams.get("refresh") === "1") {
      try {
        const media = await listRecentMedia(tenant.ig_account_id, decryptToken(tenant.access_token_enc), 25);
        await upsertMediaList(tenant.id, media);
      } catch (err) {
        await markIfEnded(tenant, err);
        refreshError = err instanceof Error ? err.message : "Could not read posts from Instagram";
      }
    }
    const res = await query<TrackedMediaRow & { comments_seen: number; dms_sent: number }>(
      `SELECT m.*,
              COALESCE(c.seen, 0)::int AS comments_seen,
              COALESCE(c.sent, 0)::int AS dms_sent
       FROM tracked_media m
       LEFT JOIN (
         SELECT media_id, COUNT(*) AS seen, COUNT(*) FILTER (WHERE status = 'SENT') AS sent
         FROM comments WHERE tenant_id = $1 GROUP BY media_id
       ) c ON c.media_id = m.media_id
       WHERE m.tenant_id = $1
       ORDER BY m.posted_at DESC NULLS LAST, m.created_at DESC
       LIMIT 100`,
      [tenant.id]
    );
    return NextResponse.json({ ok: true, media: res.rows, refreshError });
  } catch (err) {
    return fail(err);
  }
}
