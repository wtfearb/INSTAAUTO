import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import { publicBaseUrl, storeEnabled } from "@/lib/config";
import { isLinkPreview, logFunnelEvent } from "@/lib/funnel";
import { cleanToken } from "@/lib/store";
import { safeDestination } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Tracked link from the DM: counts the click, remembers the token for 30 days (so a later
 * purchase is credited to the campaign), and sends the buyer to the product page, or, with the
 * store off, to the seller's own website or WhatsApp. Link previews get the same page, uncounted.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const base = publicBaseUrl(req.nextUrl.origin);
  const token = cleanToken((await ctx.params).token);
  if (!token) return NextResponse.redirect(`${base}/`, 302);

  const isClick = !isLinkPreview(req);
  const res = await query<{
    tenant_id: string;
    product_id: string | null;
    rule_id: string | null;
    slug: string | null;
    destination_url: string | null;
  }>(
    `UPDATE tracked_links l
     SET click_count = l.click_count + $2::int,
         first_clicked_at = CASE WHEN $2::int = 1 THEN COALESCE(l.first_clicked_at, NOW()) ELSE l.first_clicked_at END,
         last_clicked_at = CASE WHEN $2::int = 1 THEN NOW() ELSE l.last_clicked_at END
     WHERE l.token = $1
     RETURNING l.tenant_id, l.product_id, l.rule_id, l.destination_url,
       (SELECT p.slug FROM products p WHERE p.id = l.product_id AND p.is_active) AS slug`,
    [token, isClick ? 1 : 0]
  );
  const link = res.rows[0];
  if (!link) return NextResponse.redirect(`${base}/`, 302);

  if (isClick) {
    await logFunnelEvent({
      tenantId: link.tenant_id,
      kind: "LINK_CLICK",
      ruleId: link.rule_id,
      productId: link.product_id,
      linkToken: token,
    }).catch((err) => console.error("LINK_CLICK log failed:", err));
  }

  const external = safeDestination(link.destination_url);
  const target =
    storeEnabled() && link.slug ? `${base}/p/${link.slug}?t=${token}` : external ?? `${base}/`;
  const out = NextResponse.redirect(target, 302);
  out.cookies.set("ia_link", token, {
    httpOnly: true,
    sameSite: "lax",
    secure: base.startsWith("https://"),
    maxAge: 60 * 60 * 24 * 30,
    path: "/",
  });
  out.headers.set("Cache-Control", "no-store");
  return out;
}
