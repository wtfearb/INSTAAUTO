import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { AutomationRuleRow, MatchType } from "@/db/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_MATCH_TYPES = new Set<MatchType>([
  "EXACT",
  "CONTAINS",
  "STARTS_WITH",
  "REGEX",
  "ANY",
]);

export async function GET() {
  const res = await query<AutomationRuleRow>(
    `SELECT * FROM automation_rules ORDER BY created_at DESC`
  );
  return NextResponse.json({ ok: true, rules: res.rows });
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      tenant_id?: string;
      media_id?: string | null;
      trigger_keyword?: string;
      match_type?: MatchType;
      dm_text?: string;
      quick_reply_label?: string | null;
      public_reply_variants?: string[];
      is_active?: boolean;
    };

    let tenantId = body.tenant_id?.trim();
    if (!tenantId) {
      const tRes = await query<{ id: string }>(
        `SELECT id FROM tenants ORDER BY created_at ASC LIMIT 1`
      );
      tenantId = tRes.rows[0]?.id;
    }

    if (!tenantId) {
      return NextResponse.json(
        { error: "No connected tenant found. Connect an IG account or set IG_ACCOUNT_ID + META_ACCESS_TOKEN." },
        { status: 400 }
      );
    }

    const matchType: MatchType =
      body.match_type && VALID_MATCH_TYPES.has(body.match_type)
        ? body.match_type
        : "CONTAINS";

    const triggerKeyword = (body.trigger_keyword ?? "").trim();
    const dmText = (body.dm_text ?? "").trim();

    if (!dmText) {
      return NextResponse.json(
        { error: "dm_text is required" },
        { status: 400 }
      );
    }

    if (matchType !== "ANY" && !triggerKeyword) {
      return NextResponse.json(
        { error: "trigger_keyword is required unless match_type is ANY" },
        { status: 400 }
      );
    }

    const variants = Array.isArray(body.public_reply_variants)
      ? body.public_reply_variants
          .map((v) => v.trim())
          .filter((v) => v.length > 0)
      : [];

    const res = await query<AutomationRuleRow>(
      `INSERT INTO automation_rules (
         tenant_id, media_id, trigger_keyword, match_type, dm_text,
         quick_reply_label, public_reply_variants, is_active
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
       RETURNING *`,
      [
        tenantId,
        body.media_id?.trim() || null,
        triggerKeyword || "*",
        matchType,
        dmText,
        body.quick_reply_label?.trim() || null,
        JSON.stringify(variants),
        body.is_active ?? true,
      ]
    );

    return NextResponse.json({ ok: true, rule: res.rows[0] }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to create rule";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
