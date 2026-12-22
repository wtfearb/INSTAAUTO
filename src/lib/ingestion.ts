import type { PoolClient } from "pg";
import { withTransaction } from "@/db/client";
import type {
  AutomationRuleRow,
  CommentStatus,
  ConversationRow,
  TenantRow,
} from "@/db/types";
import { createRuleLink, createTrackedLink, linkUrl, logFunnelEvent, renderMessage } from "@/lib/funnel";
import { QUICK_REPLY_TITLE_MAX } from "@/lib/meta-api";
import { buildStepMessages, describeMessage, parseStepPayload, stepForTapText, type OutgoingMessage } from "@/lib/flow";
import { randomUUID } from "node:crypto";
import { evaluateRules, pickPublicReplyVariant } from "@/lib/rule-engine";
import { getSettings, isAllowedAccount } from "@/lib/tenant";
import { UUID } from "@/lib/validate";

export { ensureDefaultTenantSeeded } from "@/lib/tenant";

/** Meta only allows a private reply to a comment within 7 days of it being posted. */
const PRIVATE_REPLY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Why a second comment is skipped. sendForNewerComment looks for these. */
const ALREADY_HAS_CAMPAIGN = "This person already has this campaign (sent or waiting)";

/** Words that count as "yes, send it" after the first DM (English + common Hinglish). */
const YES_WORDS = new Set([
  "yes", "y", "yes please", "yess", "yep", "yeah", "ok", "okay", "send", "send it",
  "link", "haan", "ha", "han", "haa", "ji", "haan ji", "please", "pls", "plz", "interested",
]);

export interface CommentIngestionInput {
  igAccountId: string;
  commentId: string;
  mediaId: string | null;
  text: string;
  commenterIgsid: string | null;
  commenterUsername: string | null;
  commentedAt?: string | null;
  eventType: "COMMENT" | "POLL_COMMENT";
  /** The shop's own account has already replied under this comment. */
  answeredByShop?: boolean;
  rawPayload: Record<string, unknown>;
}

export interface MessageIngestionInput {
  igAccountId: string;
  messageId: string;
  senderIgsid: string;
  text: string;
  isEcho: boolean;
  isQuickReply: boolean;
  quickReplyPayload?: string | null;
  rawPayload: Record<string, unknown>;
  /**
   * From the inbox reader: only answer taps (flow buttons, quick replies, a yes to a follow-up)
   * in chats we started. Keyword campaigns never answer a DM found this way.
   */
  tapsOnly?: boolean;
}

export interface IngestionOutcome {
  status:
    | "enqueued"
    | "awaiting_approval"
    | "skipped"
    | "duplicate"
    | "no_rule_matched"
    | "ignored_self"
    | "ignored_echo"
    | "ignored_unknown_tenant";
  jobsCreated: number;
  reason?: string;
}

function isRuleLive(rule: AutomationRuleRow, now = Date.now()): boolean {
  if (!rule.is_active) return false;
  if (rule.starts_at && new Date(rule.starts_at).getTime() > now) return false;
  if (rule.ends_at && new Date(rule.ends_at).getTime() < now) return false;
  return true;
}

async function setCommentStatus(
  client: PoolClient,
  tenantId: string,
  commentId: string,
  status: CommentStatus,
  ruleId: string | null,
  reason: string | null
): Promise<void> {
  await client.query(
    `UPDATE comments SET status = $3, rule_id = COALESCE($4, rule_id), reason = $5, updated_at = NOW()
     WHERE tenant_id = $1 AND comment_id = $2`,
    [tenantId, commentId, status, ruleId, reason]
  );
}

/**
 * Builds one flow step for a person, making a tracked link for every link button (the
 * campaign's own link once, plus one per custom website).
 */
async function buildFlowStep(
  client: PoolClient,
  tenantId: string,
  rule: AutomationRuleRow,
  stepId: string,
  who: { commentId: string | null; igsid: string | null; username: string | null }
): Promise<{ messages: OutgoingMessage[]; firstToken: string | null }> {
  let firstToken: string | null = null;
  const messages = await buildStepMessages(rule.flow!, stepId, {
    ruleId: rule.id,
    username: who.username,
    makeLink: async (url) => {
      const token = url
        ? await createTrackedLink(
            {
              tenantId,
              productId: null,
              destinationUrl: url,
              ruleId: rule.id,
              commentId: who.commentId,
              igsid: who.igsid,
              username: who.username,
            },
            client
          )
        : await createRuleLink(rule, { tenantId, ...who }, client);
      if (!token) return null;
      firstToken ??= token;
      return linkUrl(token);
    },
  });
  return { messages, firstToken };
}

