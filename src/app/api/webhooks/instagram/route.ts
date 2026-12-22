import { after, NextRequest, NextResponse } from "next/server";
import { verifyMetaSignature } from "@/lib/crypto";
import {
  ensureDefaultTenantSeeded,
  ingestCommentEvent,
  ingestMessageEvent,
  type IngestionOutcome,
} from "@/lib/ingestion";
import { sendDueMessages, sendWindow } from "@/lib/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface MetaWebhookChangeValue {
  id?: string;
  text?: string;
  from?: {
    id?: string;
    username?: string;
  };
  media?: {
    id?: string;
    media_product_type?: string;
  };
}

interface MetaWebhookMessagingItem {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: {
    mid?: string;
    text?: string;
    is_echo?: boolean;
    quick_reply?: { payload?: string };
  };
  postback?: {
    mid?: string;
    title?: string;
    payload?: string;
  };
}

interface MetaWebhookEntry {
  id?: string;
  time?: number;
  changes?: Array<{
    field?: string;
    value?: MetaWebhookChangeValue;
  }>;
  messaging?: MetaWebhookMessagingItem[];
}

interface MetaWebhookPayload {
  object?: string;
  entry?: MetaWebhookEntry[];
}

export async function GET(req: NextRequest) {
  const mode = req.nextUrl.searchParams.get("hub.mode");
  const token = req.nextUrl.searchParams.get("hub.verify_token");
  const challenge = req.nextUrl.searchParams.get("hub.challenge");

  const expectedToken = process.env.WEBHOOK_VERIFY_TOKEN;
  if (!expectedToken || mode !== "subscribe" || token !== expectedToken) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  return new NextResponse(challenge ?? "", {
    status: 200,
    headers: { "Content-Type": "text/plain" },
  });
}

export async function POST(req: NextRequest) {
  const deadline = sendWindow();
  const rawBody = await req.text();
  const appSecret = process.env.META_APP_SECRET;

  if (!appSecret) {
    return NextResponse.json(
      { error: "META_APP_SECRET is not configured" },
      { status: 500 }
    );
  }

  const signature = req.headers.get("x-hub-signature-256");
  if (!verifyMetaSignature(rawBody, signature, appSecret)) {
    return NextResponse.json(
      { error: "Invalid X-Hub-Signature-256" },
      { status: 401 }
    );
  }

  let payload: MetaWebhookPayload;
  try {
    payload = JSON.parse(rawBody) as MetaWebhookPayload;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  await ensureDefaultTenantSeeded();

  const outcomes: IngestionOutcome[] = [];
  let failed = 0;
  // One event that can't be saved must not lose the others in the same call.
  const handle = async (save: () => Promise<IngestionOutcome>) => {
    try {
      outcomes.push(await save());
    } catch (err) {
      failed += 1;
      console.error("webhook event failed:", err instanceof Error ? err.message : err);
    }
  };

  for (const entry of payload.entry ?? []) {
    const igAccountId = entry.id;
    if (!igAccountId) {
      continue;
    }

    for (const change of entry.changes ?? []) {
      if (change.field === "comments" && change.value?.id) {
        const { id: commentId, media, text, from } = change.value;
        await handle(() =>
          ingestCommentEvent({
            igAccountId,
            commentId,
            mediaId: media?.id ?? null,
            text: text ?? "",
            commenterIgsid: from?.id ?? null,
            commenterUsername: from?.username ?? null,
            commentedAt: new Date().toISOString(),
            eventType: "COMMENT",
            rawPayload: change as unknown as Record<string, unknown>,
          })
        );
      }
    }

    for (const msg of entry.messaging ?? []) {
      const senderId = msg.sender?.id;
      const messageId =
        msg.message?.mid ??
        msg.postback?.mid ??
        (senderId && msg.timestamp ? `${senderId}_${msg.timestamp}` : undefined);

      if (!senderId || !messageId) {
        continue;
      }

      const text = msg.message?.text ?? msg.postback?.title ?? "";

      await handle(() =>
        ingestMessageEvent({
          igAccountId,
          messageId,
          senderIgsid: senderId,
          text,
          isEcho: Boolean(msg.message?.is_echo),
          isQuickReply: Boolean(msg.message?.quick_reply || msg.postback),
          quickReplyPayload: msg.message?.quick_reply?.payload ?? msg.postback?.payload ?? null,
          rawPayload: msg as unknown as Record<string, unknown>,
        })
      );
    }
  }

  const totalJobsCreated = outcomes.reduce((sum, o) => sum + o.jobsCreated, 0);
  if (totalJobsCreated > 0) {
    after(async () => {
      try {
        await sendDueMessages(deadline);
      } catch (err) {
        console.error("after() sendDueMessages error:", err);
      }
    });
  }

  // An error answer makes Meta send this call again; events already saved are skipped then.
  return NextResponse.json({ ok: failed === 0, outcomes, failed }, { status: failed === 0 ? 200 : 500 });
}
