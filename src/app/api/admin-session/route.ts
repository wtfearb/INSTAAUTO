import { NextRequest, NextResponse } from "next/server";
import { ADMIN_COOKIE, ADMIN_SESSION_SECONDS, createAdminSession } from "@/lib/admin-session";
import { clientIp } from "@/lib/client-ip";
import { allow } from "@/lib/clients";
import { publicBaseUrl } from "@/lib/config";
import { timingSafeEqualStr } from "@/lib/crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Signs the owner in from /admin/login: checks the password and sets the signed cookie. */
export async function POST(req: NextRequest) {
  try {
    const expected = process.env.ADMIN_PASSWORD;
    if (!expected) {
      return NextResponse.json({ ok: false, error: "ADMIN_PASSWORD is not set on this site yet." }, { status: 503 });
    }
    const body = (await req.json().catch(() => null)) as { password?: unknown } | null;
    const password = body?.password;
    if (typeof password !== "string" || !password) {
      return NextResponse.json({ ok: false, error: "Enter the admin password." }, { status: 400 });
    }
    if (!(await allow(`admin-login:${clientIp(req)}`, 10, 15 * 60))) {
      return NextResponse.json({ ok: false, error: "Too many tries. Please wait 15 minutes." }, { status: 429 });
    }
    if (!timingSafeEqualStr(password, expected)) {
      return NextResponse.json({ ok: false, error: "That password isn't right." }, { status: 401 });
    }
    const res = NextResponse.json({ ok: true });
    res.cookies.set(ADMIN_COOKIE, await createAdminSession(), {
      httpOnly: true,
      // Lax, not strict: coming back from Instagram's login has to land signed in.
      sameSite: "lax",
      secure: publicBaseUrl(req.nextUrl.origin).startsWith("https://"),
      path: "/",
      maxAge: ADMIN_SESSION_SECONDS,
    });
    return res;
  } catch (err) {
    console.error("admin sign-in failed:", err);
    return NextResponse.json({ ok: false, error: "Something went wrong. Please try again." }, { status: 500 });
  }
}

/** Signs out on this browser. */
export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(ADMIN_COOKIE);
  return res;
}