/**
 * Queues every message of a flow step as DMs, in order, spaced by the step's pauses. The
 * person has just written or tapped, so the 24-hour window is open.
 */
async function enqueueFlowStep(
  client: PoolClient,
  tenant: TenantRow,
  rule: AutomationRuleRow,
  stepId: string,
  igsid: string,
  username: string | null,
  eventId: string
): Promise<number> {
  const built = await buildFlowStep(client, tenant.id, rule, stepId, { commentId: null, igsid, username });
  const group = randomUUID();
  let seq = 0;
  for (const m of built.messages) {
    await client.query(
      `INSERT INTO outbound_jobs (tenant_id, event_id, job_type, recipient_ref, payload, status, scheduled_for)
       VALUES ($1, $2, 'DM_REPLY', $3, $4::jsonb, 'PENDING',
               NOW() + make_interval(secs => $5::double precision))`,
      [
        tenant.id,
        eventId,
        igsid,
        JSON.stringify({
          text: describeMessage(m.message),
          message: m.message,
          igsid,
          rule_id: rule.id,
          link_token: built.firstToken,
          kind: "FLOW_STEP",
          step_id: stepId,
          group,
          seq,
        }),
        // A millisecond apart keeps the order even when pauses are equal.
        m.delaySeconds + seq / 1000,
      ]
    );
    seq += 1;
  }
  await client.query(
    `UPDATE conversations SET last_rule_id = $3, last_step_id = $4,
       last_link_token = COALESCE($5, last_link_token), updated_at = NOW()
     WHERE tenant_id = $1 AND igsid = $2`,
    [tenant.id, igsid, rule.id, stepId, built.firstToken]
  );
  return seq;
}

/**
 * Queues the first DM (a private reply to the comment) for one comment + campaign.
 * The tracked product link goes IN this first message: Meta allows only one private reply
 * per comment, and inbound DM webhooks may not arrive without Advanced Access, so the funnel
 * must not depend on the person replying.
 */
