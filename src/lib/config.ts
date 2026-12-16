/**
 * Every client-specific value lives in environment variables, so a new white-label
 * client is a copy of this repo plus its own .env (see manual/CLIENT_SETUP_GUIDE.md).
 * Read lazily: Next.js may evaluate modules before env is populated at build time.
 */

function env(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
}

export function requireEnv(name: string): string {
  const v = env(name);
  if (!v) {
    throw new Error(`${name} environment variable is not set`);
  }
  return v;
}

/** Graph API base. Instagram-Login tokens use graph.instagram.com, Facebook-Login tokens graph.facebook.com. */
export function graphBase(): string {
  const explicit = env("META_GRAPH_BASE");
  if (explicit) {
    return explicit.replace(/\/$/, "");
  }
  const host = env("META_API_HOST") === "instagram" ? "graph.instagram.com" : "graph.facebook.com";
  const version = env("META_GRAPH_VERSION") ?? "v26.0";
  return `https://${host}/${version}`;
}

export function usesInstagramLogin(): boolean {
  return env("META_API_HOST") === "instagram";
}

export function publicBaseUrl(fallbackOrigin?: string): string {
  const v = env("PUBLIC_BASE_URL") ?? fallbackOrigin ?? "http://localhost:3000";
  return v.replace(/\/$/, "");
}

/** The single Instagram account this deployment serves (single-tenant per client). */
export function pinnedIgAccountId(): string | undefined {
  return env("IG_ACCOUNT_ID");
}

export function metaFetchTimeoutMs(): number {
  const n = Number(env("META_FETCH_TIMEOUT_MS") ?? "10000");
  return Number.isFinite(n) && n > 0 ? n : 10_000;
}

export type PaymentGateway = "razorpay" | "cashfree" | "stub";

export function paymentGateway(): PaymentGateway {
  const v = (env("PAYMENT_GATEWAY") ?? "stub").toLowerCase();
  if (v === "razorpay" || v === "cashfree") {
    return v;
  }
  if (v !== "stub") {
    throw new Error(`Unsupported PAYMENT_GATEWAY: ${v}`);
  }
  if (process.env.NODE_ENV === "production" && env("ALLOW_STUB_PAYMENTS") !== "1") {
    throw new Error("PAYMENT_GATEWAY=stub is refused in production; set razorpay or cashfree");
  }
  return "stub";
}

export function razorpayApiBase(): string {
  return (env("RAZORPAY_API_BASE") ?? "https://api.razorpay.com/v1").replace(/\/$/, "");
}

export function cashfreeApiBase(): string {
  const explicit = env("CASHFREE_API_BASE");
  if (explicit) {
    return explicit.replace(/\/$/, "");
  }
  return env("CASHFREE_ENV") === "production"
    ? "https://api.cashfree.com/pg"
    : "https://sandbox.cashfree.com/pg";
}

export { env };

/** PRD D34: the store (products, checkout, orders, payments) is off until Phase 4. */
export function storeEnabled(): boolean {
  return env("STORE_ENABLED") === "1";
}

/**
 * How mail is sent. "resend" sends through Resend's API (RESEND_API_KEY, MAIL_FROM). "log" writes to
 * the email_outbox table; it is for local tests and refused in production unless ALLOW_LOG_MAIL=1.
 */
export function mailMode(): "log" | "ses" | "resend" {
  const v = (env("MAIL_MODE") ?? "log").toLowerCase();
  if (v === "ses") return "ses";
  if (v === "resend") {
    if (!env("RESEND_API_KEY")) throw new Error("MAIL_MODE=resend needs RESEND_API_KEY");
    return "resend";
  }
  if (v !== "log") throw new Error(`Unsupported MAIL_MODE: ${v}`);
  if (process.env.NODE_ENV === "production" && env("ALLOW_LOG_MAIL") !== "1") {
    throw new Error("MAIL_MODE=log is refused in production; set resend");
  }
  return "log";
}

/** Sender for Resend. Without a verified domain only Resend's test sender works. */
export function mailFrom(): string {
  return env("MAIL_FROM") ?? "INSTAAUTO <onboarding@resend.dev>";
}

export function resendApiBase(): string {
  return (env("RESEND_API_BASE") ?? "https://api.resend.com").replace(/\/$/, "");
}

/** Where a client's help button goes: your WhatsApp number, digits only with country code. */
export function supportWhatsapp(): string | null {
  const d = (env("SUPPORT_WHATSAPP") ?? "").replace(/\D/g, "");
  return d.length >= 10 && d.length <= 15 ? d : null;
}

/**
 * Prices shown on the public page and the client home. Unset means "agreed on a call", which is
 * the default until prices are settled (PRD D36).
 */
export function listedPrices(): { monthlyInr: number | null; setupInr: number | null } {
  const n = (name: string) => {
    const v = Number(env(name));
    return Number.isInteger(v) && v > 0 ? v : null;
  };
  return { monthlyInr: n("PRICE_MONTHLY_INR"), setupInr: n("PRICE_SETUP_INR") };
}
