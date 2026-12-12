import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import { encryptToken } from "@/lib/crypto";
import { exchangeUnifiedLoginCode } from "@/lib/meta-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const baseUrl = (
    process.env.PUBLIC_BASE_URL || req.nextUrl.origin
  ).replace(/\/$/, "");

  const errorParam = req.nextUrl.searchParams.get("error");
  const errorDesc = req.nextUrl.searchParams.get("error_description");
  if (errorParam) {
    const msg = encodeURIComponent(errorDesc || errorParam);
    return NextResponse.redirect(`${baseUrl}/?auth_error=${msg}`);
  }

  const code = req.nextUrl.searchParams.get("code");
  if (!code) {
    return NextResponse.redirect(
      `${baseUrl}/?auth_error=${encodeURIComponent("Missing OAuth code")}`
    );
  }

  try {
    const redirectUri = `${baseUrl}/api/auth/meta/callback`;
    const result = await exchangeUnifiedLoginCode(code, redirectUri);
    const accessTokenEnc = encryptToken(result.accessToken);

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
      [result.igAccountId, result.igUsername, accessTokenEnc, expiresAt]
    );

    return NextResponse.redirect(
      `${baseUrl}/?connected=1&ig_username=${encodeURIComponent(result.igUsername)}`
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "OAuth exchange failed";
    return NextResponse.redirect(
      `${baseUrl}/?auth_error=${encodeURIComponent(message)}`
    );
  }
}