export async function enqueueFirstDm(
  client: PoolClient,
  tenant: TenantRow,
  comment: {
    commentId: string;
    mediaId: string | null;
    igsid: string | null;
    username: string | null;
  },
  rule: AutomationRuleRow,
  opts: { publicReply: boolean }
): Promise<number> {
  let linkToken: string | null;
  let firstPayload: Record<string, unknown>;
  if (rule.flow) {
    // Conversation flow: the first step is a single message (checked when saved).
    const built = await buildFlowStep(client, tenant.id, rule, rule.flow.start, {
      commentId: comment.commentId,
      igsid: comment.igsid,
      username: comment.username,
    });
    const first = built.messages[0];
    if (!first) throw new Error(`Campaign ${rule.id} first step has no message`);
    linkToken = built.firstToken;
    firstPayload = {
      text: describeMessage(first.message),
      message: first.message,
      step_id: rule.flow.start,
    };
  } else {
    linkToken = await createRuleLink(
      rule,
      { tenantId: tenant.id, commentId: comment.commentId, igsid: comment.igsid, username: comment.username },
      client
    );
    const text = renderMessage(
      rule.dm_text,
      { link: linkToken ? linkUrl(linkToken) : null, username: comment.username },
      true
    );
    const hasFollowup = Boolean(rule.followup_text?.trim());
    firstPayload = {
      text,
      quick_reply_label: hasFollowup ? rule.quick_reply_label : null,
      quick_reply_payload: `RULE:${rule.id}`,
    };
  }

  await client.query(
    `INSERT INTO outbound_jobs (tenant_id, event_id, job_type, recipient_ref, payload, status, scheduled_for)
     VALUES ($1, $2, 'PRIVATE_REPLY', $3, $4::jsonb, 'PENDING', NOW())`,
    [
      tenant.id,
      comment.commentId,
      comment.commentId,
      JSON.stringify({
        ...firstPayload,
        comment_id: comment.commentId,
        igsid: comment.igsid,
        rule_id: rule.id,
        media_id: comment.mediaId,
        link_token: linkToken,
        kind: "FIRST_DM",
      }),
    ]
  );
  let jobs = 1;

  if (comment.igsid) {
    // A comment does NOT open the 24h messaging window; only the person messaging us does.
    await client.query(
      `INSERT INTO conversations (tenant_id, igsid, ig_username, fsm_state, last_rule_id, last_link_token, last_step_id)
       VALUES ($1, $2, $3, 'AWAITING_REPLY', $4, $5, $6)
       ON CONFLICT (tenant_id, igsid) DO UPDATE SET
         ig_username = COALESCE(EXCLUDED.ig_username, conversations.ig_username),
         fsm_state = CASE WHEN conversations.fsm_state = 'LEAD_CAPTURED'
                          THEN conversations.fsm_state ELSE 'AWAITING_REPLY' END,
         last_rule_id = EXCLUDED.last_rule_id,
         last_link_token = COALESCE(EXCLUDED.last_link_token, conversations.last_link_token),
         last_step_id = EXCLUDED.last_step_id,
         updated_at = NOW()`,
      [tenant.id, comment.igsid, comment.username, rule.id, linkToken, rule.flow ? rule.flow.start : null]
    );
  }

  const publicText = opts.publicReply ? pickPublicReplyVariant(rule.public_reply_variants) : null;
  if (publicText) {
    await client.query(
      `INSERT INTO outbound_jobs (tenant_id, event_id, job_type, recipient_ref, payload, status, scheduled_for)
       VALUES ($1, $2, 'PUBLIC_COMMENT_REPLY', $3, $4::jsonb, 'PENDING', NOW())`,
      [
        tenant.id,
        comment.commentId,
        comment.commentId,
        JSON.stringify({
          text: publicText,
          comment_id: comment.commentId,
          rule_id: rule.id,
          media_id: comment.mediaId,
        }),
      ]
    );
    jobs += 1;
  }

  await setCommentStatus(client, tenant.id, comment.commentId, "QUEUED", rule.id, null);
  return jobs;
}

/**
 * The DM to a comment was refused for good, often because the person deleted the comment. If they
 * wrote another one meanwhile, it was skipped as "already has this campaign", so they would get
 * nothing. Queues the DM for their newest such comment instead.
 */
export async function sendForNewerComment(tenant: TenantRow, igsid: string, ruleId: string): Promise<void> {
  await withTransaction(async (client) => {
    await lockPersonForRule(client, igsid, ruleId);
    if (await alreadyGotCampaign(client, tenant.id, igsid, ruleId, null)) return;
    const rule = (
      await client.query<AutomationRuleRow>(`SELECT * FROM automation_rules WHERE id = $1 AND tenant_id = $2`, [ruleId, tenant.id])
    ).rows[0];
    if (!rule || !isRuleLive(rule) || !rule.auto_send) return;
    const next = (
      await client.query<{ comment_id: string; media_id: string | null; username: string | null }>(
        `SELECT comment_id, media_id, username FROM comments
         WHERE tenant_id = $1 AND igsid = $2 AND rule_id = $3 AND status = 'SKIPPED' AND reason = $4
           AND commented_at > NOW() - make_interval(secs => $5)
         ORDER BY commented_at DESC, created_at DESC LIMIT 1`,
        [tenant.id, igsid, ruleId, ALREADY_HAS_CAMPAIGN, PRIVATE_REPLY_MAX_AGE_MS / 1000]
      )
    ).rows[0];
    if (!next) return;
    const settings = await getSettings(tenant.id, client);
    await enqueueFirstDm(
      client,
      tenant,
      { commentId: next.comment_id, mediaId: next.media_id, igsid, username: next.username },
      rule,
      { publicReply: settings.public_reply_enabled }
    );
  });
}

