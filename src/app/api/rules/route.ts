import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { AutomationRuleRow, MatchType } from "@/db/types";
import { describeMessage, parseFlow, type Flow } from "@/lib/flow";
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
    // A conversation flow (buttons, cards, steps) replaces the plain first DM when given.
    const flow = b.flow === undefined || b.flow === null ? null : parseFlow(b.flow);
    const dmText = flow
      ? (str(b.dm_text, "dm_text", { max: 900 }) ?? flowSummary(flow))
      : str(b.dm_text, "dm_text", { required: true, max: 900 })!;
    const followup = flow ? null : str(b.followup_text, "followup_text", { max: 900 });
    const quickLabel = str(b.quick_reply_label, "quick_reply_label", { max: 20 });
    if (!flow && followup && !quickLabel) throw new InputError("Add a button label (up to 20 characters) for the follow-up");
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
         max_per_hour, starts_at, ends_at, is_active, destination_url, flow)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb)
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
        flow ? JSON.stringify(flow) : null,
      ]
    );
    return NextResponse.json({ ok: true, rule: res.rows[0] }, { status: 201 });
  } catch (err) {
    const { status, body } = errorResponse(err);
    return NextResponse.json(body, { status });
  }
}

/** The first message's words, kept in dm_text so lists and history read well. */
function flowSummary(flow: Flow): string {
  const first = flow.steps.find((st) => st.id === flow.start)?.blocks[0];
  if (!first) return "Conversation";
  if (first.type === "text") return first.text.slice(0, 900);
  if (first.type === "cards") {
    return describeMessage({
      attachment: { type: "template", payload: { template_type: "generic", elements: first.cards } },
    });
  }
  return "[picture]";
}
