import { query } from "@/db/client";
import type { TenantRow } from "@/db/types";
import { decryptToken } from "@/lib/crypto";
import { ingestMessageEvent } from "@/lib/ingestion";
import { listRecentInboxMessages } from "@/lib/meta-api";

/** Only messages this recent are read, so a first run never answers old chats. */
const MAX_AGE_MS = 15 * 60 * 1000;

export interface InboxPollSummary {
  conversations: number;
  seen: number;
  enqueued: number;
  skipped: number;
}

/**
 * Reads the newest DMs and passes each new one from a buyer to the message handler in
 * taps-only mode: it answers flow button taps, quick replies and a yes to a follow-up, in chats
 * a campaign started. Each message id is handled once (webhook_events is unique on it).
 */
export async function pollInbox(tenant: TenantRow, now = Date.now()): Promise<InboxPollSummary> {
  const token = decryptToken(tenant.access_token_enc);
  const convs = await listRecentInboxMessages(tenant.ig_account_id, token, { conversations: 25, messagesEach: 5 });
  const summary: InboxPollSummary = { conversations: convs.length, seen: 0, enqueued: 0, skipped: 0 };

  const candidates = convs.flatMap((c) =>
    c.messages
      .filter((m) => m.from?.id === c.igsid && m.message && now - new Date(m.created_time).getTime() < MAX_AGE_MS)
      .map((m) => ({ igsid: c.igsid, m }))
  );
  if (candidates.length === 0) return summary;

  const known = new Set(
    (
      await query<{ event_id: string }>(`SELECT event_id FROM webhook_events WHERE event_id = ANY($1::text[])`, [
        candidates.map((x) => x.m.id),
      ])
    ).rows.map((r) => r.event_id)
  );

  // Oldest first, so two taps in a row are answered in the order they were made.
  candidates.sort((a, b) => new Date(a.m.created_time).getTime() - new Date(b.m.created_time).getTime());
  for (const { igsid, m } of candidates) {
    if (known.has(m.id)) continue;
    summary.seen += 1;
    const res = await ingestMessageEvent({
      igAccountId: tenant.ig_account_id,
      messageId: m.id,
      senderIgsid: igsid,
      text: m.message ?? "",
      isEcho: false,
      isQuickReply: false,
      quickReplyPayload: null,
      rawPayload: { source: "inbox", created_time: m.created_time },
      tapsOnly: true,
    });
    if (res.status === "enqueued") summary.enqueued += res.jobsCreated;
    else summary.skipped += 1;
  }
  return summary;
}
