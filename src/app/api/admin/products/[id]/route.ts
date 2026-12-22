import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { ProductRow } from "@/db/types";
import { fail, readJson, requireTenant } from "@/lib/admin";
import { checkDelivery, parseProduct } from "@/lib/product-input";
import { InputError, uuidOrNull } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;
    const id = uuidOrNull((await ctx.params).id, "id");
    if (!id) throw new InputError("Unknown product");
    const body = await readJson(req);
    const current = (await query<ProductRow>(`SELECT * FROM products WHERE tenant_id = $1 AND id = $2`, [tenant.id, id])).rows[0];
    if (!current) return NextResponse.json({ ok: false, error: "Product not found" }, { status: 404 });
    const p = parseProduct("slug" in body && !("title" in body) ? { ...body, title: current.title } : body, true);
    const cols = Object.keys(p);
    if (cols.length === 0) throw new InputError("Nothing to change");
    if ("delivery_type" in p || "delivery_url" in p) checkDelivery({ ...current, ...p });
    const res = await query<ProductRow>(
      `UPDATE products SET ${cols.map((c, i) => `${c} = $${i + 3}`).join(", ")}, updated_at = NOW()
       WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      [tenant.id, id, ...cols.map((c) => p[c])]
    );
    if (res.rows.length === 0) return NextResponse.json({ ok: false, error: "Product not found" }, { status: 404 });
    return NextResponse.json({ ok: true, product: res.rows[0] });
  } catch (err) {
    if (err instanceof Error && /duplicate key/.test(err.message)) {
      return fail(new InputError("Another product already uses this link name"));
    }
    return fail(err);
  }
}

/** Products with orders are hidden instead of deleted, so order history keeps its product. */
export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;
    const id = uuidOrNull((await ctx.params).id, "id");
    if (!id) throw new InputError("Unknown product");
    const orders = await query(`SELECT 1 FROM orders WHERE product_id = $1 LIMIT 1`, [id]);
    if (orders.rows.length > 0) {
      await query(`UPDATE products SET is_active = FALSE, updated_at = NOW() WHERE tenant_id = $1 AND id = $2`, [tenant.id, id]);
      return NextResponse.json({ ok: true, hidden: true });
    }
    const res = await query(`DELETE FROM products WHERE tenant_id = $1 AND id = $2`, [tenant.id, id]);
    if (res.rowCount === 0) return NextResponse.json({ ok: false, error: "Product not found" }, { status: 404 });
    return NextResponse.json({ ok: true, deleted: true });
  } catch (err) {
    return fail(err);
  }
}
