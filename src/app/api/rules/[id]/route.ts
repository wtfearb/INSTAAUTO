import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { AutomationRuleRow } from "@/db/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const body = (await req.json()) as {
    is_active?: boolean;
    dm_text?: string;
    trigger_keyword?: string;
  };

  const res = await query<AutomationRuleRow>(
    `UPDATE automation_rules
     SET is_active = COALESCE($2, is_active),
         dm_text = COALESCE($3, dm_text),
         trigger_keyword = COALESCE($4, trigger_keyword),
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      id,
      typeof body.is_active === "boolean" ? body.is_active : null,
      body.dm_text?.trim() || null,
      body.trigger_keyword?.trim() || null,
    ]
  );

  if (res.rows.length === 0) {
    return NextResponse.json({ error: "Rule not found" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, rule: res.rows[0] });
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const res = await query<{ id: string }>(
    `DELETE FROM automation_rules WHERE id = $1 RETURNING id`,
    [id]
  );

  if (res.rows.length === 0) {
    return NextResponse.json({ error: "Rule not found" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, deletedId: id });
}
