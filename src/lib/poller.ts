import { query } from "@/db/client";
import type { AutomationRuleRow, TenantRow, TrackedMediaRow } from "@/db/types";
import { decryptToken } from "@/lib/crypto";
import { ingestCommentEvent } from "@/lib/ingestion";
import { fetchMediaComments, listRecentMedia, MetaApiError, type MediaSummary, type PolledComment } from "@/lib/meta-api";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
/** Re-read all of a post's comments this often, even if its comment count looks unchanged. */
const FORCE_REFRESH_MS = 30 * 60 * 1000;
/**
 * A deleted comment and a new one cancel out in the count. So posts with a live campaign get their
 * newest comments looked at anyway: this many posts a check, taking turns, to limit calls to Meta.
 */
const UNCHANGED_PER_CHECK = 5;
/** When a campaign covers "all posts", this many of the newest posts are watched. */
const ALL_POSTS_WINDOW = 5;

export interface PollSummary {
  mediaListed: number;
  mediaPolled: number;
  commentsInspected: number;
  enqueued: number;
  duplicates: number;
  errors: string[];
}

export async function upsertMediaList(tenantId: string, media: MediaSummary[]): Promise<void> {
  for (const m of media) {
    await query(
      `INSERT INTO tracked_media (tenant_id, media_id, caption, permalink, thumbnail_url, media_type, posted_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (tenant_id, media_id) DO UPDATE SET
         caption = EXCLUDED.caption, permalink = EXCLUDED.permalink,
         thumbnail_url = EXCLUDED.thumbnail_url, media_type = EXCLUDED.media_type,
         posted_at = EXCLUDED.posted_at, updated_at = NOW()`,
      [
        tenantId,
        m.id,
        m.caption ?? null,
        m.permalink ?? null,
        m.thumbnail_url ?? m.media_url ?? null,
        m.media_product_type ?? m.media_type ?? null,
        m.timestamp ?? null,
      ]
    );
  }
}

/** Expired connection or too many calls: asking again in another way won't help. */
const NO_SECOND_TRY = new Set([4, 17, 32, 190, 368, 613, 80002]);

/** Comments with who replied to them. Knowing the replies is extra: without them, plain comments still count. */
async function readComments(mediaId: string, token: string, maxPages = 20): Promise<PolledComment[]> {
  try {
    return await fetchMediaComments(mediaId, token, maxPages, true);
  } catch (err) {
    if (err instanceof MetaApiError && NO_SECOND_TRY.has(err.code ?? 0)) throw err;
    return fetchMediaComments(mediaId, token, maxPages);
  }
}

/** The newest comments (Meta lists them first), without the ones we already have. */
async function readNewComments(tenantId: string, mediaId: string, token: string): Promise<PolledComment[]> {
  const comments = await readComments(mediaId, token, 1);
  const known = await query<{ comment_id: string }>(
    `SELECT comment_id FROM comments WHERE tenant_id = $1 AND comment_id = ANY($2::text[])`,
    [tenantId, comments.map((c) => c.id)]
  );
  const ids = new Set(known.rows.map((k) => k.comment_id));
  return comments.filter((c) => !ids.has(c.id));
}

/**
 * Polls the posts the admin chose, plus any post a live campaign names. This is the
 * guaranteed path: Meta's docs say comment webhooks need Advanced Access, which a
 * per-client app on Standard Access may not have, so webhooks are treated as a speed-up only.
 */
