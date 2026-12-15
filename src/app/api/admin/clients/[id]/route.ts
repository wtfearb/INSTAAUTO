import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import { fail, readJson } from "@/lib/admin";
import { InputError, int, str, uuidOrNull } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUSES = ["REQUESTED", "ONBOARDING", "LIVE", "PAUSED", "CLOSED"];

const EDITABLE: Record<string, (v: unknown) => unknown> = {
  status: (v) => {
    const s = str(v, "status", { required: true })!;
    if (!STATUSES.includes(s)) throw new InputError("status is not valid");
    return s;
  },
  price_note: (v) => str(v, "price_note", { max: 200 }),
  monthly_price_paise: (v) => int(v, "monthly_price_paise", 0, 10_000_000),
  next_bill_on: (v) => {
    const s = str(v, "next_bill_on", { max: 10 });
    if (s && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new InputError("next_bill_on must be YYYY-MM-DD");
    return s;
  },
  tenant_id: (v) => uuidOrNull(v, "tenant_id"),
};

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const id = uuidOrNull((await ctx.params).id, "id");
    if (!id) throw new InputError("id is required");
    const body = await readJson(req);
    const sets: string[] = [];
    const vals: unknown[] = [id];
    for (const [key, parse] of Object.entries(EDITABLE)) {
      if (key in body) {
        vals.push(parse(body[key]));
        sets.push(`${key} = $${vals.length}`);
      }
    }
    if (sets.length === 0) throw new InputError("Nothing to change");
    const res = await query(`UPDATE clients SET ${sets.join(", ")}, updated_at = NOW() WHERE id = $1 RETURNING *`, vals);
    if (res.rows.length === 0) return NextResponse.json({ ok: false, error: "Client not found" }, { status: 404 });
    return NextResponse.json({ ok: true, client: res.rows[0] });
  } catch (err) {
    return fail(err);
  }
}
