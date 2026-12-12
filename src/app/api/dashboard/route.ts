import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type {
  AutomationRuleRow,
  OutboundJobRow,
  WebhookEventRow,
} from "@/db/types";
import { ensureDefaultTenantSeeded } from "@/lib/ingestion";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    await ensureDefaultTenantSeeded();

    const [tenantsRes, rulesRes, eventsRes, jobsRes] = await Promise.all([
      query<{
        id: string;
        ig_account_id: string;
        ig_username: string;
        token_status: string;
        token_expires_at: string | null;
        rate_limit_per_min: number;
        created_at: string;
        updated_at: string;
      }>(
        `SELECT id, ig_account_id, ig_username, token_status, token_expires_at, rate_limit_per_min, created_at, updated_at
         FROM tenants
         ORDER BY created_at DESC`
      ),
      query<AutomationRuleRow>(
        `SELECT * FROM automation_rules ORDER BY created_at DESC LIMIT 100`
      ),
      query<WebhookEventRow>(
        `SELECT id, tenant_id, event_id, event_type, payload, processed_at, created_at
         FROM webhook_events
         ORDER BY processed_at DESC
         LIMIT 25`
      ),
      query<OutboundJobRow>(
        `SELECT * FROM outbound_jobs
         ORDER BY created_at DESC
         LIMIT 30`
      ),
    ]);

    const baseUrl = (
      process.env.PUBLIC_BASE_URL || req.nextUrl.origin
    ).replace(/\/$/, "");

    return NextResponse.json({
      ok: true,
      tenants: tenantsRes.rows,
      rules: rulesRes.rows,
      events: eventsRes.rows,
      jobs: jobsRes.rows,
      oauthConfig: {
        metaAppId: process.env.META_APP_ID ?? "",
        metaConfigId: process.env.META_CONFIG_ID ?? "",
        redirectUri: `${baseUrl}/api/auth/meta/callback`,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
