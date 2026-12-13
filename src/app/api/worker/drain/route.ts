import { NextRequest, NextResponse } from "next/server";
import { verifyCronAuth } from "@/lib/crypto";
import { drainOutboundJobs } from "@/lib/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handleDrain(req: NextRequest) {
  if (!verifyCronAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const summary = await drainOutboundJobs();
  return NextResponse.json({ ok: true, summary });
}

export async function POST(req: NextRequest) {
  return handleDrain(req);
}

export async function GET(req: NextRequest) {
  return handleDrain(req);
}
