import { query } from "@/db/client";
import type { TenantRow } from "@/db/types";
import { decryptToken } from "@/lib/crypto";
import { ingestMessageEvent } from "@/lib/ingestion";
import { listChatMessages, listInboxChats, type InboxChat } from "@/lib/meta-api";

/** Only messages this recent are read, so a first run never answers old chats. */
const MAX_AGE_MS = 15 * 60 * 1000;
/** Meta allows 2 inbox calls per second per account. */
const CALL_GAP_MS = 550;
/** Stop opening chats after this long: the route may run for 60 seconds. The next check goes on. */
const TIME_BUDGET_MS = 35_000;

export interface InboxPollSummary {
  /** Chats Meta listed. */
  conversations: number;
  /** Recent chats a campaign started: the only ones opened. */
  opened: number;
  seen: number;
  enqueued: number;
  skipped: number;
  /** Chats left for the next check because time ran out. */
  left: number;
  errors: string[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Lists the newest DM chats, opens only the recent ones a campaign started, and passes each new
 * message from the buyer to the message handler in taps-only mode: it answers button taps, quick
 * replies and a yes to a follow-up. Each message id is handled once (webhook_events is unique on it).
 * One chat failing doesn't stop the others; it is read again on the next check.
 */
export async function pollInbox(tenant: TenantRow, now = Date.now()): Promise<InboxPollSummary> {
  const token = decryptToken(tenant.access_token_enc);
  const started = Date.now();
  const chats = await listInboxChats(tenant.ig_account_id, token);
  const summary: InboxPollSummary = {
    conversations: chats.length, opened: 0, seen: 0, enqueued: 0, skipped: 0, left: 0, errors: [],
  };

  const toOpen = await campaignChats(
    tenant.id,
    chats.filter((c) => !c.updatedAt || now - new Date(c.updatedAt).getTime() < MAX_AGE_MS)
  );
  let lastError: unknown = null;
  for (const [i, chat] of toOpen.entries()) {
    if (Date.now() - started > TIME_BUDGET_MS) {
      summary.left = toOpen.length - i;
      break;
    }
    await sleep(CALL_GAP_MS);
    summary.opened += 1;
    try {
      await readChat(tenant, chat, token, now, summary);
    } catch (err) {
      lastError = err;
      summary.errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  // Nothing could be read: report it as a failure, not as a quiet minute.
  if (lastError && summary.errors.length === summary.opened) throw lastError;
  return summary;
}

async function campaignChats(tenantId: string, chats: InboxChat[]): Promise<InboxChat[]> {
  if (chats.length === 0) return [];
  const known = new Set(
    (
      await query<{ igsid: string }>(
        `SELECT igsid FROM conversations
         WHERE tenant_id = $1 AND igsid = ANY($2::text[]) AND last_rule_id IS NOT NULL`,
        [tenantId, chats.map((c) => c.igsid)]
      )
    ).rows.map((r) => r.igsid)
  );
  return chats.filter((c) => known.has(c.igsid));
}

async function readChat(
  tenant: TenantRow,
  chat: InboxChat,
  token: string,
  now: number,
  summary: InboxPollSummary
): Promise<void> {
  const fresh = (await listChatMessages(chat.id, token)).filter(
    (m) => m.from?.id === chat.igsid && m.message && now - new Date(m.created_time).getTime() < MAX_AGE_MS
  );
  if (fresh.length === 0) return;

  const known = new Set(
    (
      await query<{ event_id: string }>(`SELECT event_id FROM webhook_events WHERE event_id = ANY($1::text[])`, [
        fresh.map((m) => m.id),
      ])
    ).rows.map((r) => r.event_id)
  );

  // Oldest first, so two taps in a row are answered in the order they were made.
  fresh.sort((a, b) => new Date(a.created_time).getTime() - new Date(b.created_time).getTime());
  for (const m of fresh) {
    if (known.has(m.id)) continue;
    summary.seen += 1;
    const res = await ingestMessageEvent({
      igAccountId: tenant.ig_account_id,
      messageId: m.id,
      senderIgsid: chat.igsid,
      text: m.message ?? "",
      isEcho: false,
      isQuickReply: false,
      quickReplyPayload: null,
      // Same shape as a webhook message, so the two can be compared (see seenFromOtherSource).
      rawPayload: {
        source: "inbox",
        sender: { id: chat.igsid },
        timestamp: new Date(m.created_time).getTime(),
        message: { text: m.message ?? "" },
      },
      tapsOnly: true,
    });
    if (res.status === "enqueued") summary.enqueued += res.jobsCreated;
    else summary.skipped += 1;
  }
}
