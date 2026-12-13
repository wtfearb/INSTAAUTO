import { query, withTransaction } from "@/db/client";
import type { AutomationRuleRow, TenantRow } from "@/db/types";
import { encryptToken } from "@/lib/crypto";
import { evaluateRules } from "@/lib/rule-engine";

export interface CommentIngestionInput {
  igAccountId: string;
  commentId: string;
  mediaId: string | null;
  text: string;
  commenterIgsid: string | null;
  commenterUsername: string | null;
  eventType: "COMMENT" | "POLL_COMMENT";
  rawPayload: Record<string, unknown>;
}

export interface MessageIngestionInput {
  igAccountId: string;
  messageId: string;
  senderIgsid: string;
  text: string;
  isEcho: boolean;
  isQuickReply: boolean;
  rawPayload: Record<string, unknown>;
}

export interface IngestionOutcome {
  status:
    | "enqueued"
    | "duplicate"
    | "no_rule_matched"
    | "ignored_self"
    | "ignored_echo"
    | "ignored_unknown_tenant";
  jobsCreated: number;
}

export async function ensureDefaultTenantSeeded(): Promise<void> {
  const igAccountId = process.env.IG_ACCOUNT_ID?.trim();
  const accessToken = process.env.META_ACCESS_TOKEN?.trim();
  if (!igAccountId || !accessToken) {
    return;
  }

  const existing = await query<{ id: string }>(
    `SELECT id FROM tenants WHERE ig_account_id = $1 LIMIT 1`,
    [igAccountId]
  );

  if (existing.rows.length > 0) {
    return;
  }

  const encrypted = encryptToken(accessToken);
  await query(
    `INSERT INTO tenants (ig_account_id, ig_username, access_token_enc, token_status, rate_limit_per_min)
     VALUES ($1, $2, $3, 'ACTIVE', 12)
     ON CONFLICT (ig_account_id) DO NOTHING`,
    [igAccountId, process.env.IG_USERNAME?.trim() || "default_ig_account", encrypted]
  );
}

export async function ingestCommentEvent(
  input: CommentIngestionInput
): Promise<IngestionOutcome> {
  if (input.commenterIgsid && input.commenterIgsid === input.igAccountId) {
    return { status: "ignored_self", jobsCreated: 0 };
  }

  return withTransaction(async (client) => {
    const tenantRes = await client.query<TenantRow>(
      `SELECT * FROM tenants WHERE ig_account_id = $1 LIMIT 1`,
      [input.igAccountId]
    );
    const tenant = tenantRes.rows[0];
    if (!tenant) {
      return { status: "ignored_unknown_tenant", jobsCreated: 0 };
    }

    if (
      input.commenterUsername &&
      tenant.ig_username &&
      input.commenterUsername.toLowerCase() === tenant.ig_username.toLowerCase()
    ) {
      return { status: "ignored_self", jobsCreated: 0 };
    }

    const eventRes = await client.query<{ id: string }>(
      `INSERT INTO webhook_events (tenant_id, event_id, event_type, payload)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING id`,
      [
        tenant.id,
        input.commentId,
        input.eventType,
        JSON.stringify(input.rawPayload),
      ]
    );

    if (eventRes.rows.length === 0) {
      return { status: "duplicate", jobsCreated: 0 };
    }

    const rulesRes = await client.query<AutomationRuleRow>(
      `SELECT * FROM automation_rules
       WHERE tenant_id = $1 AND is_active = TRUE`,
      [tenant.id]
    );

    const match = evaluateRules(rulesRes.rows, {
      text: input.text,
      mediaId: input.mediaId,
    });

    if (!match) {
      return { status: "no_rule_matched", jobsCreated: 0 };
    }

    if (input.commenterIgsid) {
      await client.query(
        `INSERT INTO conversations (tenant_id, igsid, ig_username, fsm_state, window_expires_at)
         VALUES ($1, $2, $3, 'AWAITING_REPLY', NOW() + INTERVAL '24 hours')
         ON CONFLICT (tenant_id, igsid) DO UPDATE SET
           ig_username = COALESCE(EXCLUDED.ig_username, conversations.ig_username),
           fsm_state = CASE
             WHEN conversations.fsm_state = 'WINDOW_CLOSED' THEN 'AWAITING_REPLY'
             ELSE conversations.fsm_state
           END,
           window_expires_at = GREATEST(
             COALESCE(conversations.window_expires_at, NOW()),
             NOW() + INTERVAL '24 hours'
           ),
           updated_at = NOW()`,
        [tenant.id, input.commenterIgsid, input.commenterUsername]
      );
    }

    let jobsCreated = 0;

    await client.query(
      `INSERT INTO outbound_jobs (tenant_id, event_id, job_type, recipient_ref, payload, status, scheduled_for)
       VALUES ($1, $2, 'PRIVATE_REPLY', $3, $4::jsonb, 'PENDING', NOW())`,
      [
        tenant.id,
        input.commentId,
        input.commentId,
        JSON.stringify({
          text: match.rule.dm_text,
          quick_reply_label: match.rule.quick_reply_label,
          comment_id: input.commentId,
          igsid: input.commenterIgsid,
          rule_id: match.rule.id,
          media_id: input.mediaId,
        }),
      ]
    );
    jobsCreated += 1;

    if (match.publicReplyText) {
      await client.query(
        `INSERT INTO outbound_jobs (tenant_id, event_id, job_type, recipient_ref, payload, status, scheduled_for)
         VALUES ($1, $2, 'PUBLIC_COMMENT_REPLY', $3, $4::jsonb, 'PENDING', NOW())`,
        [
          tenant.id,
          input.commentId,
          input.commentId,
          JSON.stringify({
            text: match.publicReplyText,
            comment_id: input.commentId,
            rule_id: match.rule.id,
            media_id: input.mediaId,
          }),
        ]
      );
      jobsCreated += 1;
    }

    return { status: "enqueued", jobsCreated };
  });
}

