import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { AutomationRuleRow } from "@/db/types";
import { readJson } from "@/lib/admin";
import { parseFlow } from "@/lib/flow";
import { checkDates, checkKeyword, checkPlainDm, checkProduct, parseMatchType, parseOrderText, parseReminderMinutes, parseReminderText } from "@/lib/rule-input";
import { getPrimaryTenant } from "@/lib/tenant";
import { bool, destination, errorResponse, InputError, int, isoDate, requireId, str, uuidOrNull } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function onOff(v: unknown, field: string): boolean {
  const b = bool(v, field);
  if (b === null) throw new InputError(`${field} must be true or false`);
  return b;
}

const PLAIN_DM_PARTS = ["dm_text", "followup_text", "quick_reply_label", "destination_url", "product_id", "flow"];

const EDITABLE: Record<string, (v: unknown) => unknown> = {
  name: (v) => str(v, "name", { max: 80 }) ?? "",
  is_active: (v) => onOff(v, "is_active"),
  auto_send: (v) => onOff(v, "auto_send"),
  once_per_user: (v) => onOff(v, "once_per_user"),
  match_phrases: (v) => onOff(v, "match_phrases"),
  match_type: parseMatchType,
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
  order_text: parseOrderText,
  reminder_text: parseReminderText,
  reminder_minutes: parseReminderMinutes,
};

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const id = requireId((await context.params).id);
    const tenant = await getPrimaryTenant();
    const body = await readJson(req);
    const changes: Partial<AutomationRuleRow> = {};
    for (const [key, parse] of Object.entries(EDITABLE)) {
      if (key in body) Object.assign(changes, { [key]: parse(body[key]) });
    }
    const flow = "flow" in body ? (body.flow === null ? null : parseFlow(body.flow)) : undefined;

    // Check the campaign as it will be after the edit, but only the parts this edit touches, so
    // an older campaign can still be switched off.
    const current = (
      await query<AutomationRuleRow>(`SELECT * FROM automation_rules WHERE id = $1 AND tenant_id = $2`, [id, tenant?.id ?? null])
    ).rows[0];
    if (!current || !tenant) {
      return NextResponse.json({ ok: false, error: "Campaign not found" }, { status: 404 });
    }
    const next = { ...current, ...changes };
    if ("match_type" in changes || "trigger_keyword" in changes) {
      changes.trigger_keyword = checkKeyword(next.match_type, next.trigger_keyword);
    }
    if ("starts_at" in changes || "ends_at" in changes) checkDates(next);
    const plain = flow === undefined ? !current.flow : flow === null;
    if (plain && PLAIN_DM_PARTS.some((k) => k in body)) checkPlainDm(next);
    if ("product_id" in changes) await checkProduct(next.product_id, tenant.id);

    const sets: string[] = [];
    const vals: unknown[] = [id, tenant.id];
    for (const [key, value] of Object.entries(changes)) {
      vals.push(value);
      sets.push(`${key} = $${vals.length}`);
    }
    if (Array.isArray(body.public_reply_variants)) {
      vals.push(
        JSON.stringify(
          body.public_reply_variants.map((v) => str(v, "public reply", { max: 300 })).filter(Boolean)
        )
      );
      sets.push(`public_reply_variants = $${vals.length}::jsonb`);
    }
    if (flow !== undefined) {
      // null turns the campaign back into a plain first DM.
      vals.push(flow === null ? null : JSON.stringify(flow));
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
  try {
    const id = requireId((await context.params).id);
    const tenant = await getPrimaryTenant();
    const res = await query<{ id: string }>(
      `DELETE FROM automation_rules WHERE id = $1 AND tenant_id = $2 RETURNING id`,
      [id, tenant?.id ?? null]
    );
    if (res.rows.length === 0) {
      return NextResponse.json({ ok: false, error: "Campaign not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, deletedId: id });
  } catch (err) {
    const { status, body } = errorResponse(err);
    return NextResponse.json(body, { status });
  }
}
