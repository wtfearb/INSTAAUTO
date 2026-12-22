import { after, NextRequest, NextResponse } from "next/server";
import { verifyCronAuth } from "@/lib/crypto";
import { MetaApiError } from "@/lib/meta-api";
import { pollTenant } from "@/lib/poller";
import { getPrimaryTenant, markIfEnded } from "@/lib/tenant";
import { sendDueMessages, sendWindow } from "@/lib/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const deadline = sendWindow();
  if (!verifyCronAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const tenant = await getPrimaryTenant();
  if (!tenant || tenant.token_status !== "ACTIVE") {
    return NextResponse.json({ ok: true, skipped: "No active Instagram account" });
  }
  // Every minute, new comments or not: messages held back by the pace limit go out here too.
  after(async () => {
    try {
      await sendDueMessages(deadline);
    } catch (err) {
      console.error("after() sendDueMessages error:", err);
    }
  });
  try {
    const summary = await pollTenant(tenant);
    return NextResponse.json({ ok: true, summary });
  } catch (err) {
    await markIfEnded(tenant, err);
    const status = err instanceof MetaApiError ? 502 : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Poll failed" },
      { status }
    );
  }
}

export const POST = GET;
