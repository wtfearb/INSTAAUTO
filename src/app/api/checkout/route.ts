import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import { orderUrl, startCheckout } from "@/lib/orders";
import { activeProductBySlug, cleanToken, digitsOnly, loadStore } from "@/lib/store";
import { errorResponse, InputError, str } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Starts a checkout: validates the buyer, creates our order and the gateway order on the
 * client's own payment account, and returns what the browser needs to open payment.
 */
export async function POST(req: NextRequest) {
  try {
    let b: Record<string, unknown>;
    try {
      b = (await req.json()) as Record<string, unknown>;
    } catch {
      throw new InputError("Send the form as JSON");
    }
    const store = await loadStore();
    if (!store) throw new InputError("This store isn't set up yet");

    const slug = str(b.slug, "Product", { required: true, max: 60 })!;
    const product = await activeProductBySlug(store.tenant.id, slug);
    if (!product) return NextResponse.json({ ok: false, error: "This product isn't available" }, { status: 404 });

    const name = str(b.name, "Name", { required: true, max: 80 })!;
    const email = str(b.email, "Email", { required: true, max: 120 })!.toLowerCase();
    if (!EMAIL_RE.test(email)) throw new InputError("Enter a valid email address");
    let phone = digitsOnly(str(b.phone, "Phone", { required: true, max: 20 }));
    if (phone.length === 12 && phone.startsWith("91")) phone = phone.slice(2);
    if (!/^[6-9]\d{9}$/.test(phone)) throw new InputError("Enter a 10-digit Indian mobile number");

    // Simple abuse guard: at most 10 unpaid orders per phone number in 30 minutes.
    const recent = await query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM orders
       WHERE tenant_id = $1 AND buyer_phone = $2 AND status <> 'PAID' AND created_at > NOW() - INTERVAL '30 minutes'`,
      [store.tenant.id, phone]
    );
    if ((recent.rows[0]?.n ?? 0) >= 10) {
      return NextResponse.json({ ok: false, error: "Too many attempts. Please wait a few minutes." }, { status: 429 });
    }

    const token = cleanToken(typeof b.t === "string" ? b.t : null) ?? cleanToken(req.cookies.get("ia_link")?.value);
    const { order, client } = await startCheckout(store.tenant, product, { name, email, phone }, token);
    return NextResponse.json({
      ok: true,
      public_id: order.public_id,
      order_url: orderUrl(order),
      access_key: order.access_key,
      client,
    });
  } catch (err) {
    const { status, body } = errorResponse(err);
    if (status === 500) console.error("checkout:", err);
    return NextResponse.json(
      status === 500 ? { ok: false, error: "Payment couldn't be started. Please try again." } : body,
      { status }
    );
  }
}
