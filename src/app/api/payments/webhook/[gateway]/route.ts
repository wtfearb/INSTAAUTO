import { NextRequest, NextResponse } from "next/server";
import { applyPaymentUpdate } from "@/lib/orders";
import { providerFor } from "@/lib/payments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Payment webhooks from the client's own Razorpay or Cashfree account:
 *   /api/payments/webhook/razorpay  (events: order.paid, payment.captured, payment.failed)
 *   /api/payments/webhook/cashfree  (PAYMENT_SUCCESS_WEBHOOK, PAYMENT_FAILED_WEBHOOK)
 * Signatures are checked on the raw body. Bad signatures get 401 and change nothing.
 * Retries are safe: applying the same result twice does nothing the second time.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ gateway: string }> }) {
  const gateway = (await ctx.params).gateway;
  if (gateway !== "razorpay" && gateway !== "cashfree") {
    return NextResponse.json({ ok: false, error: "Unknown gateway" }, { status: 404 });
  }
  const raw = await req.text();
  let update;
  try {
    update = providerFor(gateway).parseWebhook(raw, req.headers);
  } catch (err) {
    console.error(`${gateway} webhook rejected:`, err);
    return NextResponse.json({ ok: false, error: "Invalid signature" }, { status: 401 });
  }
  if (!update || update.status === "PENDING") return NextResponse.json({ ok: true, ignored: true });

  try {
    const result = await applyPaymentUpdate(gateway, update);
    if (result === "amount_mismatch") console.error(`${gateway} webhook: amount mismatch for ${update.gatewayOrderId}`);
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    console.error(`${gateway} webhook failed:`, err);
    // 500 makes the gateway retry later.
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