export async function pollTenant(tenant: TenantRow): Promise<PollSummary> {
  const summary: PollSummary = {
    mediaListed: 0,
    mediaPolled: 0,
    commentsInspected: 0,
    enqueued: 0,
    duplicates: 0,
    errors: [],
  };
  const token = decryptToken(tenant.access_token_enc);

  const recent = await listRecentMedia(tenant.ig_account_id, token, 25);
  summary.mediaListed = recent.length;
  await upsertMediaList(tenant.id, recent);

  const rules = (
    await query<AutomationRuleRow>(
      `SELECT * FROM automation_rules WHERE tenant_id = $1 AND is_active = TRUE`,
      [tenant.id]
    )
  ).rows;
  const tracked = (
    await query<TrackedMediaRow>(`SELECT * FROM tracked_media WHERE tenant_id = $1`, [tenant.id])
  ).rows;
  const trackedById = new Map(tracked.map((t) => [t.media_id, t]));

  const want = new Set<string>();
  for (const t of tracked) if (t.is_selected) want.add(t.media_id);
  const withCampaign = new Set<string>();
  let coversAllPosts = false;
  for (const r of rules) {
    const m = r.media_id?.trim() ?? "";
    if (m && m !== "*") withCampaign.add(m);
    else coversAllPosts = true;
  }
  if (coversAllPosts) {
    for (const m of recent.slice(0, ALL_POSTS_WINDOW)) withCampaign.add(m.id);
  }
  for (const m of withCampaign) want.add(m);

  const countById = new Map(recent.map((m) => [m.id, m.comments_count]));
  const now = Date.now();

  const unchanged = new Set(
    [...want].filter((id) => {
      const t = trackedById.get(id);
      const fresh = t?.last_polled_at && now - new Date(t.last_polled_at).getTime() < FORCE_REFRESH_MS;
      return fresh && countById.has(id) && t.last_comments_count === countById.get(id);
    })
  );
  const waiting = [...unchanged].filter((id) => withCampaign.has(id) && countById.get(id) !== 0).sort();
  const first = (Math.floor(now / 60_000) * UNCHANGED_PER_CHECK) % Math.max(waiting.length, 1);
  const lookAnyway = new Set([...waiting.slice(first), ...waiting.slice(0, first)].slice(0, UNCHANGED_PER_CHECK));

  for (const mediaId of want) {
    const count = countById.get(mediaId);
    const quickLook = unchanged.has(mediaId);
    if (quickLook && !lookAnyway.has(mediaId)) continue;
    try {
      const comments = quickLook ? await readNewComments(tenant.id, mediaId, token) : await readComments(mediaId, token);
      summary.mediaPolled += 1;
      let failed = 0;
      for (const c of comments) {
        const ts = c.timestamp ? new Date(c.timestamp).getTime() : now;
        if (now - ts > SEVEN_DAYS_MS) continue; // too old to DM; don't fill the inbox with it
        summary.commentsInspected += 1;
        try {
          const outcome = await ingestCommentEvent({
            igAccountId: tenant.ig_account_id,
            commentId: c.id,
            mediaId,
            text: c.text ?? "",
            commenterIgsid: c.from?.id ?? null,
            commenterUsername: c.from?.username ?? c.username ?? null,
            commentedAt: c.timestamp ?? null,
            eventType: "POLL_COMMENT",
            answeredByShop: c.replies?.data?.some((r) => r.from?.id === tenant.ig_account_id) ?? false,
            rawPayload: { source: "poll", media_id: mediaId, comment: c },
          });
          if (outcome.status === "enqueued") summary.enqueued += outcome.jobsCreated;
          if (outcome.status === "duplicate") summary.duplicates += 1;
        } catch (err) {
          failed += 1;
          summary.errors.push(`${mediaId}, comment ${c.id}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      // Not marked as read: after a failure the next check tries again, and a quick look isn't a full read.
      if (failed > 0 || quickLook) continue;
      await query(
        `UPDATE tracked_media SET last_comments_count = $3, last_polled_at = NOW(), updated_at = NOW()
         WHERE tenant_id = $1 AND media_id = $2`,
        [tenant.id, mediaId, count ?? null]
      );
    } catch (err) {
      if (err instanceof MetaApiError && err.code === 190) throw err; // the caller marks it
      summary.errors.push(`${mediaId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return summary;
}
