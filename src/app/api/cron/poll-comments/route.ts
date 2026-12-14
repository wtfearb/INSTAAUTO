import { after, NextRequest, NextResponse } from "next/server";
import { verifyCronAuth } from "@/lib/crypto";
import { MetaApiError } from "@/lib/meta-api";
import { pollTenant } from "@/lib/poller";
import { getPrimaryTenant } from "@/lib/tenant";
import { drainOutboundJobs } from "@/lib/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  if (!verifyCronAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const tenant = await getPrimaryTenant();
  if (!tenant || tenant.token_status !== "ACTIVE") {
    return NextResponse.json({ ok: true, skipped: "No active Instagram account" });
  }
  try {
    const summary = await pollTenant(tenant);
    if (summary.enqueued > 0) {
      after(async () => {
        try {
          await drainOutboundJobs();
        } catch (err) {
          console.error("after() drainOutboundJobs error:", err);
        }
      });
    }
    return NextResponse.json({ ok: true, summary });
  } catch (err) {
    const status = err instanceof MetaApiError ? 502 : 500;
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Poll failed" },
      { status }
    );
  }
}

export const POST = GET;