export async function ingestCommentEvent(input: CommentIngestionInput): Promise<IngestionOutcome> {
  if (input.commenterIgsid && input.commenterIgsid === input.igAccountId) {
    return { status: "ignored_self", jobsCreated: 0 };
  }
  if (!isAllowedAccount(input.igAccountId)) {
    return { status: "ignored_unknown_tenant", jobsCreated: 0 };
  }

  return withTransaction(async (client) => {
    const tenant = (
      await client.query<TenantRow>(`SELECT * FROM tenants WHERE ig_account_id = $1 LIMIT 1`, [
        input.igAccountId,
      ])
    ).rows[0];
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

    // Webhook and poller both land here; the comment id makes the second one a no-op.
    const eventRes = await client.query<{ id: string }>(
      `INSERT INTO webhook_events (tenant_id, event_id, event_type, payload)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING id`,
      [tenant.id, input.commentId, input.eventType, JSON.stringify(input.rawPayload)]
    );
    if (eventRes.rows.length === 0) {
      return { status: "duplicate", jobsCreated: 0 };
    }

    await client.query(
      `INSERT INTO comments (tenant_id, comment_id, media_id, igsid, username, text, commented_at, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (tenant_id, comment_id) DO NOTHING`,
      [
        tenant.id,
        input.commentId,
        input.mediaId,
        input.commenterIgsid,
        input.commenterUsername,
        input.text,
        input.commentedAt ?? new Date().toISOString(),
        input.eventType === "POLL_COMMENT" ? "POLL" : "WEBHOOK",
      ]
    );
    await logFunnelEvent({ tenantId: tenant.id, kind: "COMMENT" }, client);

    const rules = (
      await client.query<AutomationRuleRow>(
        `SELECT * FROM automation_rules WHERE tenant_id = $1 AND is_active = TRUE`,
        [tenant.id]
      )
    ).rows.filter((r) => isRuleLive(r));

    const match = evaluateRules(rules, { text: input.text, mediaId: input.mediaId, allowPhrases: true });
    if (!match) {
      await setCommentStatus(client, tenant.id, input.commentId, "SKIPPED", null, "No campaign matched");
      return { status: "no_rule_matched", jobsCreated: 0 };
    }
    const rule = match.rule;

    if (input.answeredByShop) {
      const reason = "Already answered by you";
      await setCommentStatus(client, tenant.id, input.commentId, "SKIPPED", rule.id, reason);
      return { status: "skipped", jobsCreated: 0, reason };
    }

    if (input.commentedAt) {
      const age = Date.now() - new Date(input.commentedAt).getTime();
      if (Number.isFinite(age) && age > PRIVATE_REPLY_MAX_AGE_MS) {
        const reason = "Older than 7 days, Instagram no longer allows a DM reply";
        await setCommentStatus(client, tenant.id, input.commentId, "SKIPPED", rule.id, reason);
        return { status: "skipped", jobsCreated: 0, reason };
      }
    }

    if (rule.once_per_user && input.commenterIgsid) {
      await lockPersonForRule(client, input.commenterIgsid, rule.id);
      if (await alreadyGotCampaign(client, tenant.id, input.commenterIgsid, rule.id, input.commentId)) {
        const reason = ALREADY_HAS_CAMPAIGN;
        await setCommentStatus(client, tenant.id, input.commentId, "SKIPPED", rule.id, reason);
        return { status: "skipped", jobsCreated: 0, reason };
      }
    }

    if (!rule.auto_send) {
      await setCommentStatus(client, tenant.id, input.commentId, "AWAITING_APPROVAL", rule.id, null);
      return { status: "awaiting_approval", jobsCreated: 0 };
    }

    const settings = await getSettings(tenant.id, client);
    const jobsCreated = await enqueueFirstDm(
      client,
      tenant,
      {
        commentId: input.commentId,
        mediaId: input.mediaId,
        igsid: input.commenterIgsid,
        username: input.commenterUsername,
      },
      rule,
      { publicReply: settings.public_reply_enabled }
    );
    return { status: "enqueued", jobsCreated };
  });
}

/** Webhook and inbox times for one tap differ by less than this (the inbox shows whole seconds). */
const SAME_TAP_MS = 5000;

/**
 * True when this message was already handled from the other source. Meta gives a tap one id in the
 * webhook and another in the inbox, so the id alone can't tell; person, words and time can.
 */
