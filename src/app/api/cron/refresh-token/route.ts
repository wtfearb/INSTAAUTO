import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import { usesInstagramLogin } from "@/lib/config";
import { decryptToken, encryptToken, verifyCronAuth } from "@/lib/crypto";
import { MetaApiError, refreshInstagramToken } from "@/lib/meta-api";
import { getPrimaryTenant } from "@/lib/tenant";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Refresh when fewer than this many days are left (Instagram-Login tokens last 60 days). */
const REFRESH_WHEN_DAYS_LEFT = 20;

/**
 * Keeps an Instagram-Login token alive. Run daily. Facebook-Login tokens don't use this
 * and are reported as skipped. A token must be at least 24 hours old to refresh.
 */
async function handle(req: NextRequest) {
  if (!verifyCronAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!usesInstagramLogin()) {
    return NextResponse.json({ ok: true, skipped: "Facebook Login tokens are not refreshed here" });
  }
  const tenant = await getPrimaryTenant();
  if (!tenant) return NextResponse.json({ ok: true, skipped: "No account connected" });
  if (tenant.token_status !== "ACTIVE") {
    return NextResponse.json({ ok: false, error: "Token is not active; reconnect Instagram" }, { status: 409 });
  }

  const expiresAt = tenant.token_expires_at ? new Date(tenant.token_expires_at).getTime() : null;
  const daysLeft = expiresAt ? (expiresAt - Date.now()) / DAY_MS : null;
  const ageMs = Date.now() - new Date(tenant.updated_at).getTime();
  const force = req.nextUrl.searchParams.get("force") === "1";
  if (!force && daysLeft !== null && daysLeft > REFRESH_WHEN_DAYS_LEFT) {
    return NextResponse.json({ ok: true, skipped: "Not due", daysLeft: Math.floor(daysLeft) });
  }
  if (ageMs < DAY_MS && !force) {
    return NextResponse.json({ ok: true, skipped: "Token is less than a day old" });
  }

  try {
    const refreshed = await refreshInstagramToken(decryptToken(tenant.access_token_enc));
    const newExpiry = refreshed.expiresInSeconds
      ? new Date(Date.now() + refreshed.expiresInSeconds * 1000).toISOString()
      : null;
    await query(
      `UPDATE tenants SET access_token_enc = $2, token_expires_at = $3, token_status = 'ACTIVE', updated_at = NOW()
       WHERE id = $1`,
      [tenant.id, encryptToken(refreshed.accessToken), newExpiry]
    );
    return NextResponse.json({ ok: true, refreshed: true, expiresAt: newExpiry });
  } catch (err) {
    if (err instanceof MetaApiError && err.code === 190) {
      await query(`UPDATE tenants SET token_status = 'EXPIRED', updated_at = NOW() WHERE id = $1`, [tenant.id]);
    }
    const message = err instanceof Error ? err.message : "Refresh failed";
    return NextResponse.json({ ok: false, error: message }, { status: 502 });
  }
}

export async function GET(req: NextRequest) {
  return handle(req);
}

export async function POST(req: NextRequest) {
  return handle(req);
}
