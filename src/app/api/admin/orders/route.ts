import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { OrderRow } from "@/db/types";
import { fail, requireTenant } from "@/lib/admin";
import { InputError, int } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Orders list for the owner: ?status=PAID&limit=50. Shows which Instagram user and campaign led to it. */
export async function GET(req: NextRequest) {
  try {
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;
    const status = req.nextUrl.searchParams.get("status");
    if (status && !["CREATED", "PAID", "FAILED", "REFUNDED"].includes(status)) throw new InputError("Unknown status");
    const limit = int(req.nextUrl.searchParams.get("limit"), "limit", 1, 200) ?? 50;
    const values: unknown[] = [tenant.id, limit];
    if (status) values.push(status);
    const res = await query<OrderRow & { ig_username: string | null; rule_name: string | null }>(
      `SELECT o.id, o.public_id, o.product_title, o.buyer_name, o.buyer_email, o.buyer_phone, o.amount_paise,
              o.currency, o.gateway, o.gateway_order_id, o.gateway_payment_id, o.status, o.paid_at, o.created_at,
              l.username AS ig_username, COALESCE(NULLIF(r.name, ''), r.trigger_keyword) AS rule_name
       FROM orders o
       LEFT JOIN tracked_links l ON l.token = o.link_token
       LEFT JOIN automation_rules r ON r.id = l.rule_id
       WHERE o.tenant_id = $1 ${status ? "AND o.status = $3" : ""}
       ORDER BY o.created_at DESC
       LIMIT $2`,
      values
    );
    return NextResponse.json({ ok: true, orders: res.rows });
  } catch (err) {
    return fail(err);
  }
}
