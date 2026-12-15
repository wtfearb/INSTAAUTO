import { NextRequest, NextResponse } from "next/server";
import { publicBaseUrl } from "@/lib/config";
import { allow, SESSION_COOKIE, verifyLoginCode } from "@/lib/clients";
import { clientIp } from "@/lib/client-ip";
import { email, errorResponse, str } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const addr = email(b.email, "Email");
    const code = (str(b.code, "Code", { required: true, max: 12 }) ?? "").replace(/\s/g, "");
    if (!(await allow(`verify-ip:${clientIp(req)}`, 30, 60 * 60))) {
      return NextResponse.json({ ok: false, error: "Too many tries. Please wait an hour." }, { status: 429 });
    }
    const token = await verifyLoginCode(addr, code);
    if (!token) {
      return NextResponse.json({ ok: false, error: "That code didn't work. Check it, or ask for a new one." }, { status: 400 });
    }
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: publicBaseUrl(req.nextUrl.origin).startsWith("https://"),
      path: "/",
      maxAge: 30 * 24 * 60 * 60,
    });
    return res;
  } catch (err) {
    const { status, body } = errorResponse(err);
    if (status === 500) console.error("sign-in failed:", err);
    return NextResponse.json(status === 500 ? { ok: false, error: "Something went wrong. Please try again." } : body, { status });
  }
}
