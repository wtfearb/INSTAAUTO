import { NextRequest, NextResponse } from "next/server";
import { paymentGateway } from "@/lib/config";
import { applyPaymentUpdate, findOrderForBuyer } from "@/lib/orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Test payments only: the "Pay (test)" and "Fail (test)" buttons. Off unless PAYMENT_GATEWAY=stub. */
export async function POST(req: NextRequest) {
  let gateway: string;
  try {
    gateway = paymentGateway();
  } catch {
    gateway = "";
  }
  if (gateway !== "stub") return NextResponse.json({ ok: false, error: "Not available" }, { status: 404 });

  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const order = await findOrderForBuyer(String(b.public_id ?? ""), typeof b.access_key === "string" ? b.access_key : null);
  if (!order || order.gateway !== "stub" || !order.gateway_order_id) {
    return NextResponse.json({ ok: false, error: "Order not found" }, { status: 404 });
  }
  const paid = b.outcome === "paid";
  const result = await applyPaymentUpdate("stub", {
    gatewayOrderId: order.gateway_order_id,
    paymentId: paid ? `stubpay_${order.public_id}` : null,
    status: paid ? "PAID" : "FAILED",
    amountPaise: order.amount_paise,
  });
  return NextResponse.json({ ok: true, result });
}
