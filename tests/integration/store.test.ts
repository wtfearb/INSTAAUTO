/** The shop (off on both live sites): checkout and payments in the cases the end-to-end run leaves out. */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { call, campaign, rows, sendAll, comment, meta, tenant, useTestApp } from "./setup";
import { POST as checkout } from "@/app/api/checkout/route";
import { POST as testPay } from "@/app/api/checkout/stub/route";
import { POST as verify } from "@/app/api/checkout/verify/route";
import { POST as webhook } from "@/app/api/payments/webhook/[gateway]/route";
import { DELETE as dropProduct } from "@/app/api/admin/products/[id]/route";
import { GET as orders } from "@/app/api/admin/orders/route";
import { GET as openLink } from "@/app/l/[token]/route";
import { hmacHex } from "@/lib/crypto";
import { applyPaymentUpdate, findOrderForBuyer, refreshOrderStatus } from "@/lib/orders";

useTestApp();
const BUYER = { slug: "hamper", name: "Asha", email: "asha@example.com", phone: "9876543210" };
let product: { id: string };
beforeEach(async () => {
  Object.assign(process.env, { STORE_ENABLED: "1", PAYMENT_GATEWAY: "stub", RAZORPAY_KEY_ID: "k", RAZORPAY_KEY_SECRET: "razor-secret", RAZORPAY_WEBHOOK_SECRET: "razor-hook", CASHFREE_APP_ID: "c", CASHFREE_SECRET_KEY: "cash-secret" });
  process.env.RAZORPAY_API_BASE = process.env.CASHFREE_API_BASE = process.env.META_GRAPH_BASE;
  product = (await rows(`INSERT INTO products (tenant_id, slug, title, price_paise, delivery_type) VALUES ($1, 'hamper', 'Hamper', 49900, 'MANUAL') RETURNING *`, [tenant.id]))[0];
});
const buy = async (over: object = {}) => call(checkout, { ...BUYER, ...over });
const order = async () => (await rows(`SELECT * FROM orders ORDER BY created_at DESC LIMIT 1`))[0];

describe("checkout", () => {
  it("takes a phone number in every usual form", async () => {
    for (const phone of ["9876543210", "+91 98765 43210", "919876543210", "98765-43210"]) {
      assert.equal((await buy({ phone })).status, 200, phone);
      assert.equal((await order()).buyer_phone, "9876543210");
    }
  });
  it("refuses wrong details in plain words", async () => {
    for (const over of [{ name: "" }, { email: "x" }, { phone: "12345" }, { phone: "1234567890" }, { slug: "" }]) assert.equal((await buy(over)).status, 400);
    for (const body of ["null", "nope"]) assert.equal((await call(checkout, body)).status, 400);
    assert.equal((await buy({ slug: "other" })).status, 404);
    assert.equal(await order(), undefined);
  });
  it("ten unpaid tries from one phone is the limit", async () => {
    for (let i = 0; i < 10; i += 1) assert.equal((await buy()).status, 200);
    assert.equal((await buy()).status, 429);
    assert.equal((await buy({ phone: "9876500000" })).status, 200);
  });
  it("a payment company that is down gives a clear answer, and a new try works", async () => {
    process.env.PAYMENT_GATEWAY = "razorpay";
    meta.answer = () => ({ status: 500, body: {} });
    const r = await buy();
    assert.deepEqual([r.status, r.json.error], [500, "Payment couldn't be started. Please try again."]);
    meta.answer = (c) => ({ body: { id: "order_1", amount: c.body.amount, currency: "INR" } });
    assert.equal((await buy()).json.client.order_id, "order_1");
  });
});

