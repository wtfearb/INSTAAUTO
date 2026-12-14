import { paymentGateway, type PaymentGateway } from "@/lib/config";
import { cashfree } from "./cashfree";
import { razorpay } from "./razorpay";
import { stub } from "./stub";
import type { PaymentProvider } from "./types";

export type { PaymentProvider, PaymentUpdate } from "./types";

const PROVIDERS: Record<PaymentGateway, PaymentProvider> = { razorpay, cashfree, stub };

/** The gateway this deployment uses (PAYMENT_GATEWAY). */
export function activeProvider(): PaymentProvider {
  return PROVIDERS[paymentGateway()];
}

/** The gateway an existing order was created with (it may differ if the setting changed later). */
export function providerFor(name: PaymentGateway): PaymentProvider {
  return PROVIDERS[name];
}
