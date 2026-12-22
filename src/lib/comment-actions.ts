import { NextResponse } from "next/server";
import { withTransaction } from "@/db/client";
import type { AutomationRuleRow, CommentRow, TenantRow } from "@/db/types";
import { enqueueFirstDm } from "@/lib/ingestion";
import { queueStatus, queueWarning } from "@/lib/limits";
import { getSettings } from "@/lib/tenant";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export type CommentAction = "approve" | "skip";

export interface ActionResult {
  id: string;
  ok: boolean;
  status?: string;
  error?: string;
}

/** Refuses to queue DMs that would only fail: every send needs a working Instagram connection. */
export function requireConnected(tenant: TenantRow): NextResponse | null {
  if (tenant.token_status === "ACTIVE") return null;
  return NextResponse.json({ ok: false, error: "Instagram is disconnected. Reconnect it in Settings, then send again." }, { status: 409 });
}

/** Why DMs queued now don't go out right away, or null when they do. */
export async function whyWaiting(tenant: TenantRow): Promise<string | null> {
  if ((await getSettings(tenant.id)).paused) return "Sending is paused in Settings, so it waits until you turn that off.";
  return queueWarning(await queueStatus(tenant.id));
}

/**
 * Approve (send the campaign's first DM) or skip one comment from the inbox.
 * Approving works for comments waiting for approval or skipped earlier, within Instagram's
 * 7-day private-reply limit. A comment that was already queued or sent is never sent again.
 */
export async function actOnComment(
  tenant: TenantRow,
  commentRowId: string,
  action: CommentAction,
  ruleIdOverride: string | null
): Promise<ActionResult> {
  return withTransaction(async (client) => {
    const comment = (
      await client.query<CommentRow>(
        `SELECT * FROM comments WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenant.id, commentRowId]
      )
    ).rows[0];
    if (!comment) return { id: commentRowId, ok: false, error: "Comment not found" };

    if (action === "skip") {
      if (!["NEW", "AWAITING_APPROVAL"].includes(comment.status)) {
        return { id: commentRowId, ok: false, status: comment.status, error: `Already ${comment.status.toLowerCase()}` };
      }
      await client.query(
        `UPDATE comments SET status = 'SKIPPED', reason = 'Skipped by you', updated_at = NOW() WHERE id = $1`,
        [comment.id]
      );
      return { id: commentRowId, ok: true, status: "SKIPPED" };
    }

    if (!["NEW", "AWAITING_APPROVAL", "SKIPPED"].includes(comment.status)) {
      return { id: commentRowId, ok: false, status: comment.status, error: `Already ${comment.status.toLowerCase()}` };
    }
    const commentedAt = comment.commented_at ? new Date(comment.commented_at).getTime() : Date.now();
    if (Date.now() - commentedAt > SEVEN_DAYS_MS) {
      return {
        id: commentRowId,
        ok: false,
        status: comment.status,
        error: "Older than 7 days, so Instagram no longer allows a DM reply to it",
      };
    }
    const ruleId = ruleIdOverride ?? comment.rule_id;
    if (!ruleId) {
      return { id: commentRowId, ok: false, status: comment.status, error: "Choose which campaign to send" };
    }
    const rule = (
      await client.query<AutomationRuleRow>(
        `SELECT * FROM automation_rules WHERE tenant_id = $1 AND id = $2`,
        [tenant.id, ruleId]
      )
    ).rows[0];
    if (!rule) return { id: commentRowId, ok: false, status: comment.status, error: "Campaign not found" };

    const settings = await getSettings(tenant.id, client);
    await enqueueFirstDm(
      client,
      tenant,
      {
        commentId: comment.comment_id,
        mediaId: comment.media_id,
        igsid: comment.igsid,
        username: comment.username,
      },
      rule,
      { publicReply: settings.public_reply_enabled }
    );
    return { id: commentRowId, ok: true, status: "QUEUED" };
  });
}