export async function ingestMessageEvent(
  input: MessageIngestionInput
): Promise<IngestionOutcome> {
  if (input.isEcho || input.senderIgsid === input.igAccountId) {
    return { status: "ignored_echo", jobsCreated: 0 };
  }

  return withTransaction(async (client) => {
    const tenantRes = await client.query<TenantRow>(
      `SELECT * FROM tenants WHERE ig_account_id = $1 LIMIT 1`,
      [input.igAccountId]
    );
    const tenant = tenantRes.rows[0];
    if (!tenant) {
      return { status: "ignored_unknown_tenant", jobsCreated: 0 };
    }

    const eventRes = await client.query<{ id: string }>(
      `INSERT INTO webhook_events (tenant_id, event_id, event_type, payload)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING id`,
      [
        tenant.id,
        input.messageId,
        input.isQuickReply ? "POSTBACK" : "MESSAGE",
        JSON.stringify(input.rawPayload),
      ]
    );

    if (eventRes.rows.length === 0) {
      return { status: "duplicate", jobsCreated: 0 };
    }

    const nextState = input.isQuickReply ? "LEAD_CAPTURED" : "AWAITING_REPLY";
    await client.query(
      `INSERT INTO conversations (tenant_id, igsid, fsm_state, window_expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '24 hours')
       ON CONFLICT (tenant_id, igsid) DO UPDATE SET
         fsm_state = $3,
         window_expires_at = NOW() + INTERVAL '24 hours',
         updated_at = NOW()`,
      [tenant.id, input.senderIgsid, nextState]
    );

    const rulesRes = await client.query<AutomationRuleRow>(
      `SELECT * FROM automation_rules
       WHERE tenant_id = $1
         AND is_active = TRUE
         AND (media_id IS NULL OR media_id = '' OR media_id = '*')`,
      [tenant.id]
    );

    const match = evaluateRules(rulesRes.rows, {
      text: input.text,
      mediaId: null,
    });

    if (!match) {
      return { status: "no_rule_matched", jobsCreated: 0 };
    }

    await client.query(
      `INSERT INTO outbound_jobs (tenant_id, event_id, job_type, recipient_ref, payload, status, scheduled_for)
       VALUES ($1, $2, 'DM_REPLY', $3, $4::jsonb, 'PENDING', NOW())`,
      [
        tenant.id,
        input.messageId,
        input.senderIgsid,
        JSON.stringify({
          text: match.rule.dm_text,
          quick_reply_label: match.rule.quick_reply_label,
          igsid: input.senderIgsid,
          rule_id: match.rule.id,
        }),
      ]
    );

    return { status: "enqueued", jobsCreated: 1 };
  });
}
