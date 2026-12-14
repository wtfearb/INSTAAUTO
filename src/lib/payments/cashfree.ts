import crypto from "node:crypto";
import { cashfreeApiBase, env, requireEnv } from "@/lib/config";
import { timingSafeEqualStr } from "@/lib/crypto";
import type { CreatedPayment, CreatePaymentInput, PaymentProvider, PaymentUpdate } from "./types";

/**
 * Cashfree PG. Docs (read 14 Dec 2026):
 * - POST {base}/orders, headers x-client-id, x-client-secret, x-api-version; order_amount in
 *   rupees (2 decimals); customer_details.customer_id (3-50 alphanumeric) and customer_phone
 *   required; response payment_session_id; GET {base}/orders/{order_id} -> order_status PAID.
 * - Webhook: x-webhook-signature = base64 HMAC-SHA256(x-webhook-timestamp + raw body, secret key);
 *   type PAYMENT_SUCCESS_WEBHOOK / PAYMENT_FAILED_WEBHOOK, data.order.order_id, data.payment.*.
 */
function headers(): Record<string, string> {
  return {
    "x-client-id": requireEnv("CASHFREE_APP_ID"),
    "x-client-secret": requireEnv("CASHFREE_SECRET_KEY"),
    "x-api-version": env("CASHFREE_API_VERSION") ?? "2025-01-01",
    "Content-Type": "application/json",
  };
}

async function call<T>(path: string, init: RequestInit): Promise<T> {
  const res = await fetch(`${cashfreeApiBase()}${path}`, {
    ...init,
    headers: { ...headers(), ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as T & { message?: string };
  if (!res.ok) {
    throw new Error(`Cashfree: ${json.message ?? `HTTP ${res.status}`}`);
  }
  return json;
}

const toPaise = (rupees: number | undefined | null) => (typeof rupees === "number" ? Math.round(rupees * 100) : null);

export const cashfree: PaymentProvider = {
  name: "cashfree",

  async createPayment(input: CreatePaymentInput): Promise<CreatedPayment> {
    const orderId = `ord_${input.publicId}`;
    const res = await call<{ order_id: string; payment_session_id: string }>(`/orders`, {
      method: "POST",
      headers: { "x-idempotency-key": crypto.randomUUID() },
      body: JSON.stringify({
        order_id: orderId,
        order_amount: Number((input.amountPaise / 100).toFixed(2)),
        order_currency: input.currency,
        customer_details: {
          customer_id: `c${input.buyer.phone}`,
          customer_phone: input.buyer.phone,
          customer_email: input.buyer.email,
          customer_name: input.buyer.name,
        },
        order_meta: { return_url: input.returnUrl },
        order_note: input.productTitle.slice(0, 200),
      }),
    });
    return {
      gatewayOrderId: res.order_id,
      client: {
        gateway: "cashfree",
        mode: env("CASHFREE_ENV") === "production" ? "production" : "sandbox",
        payment_session_id: res.payment_session_id,
      },
    };
  },

  async fetchStatus(gatewayOrderId: string): Promise<PaymentUpdate> {
    const order = await call<{ order_status?: string; order_amount?: number }>(
      `/orders/${encodeURIComponent(gatewayOrderId)}`,
      { method: "GET" }
    );
    let paymentId: string | null = null;
    if (order.order_status === "PAID") {
      const payments = await call<Array<{ cf_payment_id?: string | number; payment_status?: string }>>(
        `/orders/${encodeURIComponent(gatewayOrderId)}/payments`,
        { method: "GET" }
      ).catch(() => []);
      const ok = payments.find((p) => p.payment_status === "SUCCESS");
      paymentId = ok?.cf_payment_id != null ? String(ok.cf_payment_id) : null;
    }
    return {
      gatewayOrderId,
      paymentId,
      status: order.order_status === "PAID" ? "PAID" : order.order_status === "EXPIRED" || order.order_status === "TERMINATED" ? "FAILED" : "PENDING",
      amountPaise: order.order_status === "PAID" ? toPaise(order.order_amount) : null,
    };
  },

  parseWebhook(rawBody: string, hdrs: Headers): PaymentUpdate | null {
    const sig = hdrs.get("x-webhook-signature");
    const ts = hdrs.get("x-webhook-timestamp");
    const secret = env("CASHFREE_SECRET_KEY");
    if (!secret) throw new Error("CASHFREE_SECRET_KEY is not set");
    if (!sig || !ts) throw new Error("Missing Cashfree webhook signature");
    const expected = crypto.createHmac("sha256", secret).update(ts + rawBody).digest("base64");
    if (!timingSafeEqualStr(expected, sig)) throw new Error("Bad Cashfree webhook signature");

    const body = JSON.parse(rawBody) as {
      type?: string;
      data?: {
        order?: { order_id?: string; order_amount?: number };
        payment?: { cf_payment_id?: string | number; payment_status?: string; payment_amount?: number };
      };
    };
    const orderId = body.data?.order?.order_id;
    if (!orderId) return null;
    const paymentId = body.data?.payment?.cf_payment_id != null ? String(body.data.payment.cf_payment_id) : null;
    if (body.type === "PAYMENT_SUCCESS_WEBHOOK" && body.data?.payment?.payment_status === "SUCCESS") {
      return { gatewayOrderId: orderId, paymentId, status: "PAID", amountPaise: toPaise(body.data.payment.payment_amount) };
    }
    if (body.type === "PAYMENT_FAILED_WEBHOOK") {
      return { gatewayOrderId: orderId, paymentId, status: "FAILED", amountPaise: null };
    }
    return null;
  },
};
