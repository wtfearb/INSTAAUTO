import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { AutomationRuleRow } from "@/db/types";
import { readJson } from "@/lib/admin";
import { describeMessage, parseFlow, type Flow } from "@/lib/flow";
import { checkDates, checkKeyword, checkPlainDm, checkProduct, parseMatchType, parseOrderText, parseReminderMinutes, parseReminderText } from "@/lib/rule-input";
import { getPrimaryTenant } from "@/lib/tenant";
import { bool, destination, errorResponse, InputError, int, isoDate, str, uuidOrNull } from "@/lib/validate";
import { orderSecret } from "@/lib/website-orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const tenant = await getPrimaryTenant();
  const res = await query<AutomationRuleRow>(
    `SELECT * FROM automation_rules WHERE tenant_id = $1 ORDER BY created_at DESC`,
    [tenant?.id ?? null]
  );
  return NextResponse.json({ ok: true, rules: res.rows, ordersConnected: Boolean(orderSecret()) });
}

/** Campaign = one post (or all posts) + keyword + first DM + optional follow-up and product. */
export async function POST(req: NextRequest) {
  try {
    const tenant = await getPrimaryTenant();
    if (!tenant) {
      throw new InputError("Connect the Instagram account first");
    }
    const b = await readJson(req);
    const matchType = parseMatchType(b.match_type ?? "CONTAINS");
    const keyword = checkKeyword(matchType, str(b.trigger_keyword, "trigger_keyword", { max: 200 }));
    // A conversation flow (buttons, cards, steps) replaces the plain first DM when given.
    const flow = b.flow === undefined || b.flow === null ? null : parseFlow(b.flow);
    const dmText = flow
      ? (str(b.dm_text, "dm_text", { max: 900 }) ?? flowSummary(flow))
      : str(b.dm_text, "dm_text", { required: true, max: 900 })!;
    const followup = flow ? null : str(b.followup_text, "followup_text", { max: 900 });
    const quickLabel = str(b.quick_reply_label, "quick_reply_label", { max: 20 });
    const variants = Array.isArray(b.public_reply_variants)
      ? b.public_reply_variants
          .map((v) => str(v, "public reply", { max: 300 }))
          .filter((v): v is string => Boolean(v))
      : [];
    const productId = uuidOrNull(b.product_id, "product_id");
    await checkProduct(productId, tenant.id);
    const destinationUrl = destination(b.destination_url, "Where buyers go");
    if (!flow) {
      checkPlainDm({
        dm_text: dmText, followup_text: followup, quick_reply_label: quickLabel,
        destination_url: destinationUrl, product_id: productId,
      });
    }

    const dates = { starts_at: isoDate(b.starts_at, "starts_at"), ends_at: isoDate(b.ends_at, "ends_at") };
    checkDates(dates);

    const res = await query<AutomationRuleRow>(
      `INSERT INTO automation_rules (
         tenant_id, name, media_id, trigger_keyword, match_type, dm_text, followup_text,
         quick_reply_label, public_reply_variants, product_id, auto_send, once_per_user,
         max_per_hour, starts_at, ends_at, is_active, destination_url, flow, match_phrases,
         order_text, reminder_text, reminder_minutes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19,$20,$21,$22)
       RETURNING *`,
      [
        tenant.id,
        str(b.name, "name", { max: 80 }) ?? "",
        str(b.media_id, "media_id", { max: 64 }),
        keyword,
        matchType,
        dmText,
        followup,
        quickLabel,
        JSON.stringify(variants),
        productId,
        bool(b.auto_send, "auto_send") ?? true,
        bool(b.once_per_user, "once_per_user") ?? true,
        int(b.max_per_hour, "max_per_hour", 1, 750),
        dates.starts_at,
        dates.ends_at,
        bool(b.is_active, "is_active") ?? true,
        destinationUrl,
        flow ? JSON.stringify(flow) : null,
        bool(b.match_phrases, "match_phrases") ?? true,
        parseOrderText(b.order_text),
        parseReminderText(b.reminder_text),
        parseReminderMinutes(b.reminder_minutes),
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
