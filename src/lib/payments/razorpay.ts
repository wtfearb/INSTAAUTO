import crypto from "node:crypto";
import { env, razorpayApiBase, requireEnv } from "@/lib/config";
import { timingSafeEqualStr } from "@/lib/crypto";
import type { CreatedPayment, CreatePaymentInput, PaymentProvider, PaymentUpdate } from "./types";

/**
 * Razorpay Standard Checkout. Docs (read 14 Dec 2026):
 * - POST /v1/orders with Basic auth key_id:key_secret; amount in paise; receipt max 40 chars.
 * - Checkout handler returns razorpay_payment_id, razorpay_order_id, razorpay_signature;
 *   signature = hex HMAC-SHA256(server order_id + "|" + payment_id, key_secret).
 * - Webhook header X-Razorpay-Signature = hex HMAC-SHA256(raw body, webhook secret).
 */
function auth(): string {
  const id = requireEnv("RAZORPAY_KEY_ID");
  const secret = requireEnv("RAZORPAY_KEY_SECRET");
  return `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
}

async function call<T>(path: string, init: RequestInit): Promise<T> {
  const res = await fetch(`${razorpayApiBase()}${path}`, {
    ...init,
    headers: { Authorization: auth(), "Content-Type": "application/json", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: { description?: string } };
  if (!res.ok) {
    throw new Error(`Razorpay: ${json.error?.description ?? `HTTP ${res.status}`}`);
  }
  return json;
}

export function verifyRazorpayPaymentSignature(orderId: string, paymentId: string, signature: string): boolean {
  const expected = crypto
    .createHmac("sha256", requireEnv("RAZORPAY_KEY_SECRET"))
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
  return timingSafeEqualStr(expected, signature);
}

export const razorpay: PaymentProvider = {
  name: "razorpay",

  async createPayment(input: CreatePaymentInput): Promise<CreatedPayment> {
    const order = await call<{ id: string; amount: number; currency: string }>(`/orders`, {
      method: "POST",
      body: JSON.stringify({
        amount: input.amountPaise,
        currency: input.currency,
        receipt: input.publicId.slice(0, 40),
        notes: { public_id: input.publicId },
      }),
    });
    return {
      gatewayOrderId: order.id,
      client: {
        gateway: "razorpay",
        key: requireEnv("RAZORPAY_KEY_ID"),
        order_id: order.id,
        amount: order.amount,
        currency: order.currency,
        name: input.storeName.slice(0, 100),
        description: input.productTitle.slice(0, 250),
        prefill: { name: input.buyer.name, email: input.buyer.email, contact: `+91${input.buyer.phone}` },
      },
    };
  },

  async fetchStatus(gatewayOrderId: string): Promise<PaymentUpdate> {
    const order = await call<{ id: string; status: string; amount_paid: number }>(
      `/orders/${encodeURIComponent(gatewayOrderId)}`,
      { method: "GET" }
    );
    let paymentId: string | null = null;
    if (order.status === "paid") {
      const payments = await call<{ items?: Array<{ id: string; status: string }> }>(
        `/orders/${encodeURIComponent(gatewayOrderId)}/payments`,
        { method: "GET" }
      );
      paymentId = payments.items?.find((p) => p.status === "captured")?.id ?? null;
    }
    return {
      gatewayOrderId,
      paymentId,
      status: order.status === "paid" ? "PAID" : "PENDING",
      amountPaise: order.amount_paid ?? null,
    };
  },

  parseWebhook(rawBody: string, headers: Headers): PaymentUpdate | null {
    const secret = env("RAZORPAY_WEBHOOK_SECRET");
    const sig = headers.get("x-razorpay-signature");
    if (!secret) throw new Error("RAZORPAY_WEBHOOK_SECRET is not set");
    const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
    if (!sig || !timingSafeEqualStr(expected, sig)) throw new Error("Bad Razorpay webhook signature");

    const body = JSON.parse(rawBody) as {
      event?: string;
      payload?: {
        payment?: { entity?: { id?: string; order_id?: string; amount?: number; status?: string } };
        order?: { entity?: { id?: string; amount_paid?: number } };
      };
    };
    const payment = body.payload?.payment?.entity;
    const order = body.payload?.order?.entity;
    if (body.event === "order.paid" && order?.id) {
      return { gatewayOrderId: order.id, paymentId: payment?.id ?? null, status: "PAID", amountPaise: order.amount_paid ?? null };
    }
    if (body.event === "payment.captured" && payment?.order_id) {
      return { gatewayOrderId: payment.order_id, paymentId: payment.id ?? null, status: "PAID", amountPaise: payment.amount ?? null };
    }
    if (body.event === "payment.failed" && payment?.order_id) {
      return { gatewayOrderId: payment.order_id, paymentId: payment.id ?? null, status: "FAILED", amountPaise: null };
    }
    return null;
  },
};
