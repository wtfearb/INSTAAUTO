import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import { fail, requireTenant } from "@/lib/admin";
import { int } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KINDS = ["COMMENT", "DM_SENT", "FOLLOWUP_SENT", "LINK_CLICK", "LEAD", "CHECKOUT_STARTED", "PAID", "PAYMENT_FAILED"];

/**
 * Funnel numbers for the dashboard: comments -> DMs -> link clicks -> checkouts -> paid,
 * overall, per campaign and per day. ?days=7 (1 to 90). Times are grouped by IST day.
 */
export async function GET(req: NextRequest) {
  try {
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;
    const days = int(req.nextUrl.searchParams.get("days"), "days", 1, 90) ?? 7;
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    const [totals, revenue, perRule, ruleComments, daily, rules] = await Promise.all([
      query<{ kind: string; n: number }>(
        `SELECT kind, COUNT(*)::int AS n FROM funnel_events
         WHERE tenant_id = $1 AND created_at >= $2 GROUP BY kind`,
        [tenant.id, since]
      ),
      query<{ paise: string | null }>(
        `SELECT COALESCE(SUM(amount_paise), 0)::bigint AS paise FROM funnel_events
         WHERE tenant_id = $1 AND created_at >= $2 AND kind = 'PAID'`,
        [tenant.id, since]
      ),
      query<{ rule_id: string; kind: string; n: number; paise: string }>(
        `SELECT rule_id, kind, COUNT(*)::int AS n, COALESCE(SUM(amount_paise), 0)::bigint AS paise
         FROM funnel_events
         WHERE tenant_id = $1 AND created_at >= $2 AND rule_id IS NOT NULL
         GROUP BY rule_id, kind`,
        [tenant.id, since]
      ),
      query<{ rule_id: string; n: number }>(
        `SELECT rule_id, COUNT(*)::int AS n FROM comments
         WHERE tenant_id = $1 AND created_at >= $2 AND rule_id IS NOT NULL GROUP BY rule_id`,
        [tenant.id, since]
      ),
      query<{ day: string; kind: string; n: number }>(
        `SELECT to_char((created_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS day, kind, COUNT(*)::int AS n
         FROM funnel_events
         WHERE tenant_id = $1 AND created_at >= $2 AND kind IN ('COMMENT', 'DM_SENT', 'LINK_CLICK', 'LEAD', 'PAID')
         GROUP BY 1, 2 ORDER BY 1`,
        [tenant.id, since]
      ),
      query<{ id: string; name: string; trigger_keyword: string }>(
        `SELECT id, name, trigger_keyword FROM automation_rules WHERE tenant_id = $1`,
        [tenant.id]
      ),
    ]);

    const total: Record<string, number> = Object.fromEntries(KINDS.map((k) => [k, 0]));
    for (const r of totals.rows) total[r.kind] = r.n;

    const byRule = new Map<string, Record<string, number>>();
    const row = (id: string) => {
      if (!byRule.has(id)) byRule.set(id, { COMMENT: 0, DM_SENT: 0, LINK_CLICK: 0, LEAD: 0, CHECKOUT_STARTED: 0, PAID: 0, revenue_paise: 0 });
      return byRule.get(id)!;
    };
    for (const r of ruleComments.rows) row(r.rule_id).COMMENT = r.n;
    for (const r of perRule.rows) {
      const x = row(r.rule_id);
      x[r.kind] = r.n;
      if (r.kind === "PAID") x.revenue_paise = Number(r.paise);
    }
    const names = new Map(rules.rows.map((r) => [r.id, r.name || r.trigger_keyword]));
    const campaigns = [...byRule.entries()]
      .map(([id, v]) => ({ ...v, rule_id: id, name: names.get(id) ?? "(deleted campaign)" }) as Record<string, number> & { rule_id: string; name: string })
      .sort((a, b) => (b.DM_SENT ?? 0) - (a.DM_SENT ?? 0));

    const dailyMap = new Map<string, Record<string, number>>();
    for (const r of daily.rows) {
      if (!dailyMap.has(r.day)) dailyMap.set(r.day, { COMMENT: 0, DM_SENT: 0, LINK_CLICK: 0, LEAD: 0, PAID: 0 });
      dailyMap.get(r.day)![r.kind] = r.n;
    }

    return NextResponse.json({
      ok: true,
      days,
      totals: total,
      revenue_paise: Number(revenue.rows[0]?.paise ?? 0),
      campaigns,
      daily: [...dailyMap.entries()].map(([day, v]) => ({ day, ...v })),
    });
  } catch (err) {
    return fail(err);
  }
}