async function seenFromOtherSource(client: PoolClient, tenantId: string, input: MessageIngestionInput): Promise<boolean> {
  const sentAt = Number(input.rawPayload.timestamp);
  if (!Number.isFinite(sentAt) || sentAt <= 0) return false;
  const other = await client.query(
    `SELECT 1 FROM webhook_events
     WHERE tenant_id = $1 AND event_type IN ('MESSAGE', 'POSTBACK') AND event_id <> $2
       AND processed_at > NOW() - INTERVAL '1 day'
       AND (payload->>'source' IS NOT DISTINCT FROM 'inbox') <> $3
       AND payload->'sender'->>'id' = $4
       AND LOWER(TRIM(COALESCE(payload->'message'->>'text', payload->'postback'->>'title', ''))) = LOWER(TRIM($5))
       AND ABS((payload->>'timestamp')::numeric - $6::numeric) < $7
     LIMIT 1`,
    [tenantId, input.messageId, input.rawPayload.source === "inbox", input.senderIgsid, input.text, sentAt, SAME_TAP_MS]
  );
  return other.rows.length > 0;
}

/** One at a time for this person and campaign, until the transaction ends. */
async function lockPersonForRule(client: PoolClient, igsid: string, ruleId: string): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`${ruleId}:${igsid}`]);
}

/** Has this person already been sent this campaign, or is it waiting to be sent or approved? */
async function alreadyGotCampaign(
  client: PoolClient,
  tenantId: string,
  igsid: string,
  ruleId: string,
  exceptCommentId: string | null
): Promise<boolean> {
  const prior = await client.query(
    `SELECT 1 FROM comments
     WHERE tenant_id = $1 AND igsid = $2 AND rule_id = $3 AND comment_id IS DISTINCT FROM $4
       AND status IN ('QUEUED', 'SENT', 'AWAITING_APPROVAL')
     UNION ALL
     SELECT 1 FROM outbound_jobs
     WHERE tenant_id = $1 AND job_type = 'DM_REPLY' AND recipient_ref = $2 AND payload->>'rule_id' = $3::text
       AND status IN ('PENDING', 'PROCESSING', 'SENT', 'NEEDS_REVIEW')
     LIMIT 1`,
    [tenantId, igsid, ruleId, exceptCommentId]
  );
  return prior.rows.length > 0;
}

