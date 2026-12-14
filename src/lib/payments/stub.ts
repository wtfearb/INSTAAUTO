import type { CreatedPayment, CreatePaymentInput, PaymentProvider, PaymentUpdate } from "./types";

/**
 * Test gateway for local runs and demos: no money moves. The checkout page shows
 * "Pay (test)" and "Fail (test)" buttons. Refused in production unless ALLOW_STUB_PAYMENTS=1.
 */
export const stub: PaymentProvider = {
  name: "stub",
  async createPayment(input: CreatePaymentInput): Promise<CreatedPayment> {
    return { gatewayOrderId: `stub_${input.publicId}`, client: { gateway: "stub" } };
  },
  async fetchStatus(gatewayOrderId: string): Promise<PaymentUpdate> {
    return { gatewayOrderId, paymentId: null, status: "PENDING", amountPaise: null };
  },
  parseWebhook(): PaymentUpdate | null {
    return null;
  },
};
