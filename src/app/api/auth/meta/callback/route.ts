import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import { pinnedIgAccountId, publicBaseUrl } from "@/lib/config";
import { encryptToken, readOAuthState } from "@/lib/crypto";
import { exchangeUnifiedLoginCode } from "@/lib/meta-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function back(baseUrl: string, qs: string) {
  const res = NextResponse.redirect(`${baseUrl}/admin?${qs}`);
  res.cookies.set("ia_oauth_nonce", "", { path: "/api/auth/meta", maxAge: 0 });
  return res;
}

export async function GET(req: NextRequest) {
  const baseUrl = publicBaseUrl(req.nextUrl.origin);
  const sp = req.nextUrl.searchParams;

  // The callback only completes a login that the admin started: the state must carry our signature
  // and a nonce that exists in oauth_states, unexpired and unused. Using it marks it used.
  const nonce = readOAuthState(sp.get("state"));
  const consumed = nonce
    ? await query(
        `UPDATE oauth_states SET used_at = NOW()
         WHERE nonce = $1 AND used_at IS NULL AND expires_at > NOW() RETURNING nonce`,
        [nonce]
      )
    : null;
  if (!consumed || consumed.rowCount !== 1) {
    return back(baseUrl, `auth_error=${encodeURIComponent("Login link expired or not started from the admin. Try Connect again.")}`);
  }
  const errorParam = sp.get("error");
  if (errorParam) {
    return back(baseUrl, `auth_error=${encodeURIComponent(sp.get("error_description") || errorParam)}`);
  }
  const code = sp.get("code");
  if (!code) {
    return back(baseUrl, `auth_error=${encodeURIComponent("Missing OAuth code")}`);
  }

  try {
    const result = await exchangeUnifiedLoginCode(code, `${baseUrl}/api/auth/meta/callback`);
    const pinned = pinnedIgAccountId();
    if (pinned && result.igAccountId !== pinned) {
      return back(
        baseUrl,
        `auth_error=${encodeURIComponent(`@${result.igUsername} is not the account this site is set up for`)}`
      );
    }
    const expiresAt = result.expiresInSeconds
      ? new Date(Date.now() + result.expiresInSeconds * 1000).toISOString()
      : null;
    await query(
      `INSERT INTO tenants (ig_account_id, ig_username, access_token_enc, token_status, token_expires_at, rate_limit_per_min)
       VALUES ($1, $2, $3, 'ACTIVE', $4, 12)
       ON CONFLICT (ig_account_id) DO UPDATE SET
         ig_username = EXCLUDED.ig_username,
         access_token_enc = EXCLUDED.access_token_enc,
         token_status = 'ACTIVE',
         token_expires_at = EXCLUDED.token_expires_at,
         updated_at = NOW()`,
      [result.igAccountId, result.igUsername, encryptToken(result.accessToken), expiresAt]
    );
    return back(baseUrl, `connected=1&ig_username=${encodeURIComponent(result.igUsername)}`);
  } catch (err) {
    return back(baseUrl, `auth_error=${encodeURIComponent(err instanceof Error ? err.message : "OAuth exchange failed")}`);
  }
}
