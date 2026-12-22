import { NextResponse } from "next/server";
import { query } from "@/db/client";
import { fail, requireTenant } from "@/lib/admin";
import { env, mailMode, paymentGateway, publicBaseUrl, storeEnabled, usesInstagramLogin } from "@/lib/config";
import { decryptToken } from "@/lib/crypto";
import { queueStatus, queueWarning } from "@/lib/limits";
import { getSubscribedFields } from "@/lib/meta-api";
import { getSettings } from "@/lib/tenant";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * One-glance setup check for the owner: is the token alive, are notifications subscribed,
 * is anything stuck, is the store configured. Each problem comes back as a plain sentence.
 */
export async function GET() {
  try {
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;
    const warnings: string[] = [];
    const settings = await getSettings(tenant.id);

    const expiresAt = tenant.token_expires_at ? new Date(tenant.token_expires_at).getTime() : null;
    const tokenDaysLeft = expiresAt ? Math.floor((expiresAt - Date.now()) / DAY_MS) : null;
    if (tenant.token_status !== "ACTIVE") warnings.push("Instagram is disconnected. Reconnect it in Settings.");
    else if (tokenDaysLeft !== null && tokenDaysLeft < 0) warnings.push("The Instagram connection has ended. Reconnect it in Settings.");
    else if (tokenDaysLeft !== null && tokenDaysLeft < 7) {
      warnings.push(`The Instagram connection ends in ${tokenDaysLeft} days. Reconnect or check the refresh job.`);
    }

    let subscribedFields: string[] | null = null;
    try {
      subscribedFields = await getSubscribedFields(tenant.ig_account_id, decryptToken(tenant.access_token_enc));
      // Not just slower: on a live client copy Meta refused every reply after a tap (code 10,
      // subcode 2534022) until message notifications were turned on.
      if (!subscribedFields.includes("messages")) {
        warnings.push(
          `Instagram isn't sending "messages" notifications, so replies after a button tap can fail. In your Meta app, open API setup and turn on Webhook Subscription for this account.`
        );
      }
      if (!subscribedFields.includes("comments")) {
        warnings.push(`Instagram isn't sending "comments" notifications. New comments still show up, but slower.`);
      }
    } catch {
      warnings.push("Couldn't check whether Instagram notifications are on. Refresh the page to try again.");
    }

    const [selected, active, lastPoll, jobs, review] = await Promise.all([
      query<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM tracked_media WHERE tenant_id = $1 AND is_selected`,
        [tenant.id]
      ),
      query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM automation_rules WHERE tenant_id = $1 AND is_active`, [tenant.id]),
      query<{ at: string | null }>(
        `SELECT MAX(last_polled_at) AS at FROM tracked_media WHERE tenant_id = $1`,
        [tenant.id]
      ),
      query<{ status: string; n: number }>(
        `SELECT status, COUNT(*)::int AS n FROM outbound_jobs WHERE tenant_id = $1 GROUP BY status`,
        [tenant.id]
      ),
      query<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM outbound_jobs WHERE tenant_id = $1 AND status = 'NEEDS_REVIEW'`,
        [tenant.id]
      ),
    ]);
    const jobCounts = Object.fromEntries(jobs.rows.map((r) => [r.status, r.n]));

    if (active.rows[0]!.n === 0) warnings.push("No campaign is on, so comments get no DM. Turn one on in Campaigns.");
    const lastPolledAt = lastPoll.rows[0]?.at ?? null;
    if (selected.rows[0]!.n > 0 && (!lastPolledAt || Date.now() - new Date(lastPolledAt).getTime() > 30 * 60 * 1000)) {
      warnings.push("Posts haven't been checked for over 30 minutes. Check the polling schedule.");
    }
    if (review.rows[0]!.n > 0) {
      warnings.push(`${review.rows[0]!.n} messages need a look in the queue (they may or may not have gone out).`);
    }
    if (settings.paused) warnings.push("Sending is paused.");
    const held = queueWarning(await queueStatus(tenant.id));
    if (held && !settings.paused) warnings.unshift(held);
    try {
      const mode = mailMode();
      if (mode === "ses") warnings.push("MAIL_MODE=ses is not connected yet, so no email goes out. Use resend.");
      if (mode === "log") {
        warnings.push("Emails are not being sent: sign-in codes and request alerts are only saved in the database.");
      }
    } catch (err) {
      warnings.push(err instanceof Error ? err.message : "Email is not configured");
    }
    if (!env("OWNER_EMAIL")) warnings.push("OWNER_EMAIL is not set, so you get no email when someone asks to get started or when DMs are waiting.");

    // Payments only matter when the store is on; with it off there is nothing to warn about.
    let gateway: string | null = null;
    if (storeEnabled()) {
      try {
        gateway = paymentGateway();
      } catch (err) {
        warnings.push(err instanceof Error ? err.message : "Payment gateway is not configured");
      }
    }
    const baseUrl = process.env.PUBLIC_BASE_URL?.trim() ? publicBaseUrl() : null;
    if (!baseUrl) {
      warnings.push("PUBLIC_BASE_URL is not set, so product links point to localhost.");
    }
    if (!process.env.IG_ACCOUNT_ID) {
      warnings.push("IG_ACCOUNT_ID is not set, so any account that logs in could be used.");
    }

    return NextResponse.json({
      ok: true,
      account: { username: tenant.ig_username, igAccountId: tenant.ig_account_id },
      login: usesInstagramLogin() ? "instagram" : "facebook",
      token: { status: tenant.token_status, expiresAt: tenant.token_expires_at, daysLeft: tokenDaysLeft },
      subscribedFields,
      selectedPosts: selected.rows[0]!.n,
      lastPolledAt,
      jobs: jobCounts,
      paused: settings.paused,
      paymentGateway: gateway,
      publicBaseUrl: baseUrl,
      warnings,
    });
  } catch (err) {
    return fail(err);
  }
}
