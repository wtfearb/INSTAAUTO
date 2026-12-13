import { after, NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { TenantRow } from "@/db/types";
import { decryptToken, verifyCronAuth } from "@/lib/crypto";
import { ensureDefaultTenantSeeded, ingestCommentEvent } from "@/lib/ingestion";
import { fetchLatestMediaComments, MetaApiError } from "@/lib/meta-api";
import { drainOutboundJobs } from "@/lib/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  if (!verifyCronAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await ensureDefaultTenantSeeded();

  const tenantsRes = await query<TenantRow>(
    `SELECT * FROM tenants WHERE token_status = 'ACTIVE'`
  );

  const summary = {
    tenantsPolled: 0,
    commentsInspected: 0,
    enqueued: 0,
    duplicates: 0,
    errors: [] as Array<{ igAccountId: string; error: string }>,
  };

  for (const tenant of tenantsRes.rows) {
    summary.tenantsPolled += 1;
    let accessToken: string;
    try {
      accessToken = decryptToken(tenant.access_token_enc);
    } catch (err) {
      summary.errors.push({
        igAccountId: tenant.ig_account_id,
        error: err instanceof Error ? err.message : "Token decryption failed",
      });
      continue;
    }

    try {
      const mediaList = await fetchLatestMediaComments(
        tenant.ig_account_id,
        accessToken,
        3
      );

      for (const media of mediaList) {
        const comments = media.comments?.data ?? [];
        for (const comment of comments) {
          summary.commentsInspected += 1;
          const outcome = await ingestCommentEvent({
            igAccountId: tenant.ig_account_id,
            commentId: comment.id,
            mediaId: media.id,
            text: comment.text ?? "",
            commenterIgsid: comment.from?.id ?? null,
            commenterUsername:
              comment.from?.username ?? comment.username ?? null,
            eventType: "POLL_COMMENT",
            rawPayload: {
              source: "poll-comments",
              media_id: media.id,
              comment,
            },
          });

          if (outcome.status === "enqueued") {
            summary.enqueued += outcome.jobsCreated;
          } else if (outcome.status === "duplicate") {
            summary.duplicates += 1;
          }
        }
      }
    } catch (err) {
      if (err instanceof MetaApiError && err.code === 190) {
        await query(
          `UPDATE tenants SET token_status = 'EXPIRED', updated_at = NOW() WHERE id = $1`,
          [tenant.id]
        );
      }
      summary.errors.push({
        igAccountId: tenant.ig_account_id,
        error: err instanceof Error ? err.message : "Failed to poll comments",
      });
    }
  }

  if (summary.enqueued > 0) {
    after(async () => {
      try {
        await drainOutboundJobs();
      } catch (err) {
        console.error("after() drainOutboundJobs error:", err);
      }
    });
  }

  return NextResponse.json({ ok: true, summary });
}
