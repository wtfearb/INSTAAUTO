import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { AutomationRuleRow, MatchType } from "@/db/types";
import { getPrimaryTenant } from "@/lib/tenant";
import { bool, destination, errorResponse, InputError, int, isoDate, str, uuidOrNull } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_MATCH_TYPES = new Set<MatchType>(["EXACT", "CONTAINS", "STARTS_WITH", "REGEX", "ANY"]);

export async function GET() {
  const tenant = await getPrimaryTenant();
  const res = await query<AutomationRuleRow>(
    `SELECT * FROM automation_rules WHERE tenant_id = $1 ORDER BY created_at DESC`,
    [tenant?.id ?? null]
  );
  return NextResponse.json({ ok: true, rules: res.rows });
}

/** Campaign = one post (or all posts) + keyword + first DM + optional follow-up and product. */
export async function POST(req: NextRequest) {
  try {
    const tenant = await getPrimaryTenant();
    if (!tenant) {
      throw new InputError("Connect the Instagram account first");
    }
    const b = (await req.json()) as Record<string, unknown>;
    const matchType = (str(b.match_type, "match_type") ?? "CONTAINS") as MatchType;
    if (!VALID_MATCH_TYPES.has(matchType)) throw new InputError("match_type is not valid");
    const keyword = str(b.trigger_keyword, "trigger_keyword", { max: 200 });
    if (matchType !== "ANY" && !keyword) throw new InputError("Add a keyword, or choose 'any comment'");
    if (matchType === "REGEX" && keyword) {
      try {
        new RegExp(keyword, "i");
      } catch {
        throw new InputError("The pattern is not a valid regular expression");
      }
    }
    const dmText = str(b.dm_text, "dm_text", { required: true, max: 900 })!;
    const followup = str(b.followup_text, "followup_text", { max: 900 });
    const quickLabel = str(b.quick_reply_label, "quick_reply_label", { max: 20 });
    if (followup && !quickLabel) throw new InputError("Add a button label (up to 20 characters) for the follow-up");
    const variants = Array.isArray(b.public_reply_variants)
      ? b.public_reply_variants
          .map((v) => str(v, "public reply", { max: 300 }))
          .filter((v): v is string => Boolean(v))
      : [];
    const productId = uuidOrNull(b.product_id, "product_id");
    if (productId) {
      const p = await query(`SELECT 1 FROM products WHERE id = $1 AND tenant_id = $2`, [productId, tenant.id]);
      if (p.rows.length === 0) throw new InputError("That product does not exist");
    }

    const res = await query<AutomationRuleRow>(
      `INSERT INTO automation_rules (
         tenant_id, name, media_id, trigger_keyword, match_type, dm_text, followup_text,
         quick_reply_label, public_reply_variants, product_id, auto_send, once_per_user,
         max_per_hour, starts_at, ends_at, is_active, destination_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17)
       RETURNING *`,
      [
        tenant.id,
        str(b.name, "name", { max: 80 }) ?? "",
        str(b.media_id, "media_id", { max: 64 }),
        keyword ?? "*",
        matchType,
        dmText,
        followup,
        quickLabel,
        JSON.stringify(variants),
        productId,
        bool(b.auto_send, "auto_send") ?? true,
        bool(b.once_per_user, "once_per_user") ?? true,
        int(b.max_per_hour, "max_per_hour", 1, 750),
        isoDate(b.starts_at, "starts_at"),
        isoDate(b.ends_at, "ends_at"),
        bool(b.is_active, "is_active") ?? true,
        destination(b.destination_url, "Where buyers go"),
      ]
    );
    return NextResponse.json({ ok: true, rule: res.rows[0] }, { status: 201 });
  } catch (err) {
    const { status, body } = errorResponse(err);
    return NextResponse.json(body, { status });
  }
}
