import { after, NextRequest, NextResponse } from "next/server";
import { verifyCronAuth } from "@/lib/crypto";
import { pollInbox } from "@/lib/inbox-poller";
import { MetaApiError } from "@/lib/meta-api";
import { getPrimaryTenant, markIfEnded } from "@/lib/tenant";
import { sendDueSoon, sendWindow } from "@/lib/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Every minute: answers button taps seen in the DM inbox (the backup for taps whose webhook doesn't
 * arrive), and sends whatever is due, so a reminder isn't left for the slower queue run.
 */
export async function GET(req: NextRequest) {
  const deadline = sendWindow();
  if (!verifyCronAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const tenant = await getPrimaryTenant();
  if (!tenant || tenant.token_status !== "ACTIVE") {
    return NextResponse.json({ ok: true, skipped: "No active Instagram account" });
  }
  after(() => sendDueSoon(deadline));
  try {
    const summary = await pollInbox(tenant);
    return NextResponse.json({ ok: true, summary });
  } catch (err) {
    await markIfEnded(tenant, err);
    const status = err instanceof MetaApiError ? 502 : 500;
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Inbox read failed" }, { status });
  }
}

export const POST = GET;
