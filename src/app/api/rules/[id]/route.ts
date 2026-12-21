import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { AutomationRuleRow } from "@/db/types";
import { parseFlow } from "@/lib/flow";
import { getPrimaryTenant } from "@/lib/tenant";
import { bool, destination, errorResponse, InputError, int, isoDate, str, uuidOrNull } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EDITABLE: Record<string, (v: unknown) => unknown> = {
  name: (v) => str(v, "name", { max: 80 }) ?? "",
  is_active: (v) => bool(v, "is_active"),
  auto_send: (v) => bool(v, "auto_send"),
  once_per_user: (v) => bool(v, "once_per_user"),
  match_type: (v) => {
    const m = str(v, "match_type", { required: true })!;
    if (!["EXACT", "CONTAINS", "STARTS_WITH", "REGEX", "ANY"].includes(m)) {
      throw new InputError("match_type is not valid");
    }
    return m;
  },
  trigger_keyword: (v) => str(v, "trigger_keyword", { max: 200 }),
  dm_text: (v) => str(v, "dm_text", { max: 900, required: true }),
  followup_text: (v) => str(v, "followup_text", { max: 900 }),
  quick_reply_label: (v) => str(v, "quick_reply_label", { max: 20 }),
  media_id: (v) => str(v, "media_id", { max: 64 }),
  product_id: (v) => uuidOrNull(v, "product_id"),
  destination_url: (v) => destination(v, "Where buyers go"),
  max_per_hour: (v) => int(v, "max_per_hour", 1, 750),
  starts_at: (v) => isoDate(v, "starts_at"),
  ends_at: (v) => isoDate(v, "ends_at"),
};

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const tenant = await getPrimaryTenant();
    const body = (await req.json()) as Record<string, unknown>;
    const sets: string[] = [];
    const vals: unknown[] = [id, tenant?.id ?? null];
    for (const [key, parse] of Object.entries(EDITABLE)) {
      if (key in body) {
        vals.push(parse(body[key]));
        sets.push(`${key} = $${vals.length}`);
      }
    }
    if (Array.isArray(body.public_reply_variants)) {
      vals.push(
        JSON.stringify(
          body.public_reply_variants.map((v) => str(v, "public reply", { max: 300 })).filter(Boolean)
        )
      );
      sets.push(`public_reply_variants = $${vals.length}::jsonb`);
    }
    if ("flow" in body) {
      // null turns the campaign back into a plain first DM.
      vals.push(body.flow === null ? null : JSON.stringify(parseFlow(body.flow)));
      sets.push(`flow = $${vals.length}::jsonb`);
    }
    if (sets.length === 0) throw new InputError("Nothing to change");
    const res = await query<AutomationRuleRow>(
      `UPDATE automation_rules SET ${sets.join(", ")}, updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2 RETURNING *`,
      vals
    );
    if (res.rows.length === 0) {
      return NextResponse.json({ ok: false, error: "Campaign not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, rule: res.rows[0] });
  } catch (err) {
    const { status, body } = errorResponse(err);
    return NextResponse.json(body, { status });
  }
}

export async function DELETE(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const tenant = await getPrimaryTenant();
  const res = await query<{ id: string }>(
    `DELETE FROM automation_rules WHERE id = $1 AND tenant_id = $2 RETURNING id`,
    [id, tenant?.id ?? null]
  );
  if (res.rows.length === 0) {
    return NextResponse.json({ ok: false, error: "Campaign not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true, deletedId: id });
}
