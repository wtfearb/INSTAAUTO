import { NextRequest, NextResponse } from "next/server";
import { applyPaymentUpdate } from "@/lib/orders";
import { verifyRazorpayPaymentSignature } from "@/lib/payments/razorpay";
import { str } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Razorpay Checkout's success handler posts here. The signature proves Razorpay captured or
 * authorised this payment for our server-created order, whose amount Razorpay fixed.
 * The webhook does the same thing independently, so either one arriving is enough.
 */
export async function POST(req: NextRequest) {
  try {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const orderId = str(b.razorpay_order_id, "order", { required: true, max: 60 })!;
    const paymentId = str(b.razorpay_payment_id, "payment", { required: true, max: 60 })!;
    const signature = str(b.razorpay_signature, "signature", { required: true, max: 200 })!;
    if (!verifyRazorpayPaymentSignature(orderId, paymentId, signature)) {
      return NextResponse.json({ ok: false, error: "Payment could not be verified" }, { status: 400 });
    }
    const result = await applyPaymentUpdate("razorpay", {
      gatewayOrderId: orderId,
      paymentId,
      status: "PAID",
      amountPaise: null,
    });
    if (result === "not_found") return NextResponse.json({ ok: false, error: "Order not found" }, { status: 404 });
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    console.error("verify:", err);
    return NextResponse.json({ ok: false, error: "Payment could not be verified" }, { status: 400 });
  }
}
