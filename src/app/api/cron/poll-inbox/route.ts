import { after, NextRequest, NextResponse } from "next/server";
import { verifyCronAuth } from "@/lib/crypto";
import { pollInbox } from "@/lib/inbox-poller";
import { MetaApiError } from "@/lib/meta-api";
import { getPrimaryTenant, markIfEnded } from "@/lib/tenant";
import { sendDueMessages, sendWindow } from "@/lib/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Every minute: answers button taps seen in the DM inbox (the backup for taps whose webhook doesn't arrive). */
export async function GET(req: NextRequest) {
  const deadline = sendWindow();
  if (!verifyCronAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const tenant = await getPrimaryTenant();
  if (!tenant || tenant.token_status !== "ACTIVE") {
    return NextResponse.json({ ok: true, skipped: "No active Instagram account" });
  }
  try {
    const summary = await pollInbox(tenant);
    if (summary.enqueued > 0) {
      after(async () => {
        try {
          await sendDueMessages(deadline);
        } catch (err) {
          console.error("after() sendDueMessages error:", err);
        }
      });
    }
    return NextResponse.json({ ok: true, summary });
  } catch (err) {
    await markIfEnded(tenant, err);
    const status = err instanceof MetaApiError ? 502 : 500;
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Inbox read failed" }, { status });
  }
}

export const POST = GET;