describe("payments", () => {
  it("a failed try can still be paid; a paid one never goes back", async () => {
    await buy();
    const o = await order();
    const pay = (outcome: string) => call(testPay, { public_id: o.public_id, access_key: o.access_key, outcome });
    assert.equal((await pay("failed")).json.result, "failed");
    assert.equal((await pay("paid")).json.result, "paid");
    assert.equal((await pay("failed")).json.result, "ignored");
    assert.equal((await order()).status, "PAID");
  });
  it("two answers at the same moment count one sale", async () => {
    await buy();
    const o = await order();
    const u = { gatewayOrderId: o.gateway_order_id, paymentId: "p", status: "PAID" as const, amountPaise: o.amount_paise };
    assert.deepEqual((await Promise.all([applyPaymentUpdate("stub", u), applyPaymentUpdate("stub", u)])).sort(), ["already_paid", "paid"]);
    assert.equal((await rows(`SELECT 1 FROM funnel_events WHERE kind = 'PAID'`)).length, 1);
  });
  it("webhooks: unknown company, unknown order, other events and broken text", async () => {
    const send = (gateway: string, body: object | string, key = "razor-hook") => {
      const raw = typeof body === "string" ? body : JSON.stringify(body);
      return call(webhook, raw, { gateway }, "", { "x-razorpay-signature": hmacHex(key, raw) });
    };
    assert.equal((await send("paypal", {})).status, 404);
    assert.equal((await send("razorpay", {}, "wrong")).status, 401);
    assert.equal((await send("razorpay", "not json")).status, 401);
    assert.equal((await send("razorpay", { event: "refund.created" })).json.ignored, true);
    assert.equal((await send("razorpay", { event: "order.paid", payload: { order: { entity: { id: "nope", amount_paid: 1 } } } })).json.result, "not_found");
  });
  it("the return from Razorpay for an unknown order", async () => {
    const body = { razorpay_order_id: "o9", razorpay_payment_id: "p9", razorpay_signature: hmacHex("razor-secret", "o9|p9") };
    assert.equal((await call(verify, body)).status, 404);
    for (const b of ["null", {}, { ...body, razorpay_signature: "x" }]) assert.equal((await call(verify, b)).status, 400);
  });
  it("the order page asks the payment company when the webhook got lost, and copes when it is down", async () => {
    process.env.PAYMENT_GATEWAY = "razorpay";
    meta.answer = (c) => ({ body: { id: "order_1", amount: c.body.amount, currency: "INR" } });
    await buy();
    meta.answer = () => ({ status: 500, body: {} });
    assert.equal((await refreshOrderStatus(await order())).status, "CREATED");
    meta.answer = (c) => (c.path.endsWith("/payments") ? { body: { items: [{ id: "pay_1", status: "captured" }] } } : { body: { id: "order_1", status: "paid", amount_paid: 49900 } });
    const paid = await refreshOrderStatus(await order());
    assert.deepEqual([paid.status, paid.gateway_payment_id], ["PAID", "pay_1"]);
  });
  it("an order opens only with its own key", async () => {
    await buy();
    const o = await order();
    assert.ok(await findOrderForBuyer(o.public_id, o.access_key));
    for (const [id, key] of [[o.public_id, null], [o.public_id, "x"], ["' OR 1=1", o.access_key]] as const) assert.equal(await findOrderForBuyer(id, key), null);
  });
  it("test payments are off with a real payment company", async () => {
    process.env.PAYMENT_GATEWAY = "razorpay";
    assert.equal((await call(testPay, {})).status, 404);
  });
});

describe("from DM to sale", () => {
  it("credits the campaign, shows it on the order, and hides a sold product instead of deleting it", async () => {
    await campaign({ product_id: product.id, name: "" });
    await comment("c1", "p1");
    await sendAll();
    const t = /\/l\/(\w+)/.exec(meta.dms()[0]!.body.message.text)![1]!;
    assert.match((await call(openLink, undefined, { token: t })).res.headers.get("location")!, /\/p\/hamper\?t=/);
    await buy({ t });
    const list = (await call(orders)).json.orders;
    assert.deepEqual([list[0].ig_username, list[0].rule_name], ["user_p1", "link"]);
    assert.equal((await call(dropProduct, undefined, product.id)).json.hidden, true);
    assert.equal((await buy()).status, 404);
    // With the product hidden, the old link opens the home page.
    assert.equal((await call(openLink, undefined, { token: t })).res.headers.get("location"), "https://app.example/");
  });
  it("odd links go home", async () => {
    for (const token of ["nope1", "a b", "x".repeat(60)]) assert.equal((await call(openLink, undefined, { token })).res.headers.get("location"), "https://app.example/");
  });
});
