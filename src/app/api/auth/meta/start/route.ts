import { NextRequest, NextResponse } from "next/server";
import { publicBaseUrl, requireEnv } from "@/lib/config";
import { createOAuthState, randomId } from "@/lib/crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin-only (see middleware). Starts Meta login with a signed, single-use state bound to a
 * cookie, so the callback can no longer be completed by someone who never opened the admin.
 */
export async function GET(req: NextRequest) {
  const baseUrl = publicBaseUrl(req.nextUrl.origin);
  const nonce = randomId(24);
  const params = new URLSearchParams({
    client_id: requireEnv("META_APP_ID"),
    redirect_uri: `${baseUrl}/api/auth/meta/callback`,
    response_type: "code",
    state: createOAuthState(nonce),
  });
  let url: string;
  if (process.env.META_API_HOST?.trim() === "instagram") {
    params.set(
      "scope",
      "instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments"
    );
    url = `https://www.instagram.com/oauth/authorize?${params.toString()}`;
  } else {
    params.set("config_id", requireEnv("META_CONFIG_ID"));
    params.set("prompt", "login");
    url = `https://www.facebook.com/v26.0/dialog/oauth?${params.toString()}`;
  }
  const res = NextResponse.redirect(url);
  res.cookies.set("ia_oauth_nonce", nonce, {
    httpOnly: true,
    secure: baseUrl.startsWith("https://"),
    sameSite: "lax",
    path: "/api/auth/meta",
    maxAge: 600,
  });
  return res;
}
