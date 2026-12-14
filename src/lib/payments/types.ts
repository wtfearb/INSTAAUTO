import type { PaymentGateway } from "@/lib/config";

/** What the gateway needs to start a payment. Money always goes to the client's own gateway account. */
export interface CreatePaymentInput {
  publicId: string;
  amountPaise: number;
  currency: string;
  productTitle: string;
  storeName: string;
  buyer: { name: string; email: string; phone: string };
  returnUrl: string;
}

export interface CreatedPayment {
  gatewayOrderId: string;
  /** Sent to the browser to open the gateway's checkout. Never contains a secret. */
  client: Record<string, unknown>;
}

/** Normalised result of a gateway webhook or status check. */
export interface PaymentUpdate {
  gatewayOrderId: string;
  paymentId: string | null;
  status: "PAID" | "FAILED" | "PENDING";
  amountPaise: number | null;
}

export interface PaymentProvider {
  name: PaymentGateway;
  createPayment(input: CreatePaymentInput): Promise<CreatedPayment>;
  /** Ask the gateway directly whether an order is paid (used on return and as a webhook backstop). */
  fetchStatus(gatewayOrderId: string): Promise<PaymentUpdate>;
  /** Verify and parse a webhook. Throws on a wrong signature; returns null for events we don't use. */
  parseWebhook(rawBody: string, headers: Headers): PaymentUpdate | null;
}
