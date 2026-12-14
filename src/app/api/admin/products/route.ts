import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { ProductRow } from "@/db/types";
import { fail, readJson, requireTenant } from "@/lib/admin";
import { parseProduct } from "@/lib/product-input";
import { InputError } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;
    const res = await query<ProductRow & { orders_paid: number; revenue_paise: string }>(
      `SELECT p.*,
              COALESCE(o.paid, 0)::int AS orders_paid,
              COALESCE(o.revenue, 0)::bigint AS revenue_paise
       FROM products p
       LEFT JOIN (
         SELECT product_id, COUNT(*) AS paid, SUM(amount_paise) AS revenue
         FROM orders WHERE tenant_id = $1 AND status = 'PAID' GROUP BY product_id
       ) o ON o.product_id = p.id
       WHERE p.tenant_id = $1
       ORDER BY p.created_at DESC`,
      [tenant.id]
    );
    return NextResponse.json({ ok: true, products: res.rows.map((r) => ({ ...r, revenue_paise: Number(r.revenue_paise) })) });
  } catch (err) {
    return fail(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;
    const p = parseProduct(await readJson(req), false);
    const cols = Object.keys(p);
    const res = await query<ProductRow>(
      `INSERT INTO products (tenant_id, ${cols.join(", ")})
       VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")})
       ON CONFLICT (tenant_id, slug) DO NOTHING
       RETURNING *`,
      [tenant.id, ...cols.map((c) => p[c])]
    );
    if (res.rows.length === 0) throw new InputError("Another product already uses this link name");
    return NextResponse.json({ ok: true, product: res.rows[0] }, { status: 201 });
  } catch (err) {
    return fail(err);
  }
}
