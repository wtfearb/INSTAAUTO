import { NextRequest, NextResponse } from "next/server";
import { allow, issueLoginCode } from "@/lib/clients";
import { clientIp } from "@/lib/client-ip";
import { email, errorResponse } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Asks for a sign-in code (PRD G3). Always answers the same, so it can't be used to test emails. */
export async function POST(req: NextRequest) {
  try {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const addr = email(b.email, "Email");
    if (await allow(`code-ip:${clientIp(req)}`, 10, 60 * 60)) {
      await issueLoginCode(addr);
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    const { status, body } = errorResponse(err);
    if (status === 500) console.error("sign-in code failed:", err);
    return NextResponse.json(status === 500 ? { ok: false, error: "Something went wrong. Please try again." } : body, { status });
  }
}
