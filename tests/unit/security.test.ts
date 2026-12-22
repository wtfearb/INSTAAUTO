import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { createAdminSession, verifyAdminSession } from "@/lib/admin-session";
import { clientIp } from "@/lib/client-ip";
import { createOAuthState, decryptToken, encryptToken, hmacHex, readOAuthState, verifyCronAuth, verifyMetaSignature, verifyOAuthState } from "@/lib/crypto";
import { isLinkPreview, renderMessage } from "@/lib/funnel";
import { razorpay, verifyRazorpayPaymentSignature } from "@/lib/payments/razorpay";
import { cashfree } from "@/lib/payments/cashfree";
import { rupeesToPaise } from "@/lib/product-input";
import { isProtectedPath, isStorePath, middleware } from "@/middleware";

beforeEach(() => {
  Object.assign(process.env, {
    TOKEN_ENCRYPTION_KEY: "unit-test-key", ADMIN_PASSWORD: "unit-pw", CRON_SECRET: "unit-cron",
    RAZORPAY_KEY_SECRET: "rzp", RAZORPAY_WEBHOOK_SECRET: "rzpw", CASHFREE_SECRET_KEY: "cf",
  });
});

describe("Instagram key storage", () => {
  it("round-trips and never repeats", () => {
    const a = encryptToken("secret");
    assert.notEqual(a, encryptToken("secret"));
    assert.equal(decryptToken(a), "secret");
  });
  it("refuses a changed value or a changed key", () => {
    const a = encryptToken("secret");
    assert.throws(() => decryptToken(a.slice(0, -2) + (a.endsWith("00") ? "11" : "00")));
    process.env.TOKEN_ENCRYPTION_KEY = "other";
    assert.throws(() => decryptToken(a), /TOKEN_ENCRYPTION_KEY/);
  });
});

describe("signatures", () => {
  it("Meta webhook", () => {
    assert.ok(verifyMetaSignature("body", `sha256=${hmacHex("s", "body")}`, "s"));
    for (const bad of [null, "", "sha256=00", `sha256=${hmacHex("s", "body2")}`]) assert.ok(!verifyMetaSignature("body", bad, "s"));
  });
  it("scheduled jobs need the secret", () => {
    const r = (h: Record<string, string>) => verifyCronAuth(new Request("http://x", { headers: h }));
    assert.ok(r({ authorization: "Bearer unit-cron" }));
    assert.ok(r({ "x-cron-secret": "unit-cron" }));
    assert.ok(!r({}));
    assert.ok(!r({ authorization: "Bearer nope" }));
    delete process.env.CRON_SECRET;
    assert.ok(!r({ authorization: "Bearer " }));
  });
  it("login state: signed, matched to its browser, and time-limited", () => {
    const s = createOAuthState("nonce");
    assert.equal(readOAuthState(s), "nonce");
    assert.ok(verifyOAuthState(s, "nonce"));
    assert.ok(!verifyOAuthState(s, "other"));
    assert.equal(readOAuthState(`${s}0`), null);
    assert.equal(readOAuthState(createOAuthState("nonce", -5)), null);
  });
  it("Razorpay and Cashfree webhooks", () => {
    const raw = JSON.stringify({ event: "order.paid", payload: { order: { entity: { id: "o1", amount_paid: 500 } } } });
    const sig = createHmac("sha256", "rzpw").update(raw).digest("hex");
    assert.equal(razorpay.parseWebhook(raw, new Headers({ "x-razorpay-signature": sig }))?.status, "PAID");
    assert.throws(() => razorpay.parseWebhook(raw, new Headers({ "x-razorpay-signature": "bad" })));
    assert.ok(verifyRazorpayPaymentSignature("o", "p", createHmac("sha256", "rzp").update("o|p").digest("hex")));
    const c = JSON.stringify({ type: "PAYMENT_SUCCESS_WEBHOOK", data: { order: { order_id: "o" }, payment: { payment_status: "SUCCESS", payment_amount: 499.99 } } });
    const cs = createHmac("sha256", "cf").update(`1${c}`).digest("base64");
    assert.equal(cashfree.parseWebhook(c, new Headers({ "x-webhook-signature": cs, "x-webhook-timestamp": "1" }))?.amountPaise, 49999);
    assert.throws(() => cashfree.parseWebhook(c, new Headers({ "x-webhook-signature": cs, "x-webhook-timestamp": "2" })));
  });
});

describe("admin access", () => {
  it("cookie ends after 7 days or a password change", async () => {
    const t = await createAdminSession();
    assert.ok(await verifyAdminSession(t));
    assert.ok(!(await verifyAdminSession(t, Date.now() + 8 * 86_400_000)));
    assert.ok(!(await verifyAdminSession(`9${t}`)));
    assert.ok(!(await verifyAdminSession(undefined)));
    process.env.ADMIN_PASSWORD = "new";
    assert.ok(!(await verifyAdminSession(t)));
  });
  it("covers every admin page and API, and leaves public ones open", () => {
    for (const p of ["/admin", "/admin/x", "/api/admin/clients", "/api/rules", "/api/rules/1", "/api/jobs/1/retry", "/api/auth/meta/start"]) assert.ok(isProtectedPath(p), p);
    for (const p of ["/", "/start", "/admin/login", "/administrator", "/l/abc", "/api/webhooks/instagram"]) assert.ok(!isProtectedPath(p), p);
    for (const p of ["/shop", "/p/x", "/api/checkout"]) assert.ok(isStorePath(p), p);
    assert.ok(!isStorePath("/privacy"));
  });
  it("answers 401 to an API call without a sign-in and sends pages to the login", async () => {
    const api = await middleware(new NextRequest("http://x/api/rules"));
    assert.equal(api.status, 401);
    const page = await middleware(new NextRequest("http://x/admin"));
    assert.match(page.headers.get("location") ?? "", /\/admin\/login$/);
    const ok = await middleware(new NextRequest("http://x/api/rules", { headers: { authorization: `Basic ${btoa("a:unit-pw")}` } }));
    assert.equal(ok.status, 200);
  });
  it("an address typed by the caller can't fake the rate limit", () => {
    const r = new NextRequest("http://x", { headers: { "x-forwarded-for": "1.1.1.1, 9.9.9.9" } });
    assert.equal(clientIp(r), "9.9.9.9");
    assert.equal(clientIp(new NextRequest("http://x")), "unknown");
  });
});

describe("DM links and text", () => {
  it("fills placeholders and adds a missing link once", () => {
    assert.equal(renderMessage("Hi {name}: {link}", { username: "asha", link: "L" }, true), "Hi @asha: L");
    assert.equal(renderMessage("Hi {name}", { username: null, link: "L" }, true), "Hi there\n\nL");
    assert.equal(renderMessage("Hi", { username: null, link: "L" }, false), "Hi");
  });
  it("tells a person from a link preview", () => {
    const h = (ua: string, extra = {}) => ({ method: "GET", headers: new Headers({ "user-agent": ua, ...extra }) });
    assert.ok(!isLinkPreview(h("Mozilla/5.0 (iPhone) Instagram 300.0")));
    assert.ok(isLinkPreview(h("facebookexternalhit/1.1")));
    assert.ok(isLinkPreview(h("Mozilla/5.0", { "sec-purpose": "prefetch" })));
  });
  it("reads rupee amounts", () => {
    assert.equal(rupeesToPaise("₹1,499.50", "p", true), 149950);
    assert.throws(() => rupeesToPaise("abc", "p", true));
  });
});