function normalizeReply(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when the words are a plain campaign's button: the inbox shows a tap as the label we sent. */
function isButtonLabel(text: string, label: string | null): boolean {
  const sent = (label ?? "").trim().slice(0, QUICK_REPLY_TITLE_MAX).trim().toLowerCase();
  return sent !== "" && text.trim().toLowerCase() === sent;
}

export async function ingestMessageEvent(input: MessageIngestionInput): Promise<IngestionOutcome> {
  if (input.isEcho || input.senderIgsid === input.igAccountId) {
    return { status: "ignored_echo", jobsCreated: 0 };
  }
  if (!isAllowedAccount(input.igAccountId)) {
    return { status: "ignored_unknown_tenant", jobsCreated: 0 };
  }

  return withTransaction(async (client) => {
    const tenant = (
      await client.query<TenantRow>(`SELECT * FROM tenants WHERE ig_account_id = $1 LIMIT 1`, [
        input.igAccountId,
      ])
    ).rows[0];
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

    if (input.tapsOnly) {
      const known = await client.query(
        `SELECT 1 FROM conversations WHERE tenant_id = $1 AND igsid = $2 AND last_rule_id IS NOT NULL LIMIT 1`,
        [tenant.id, input.senderIgsid]
      );
      if (known.rows.length === 0) {
        return { status: "skipped", jobsCreated: 0, reason: "Not a chat a campaign started" };
      }
    }

    // The person wrote to us: the 24-hour window opens now.
    const conv = (
      await client.query<ConversationRow>(
        `INSERT INTO conversations (tenant_id, igsid, fsm_state, window_expires_at)
         VALUES ($1, $2, 'AWAITING_REPLY', NOW() + INTERVAL '24 hours')
         ON CONFLICT (tenant_id, igsid) DO UPDATE SET
           window_expires_at = NOW() + INTERVAL '24 hours',
           updated_at = NOW()
         RETURNING *`,
        [tenant.id, input.senderIgsid]
      )
    ).rows[0]!;

    // Checked after the row above is locked, so the webhook and the inbox check can't both pass.
    if (await seenFromOtherSource(client, tenant.id, input)) {
      return { status: "duplicate", jobsCreated: 0, reason: "Already handled" };
    }

    // Conversation flows: a tap on a step button or quick reply carries F:<campaign>:<step>.
    // When only the words arrive (the inbox shows a tap as a message with the button's label),
    // match them against the buttons of the step this person last received.
    const tap = parseStepPayload(input.quickReplyPayload);
    let flowRuleId = tap?.ruleId ?? null;
    let flowStepId = tap?.stepId ?? null;
    let plainButtonRuleId: string | null = null;
    if (!tap && conv.last_rule_id && input.text) {
      const lastRule = (
        await client.query<AutomationRuleRow>(
          `SELECT * FROM automation_rules WHERE id = $1 AND tenant_id = $2`,
          [conv.last_rule_id, tenant.id]
        )
      ).rows[0];
      if (lastRule?.flow) {
        const next = stepForTapText(lastRule.flow, conv.last_step_id, input.text);
        if (next) {
          flowRuleId = lastRule.id;
          flowStepId = next;
        }
      } else if (lastRule && isButtonLabel(input.text, lastRule.quick_reply_label)) {
        plainButtonRuleId = lastRule.id;
      }
    }
    if (flowRuleId && flowStepId) {
      const rule = (
        await client.query<AutomationRuleRow>(
          `SELECT * FROM automation_rules WHERE id = $1 AND tenant_id = $2`,
          [flowRuleId, tenant.id]
        )
      ).rows[0];
      if (!rule?.flow || !rule.flow.steps.some((st) => st.id === flowStepId)) {
        return { status: "skipped", jobsCreated: 0, reason: "That step no longer exists" };
      }
      // A double tap sends the step once: same step as the last one sent, within 30 seconds.
      // Going back to an earlier step (after another one) is allowed.
      const recent = conv.last_step_id !== flowStepId ? { rows: [] } : await client.query(
        `SELECT 1 FROM outbound_jobs
         WHERE tenant_id = $1 AND job_type = 'DM_REPLY' AND recipient_ref = $2
           AND payload->>'rule_id' = $3 AND payload->>'step_id' = $4
           AND status IN ('PENDING', 'PROCESSING', 'SENT')
           AND created_at > NOW() - INTERVAL '30 seconds'
         LIMIT 1`,
        [tenant.id, input.senderIgsid, rule.id, flowStepId]
      );
      if (recent.rows.length > 0) {
        return { status: "skipped", jobsCreated: 0, reason: "Step just sent" };
      }
      const jobs = await enqueueFlowStep(
        client, tenant, rule, flowStepId, input.senderIgsid, conv.ig_username, input.messageId
      );
      await client.query(
        `UPDATE conversations SET fsm_state = 'LEAD_CAPTURED', updated_at = NOW()
         WHERE tenant_id = $1 AND igsid = $2`,
        [tenant.id, input.senderIgsid]
      );
      return { status: "enqueued", jobsCreated: jobs };
    }

    // Bug fix: a "YES" reply or a tap on the quick reply used to get no answer.
    let followupRuleId: string | null = null;
    const qp = input.quickReplyPayload ?? "";
    if (qp.startsWith("RULE:") && UUID.test(qp.slice(5))) {
      followupRuleId = qp.slice("RULE:".length);
    } else if (plainButtonRuleId) {
      followupRuleId = plainButtonRuleId;
    } else if (YES_WORDS.has(normalizeReply(input.text)) && conv.last_rule_id) {
      followupRuleId = conv.last_rule_id;
    }

    if (followupRuleId) {
      const rule = (
        await client.query<AutomationRuleRow>(
          `SELECT * FROM automation_rules WHERE id = $1 AND tenant_id = $2`,
          [followupRuleId, tenant.id]
        )
      ).rows[0];

      if (rule && rule.followup_text?.trim()) {
        const already = await client.query(
          `SELECT 1 FROM outbound_jobs
           WHERE tenant_id = $1 AND job_type = 'DM_REPLY' AND recipient_ref = $2
             AND payload->>'rule_id' = $3 AND payload->>'kind' = 'FOLLOWUP'
             AND status IN ('PENDING', 'PROCESSING', 'SENT')
             AND created_at > NOW() - INTERVAL '24 hours'
           LIMIT 1`,
          [tenant.id, input.senderIgsid, rule.id]
        );
        if (already.rows.length > 0) {
          return { status: "skipped", jobsCreated: 0, reason: "Follow-up already sent" };
        }

        let linkToken = conv.last_rule_id === rule.id ? conv.last_link_token : null;
        if (!linkToken) {
          linkToken = await createRuleLink(
            rule,
            { tenantId: tenant.id, commentId: null, igsid: input.senderIgsid, username: conv.ig_username },
            client
          );
        }

        const text = renderMessage(
          rule.followup_text,
          { link: linkToken ? linkUrl(linkToken) : null, username: conv.ig_username },
          false
        );
        await client.query(
          `INSERT INTO outbound_jobs (tenant_id, event_id, job_type, recipient_ref, payload, status, scheduled_for)
           VALUES ($1, $2, 'DM_REPLY', $3, $4::jsonb, 'PENDING', NOW())`,
          [
            tenant.id,
            input.messageId,
            input.senderIgsid,
            JSON.stringify({
              text,
              igsid: input.senderIgsid,
              rule_id: rule.id,
              link_token: linkToken,
              kind: "FOLLOWUP",
            }),
          ]
        );
        await client.query(
          `UPDATE conversations SET fsm_state = 'LEAD_CAPTURED', last_link_token = COALESCE($3, last_link_token),
             updated_at = NOW()
           WHERE tenant_id = $1 AND igsid = $2`,
          [tenant.id, input.senderIgsid, linkToken]
        );
        return { status: "enqueued", jobsCreated: 1 };
      }
    }

    if (input.tapsOnly) {
      return { status: "no_rule_matched", jobsCreated: 0 };
    }

    // Otherwise: keyword campaigns that apply to DMs (no post selected).
    const rules = (
      await client.query<AutomationRuleRow>(
        `SELECT * FROM automation_rules
         WHERE tenant_id = $1 AND is_active = TRUE
           AND (media_id IS NULL OR media_id = '' OR media_id = '*')`,
        [tenant.id]
      )
    ).rows.filter((r) => isRuleLive(r));

    const match = evaluateRules(rules, { text: input.text, mediaId: null });
    if (!match) {
      return { status: "no_rule_matched", jobsCreated: 0 };
    }

    // The campaign's own switches count here too, not only for comments.
    if (!match.rule.auto_send) {
      return { status: "skipped", jobsCreated: 0, reason: "This campaign waits for approval" };
    }
    if (match.rule.once_per_user) {
      await lockPersonForRule(client, input.senderIgsid, match.rule.id);
      if (await alreadyGotCampaign(client, tenant.id, input.senderIgsid, match.rule.id, null)) {
        return { status: "skipped", jobsCreated: 0, reason: "This person already has this campaign" };
      }
    }

    if (match.rule.flow) {
      const jobs = await enqueueFlowStep(
        client, tenant, match.rule, match.rule.flow.start, input.senderIgsid, conv.ig_username, input.messageId
      );
      return { status: "enqueued", jobsCreated: jobs };
    }

    const linkToken = await createRuleLink(
      match.rule,
      { tenantId: tenant.id, commentId: null, igsid: input.senderIgsid, username: conv.ig_username },
      client
    );
    await client.query(
      `INSERT INTO outbound_jobs (tenant_id, event_id, job_type, recipient_ref, payload, status, scheduled_for)
       VALUES ($1, $2, 'DM_REPLY', $3, $4::jsonb, 'PENDING', NOW())`,
      [
        tenant.id,
        input.messageId,
        input.senderIgsid,
        JSON.stringify({
          text: renderMessage(
            match.rule.dm_text,
            { link: linkToken ? linkUrl(linkToken) : null, username: conv.ig_username },
            true
          ),
          quick_reply_label: match.rule.followup_text?.trim() ? match.rule.quick_reply_label : null,
          quick_reply_payload: `RULE:${match.rule.id}`,
          igsid: input.senderIgsid,
          rule_id: match.rule.id,
          link_token: linkToken,
          kind: "RULE_DM",
        }),
      ]
    );
    await client.query(
      `UPDATE conversations SET last_rule_id = $3, last_link_token = COALESCE($4, last_link_token), updated_at = NOW()
       WHERE tenant_id = $1 AND igsid = $2`,
      [tenant.id, input.senderIgsid, match.rule.id, linkToken]
    );
    return { status: "enqueued", jobsCreated: 1 };
  });
}
