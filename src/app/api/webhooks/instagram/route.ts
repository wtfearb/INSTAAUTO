import { after, NextRequest, NextResponse } from "next/server";
import { verifyMetaSignature } from "@/lib/crypto";
import {
  ensureDefaultTenantSeeded,
  ingestCommentEvent,
  ingestMessageEvent,
  type IngestionOutcome,
} from "@/lib/ingestion";
import { drainOutboundJobs } from "@/lib/worker";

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

  for (const entry of payload.entry ?? []) {
    const igAccountId = entry.id;
    if (!igAccountId) {
      continue;
    }

    for (const change of entry.changes ?? []) {
      if (change.field === "comments" && change.value?.id) {
        const outcome = await ingestCommentEvent({
          igAccountId,
          commentId: change.value.id,
          mediaId: change.value.media?.id ?? null,
          text: change.value.text ?? "",
          commenterIgsid: change.value.from?.id ?? null,
          commenterUsername: change.value.from?.username ?? null,
          commentedAt: new Date().toISOString(),
          eventType: "COMMENT",
          rawPayload: change as unknown as Record<string, unknown>,
        });
        outcomes.push(outcome);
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

      const outcome = await ingestMessageEvent({
        igAccountId,
        messageId,
        senderIgsid: senderId,
        text,
        isEcho: Boolean(msg.message?.is_echo),
        isQuickReply: Boolean(msg.message?.quick_reply || msg.postback),
        quickReplyPayload: msg.message?.quick_reply?.payload ?? msg.postback?.payload ?? null,
        rawPayload: msg as unknown as Record<string, unknown>,
      });
      outcomes.push(outcome);
    }
  }

  const totalJobsCreated = outcomes.reduce((sum, o) => sum + o.jobsCreated, 0);
  if (totalJobsCreated > 0) {
    after(async () => {
      try {
        await drainOutboundJobs();
      } catch (err) {
        console.error("after() drainOutboundJobs error:", err);
      }
    });
  }

  return NextResponse.json({ ok: true, outcomes }, { status: 200 });
}
