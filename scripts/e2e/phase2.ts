/**
 * Phase 2 checks: products, tracked link, product page, checkout (test gateway), order page,
 * signed Razorpay and Cashfree webhooks, Razorpay checkout verification, orders and funnel.
 * Needs PAYMENT_GATEWAY=stub plus the test RAZORPAY_* and CASHFREE_* values in .env.local.
 * Run: npx tsx scripts/e2e/phase2.ts
 */
import crypto from "node:crypto";
import { admin, APP, check, commentEvent, db, drain, report, resetDb, sentMessages, webhook } from "./lib";

const RZP_SECRET = process.env.RAZORPAY_KEY_SECRET ?? "";
const RZP_WEBHOOK = process.env.RAZORPAY_WEBHOOK_SECRET ?? "";
const CF_SECRET = process.env.CASHFREE_SECRET_KEY ?? "";

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${APP}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

async function page(path: string, cookie?: string) {
  const res = await fetch(`${APP}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
  return { status: res.status, text: await res.text(), headers: res.headers };
}

async function checkout(slug: string, t: string | null, phone = "9876543210") {
  return post(`/api/checkout`, { slug, t, name: "Asha Rao", email: "asha@example.com", phone });
}

/** Turns a test order into one that looks like it came from a real gateway, to test webhooks. */
async function asGateway(publicId: string, gateway: "razorpay" | "cashfree", gatewayOrderId: string) {
  await db.query(`UPDATE orders SET gateway = $2, gateway_order_id = $3 WHERE public_id = $1`, [publicId, gateway, gatewayOrderId]);
}

async function orderStatus(publicId: string) {
  return (await db.query(`SELECT status, gateway_payment_id FROM orders WHERE public_id = $1`, [publicId])).rows[0];
}

async function main() {
  await db.connect();
  await resetDb();

  console.log("Products");
  const bad = await admin(`/api/admin/products`, {
    method: "POST",
    body: JSON.stringify({ title: "Reels course", price: "0.5", delivery_type: "DIGITAL", delivery_url: "https://example.com/c" }),
  });
  check("price under ₹1 refused", bad.status === 400, bad.json);
  const noUrl = await admin(`/api/admin/products`, {
    method: "POST",
    body: JSON.stringify({ title: "Reels course", price: "499", delivery_type: "DIGITAL" }),
  });
  check("digital product without its access link refused", noUrl.status === 400, noUrl.json);
  const created = await admin(`/api/admin/products`, {
    method: "POST",
    body: JSON.stringify({
      title: "Reels Masterclass",
      price: "499",
      compare_at: "999",
      subtitle: "Grow with short videos",
      description: "Ten lessons.",
      delivery_type: "DIGITAL",
      delivery_url: "https://example.com/course-access",
    }),
  });
  const product = created.json?.product;
  check(
    "product created with price in paise and slug from title",
    created.status === 201 && product?.price_paise === 49900 && product?.slug === "reels-masterclass",
    created.json
  );
  const dup = await admin(`/api/admin/products`, {
    method: "POST",
    body: JSON.stringify({ title: "Reels Masterclass", price: "10", delivery_type: "MANUAL" }),
  });
  check("same link name refused", dup.status === 400, dup.json);
  const list = await admin(`/api/admin/products`);
  check("products listed", list.json?.products?.length === 1, list.json);
  const noAuth = await fetch(`${APP}/api/admin/products`);
  check("products API needs the password", noAuth.status === 401, noAuth.status);

  console.log("Campaign sends a tracked link");
  const rule = await admin(`/api/rules`, {
    method: "POST",
    body: JSON.stringify({
      name: "Course DM",
      media_id: "media_1",
      trigger_keyword: "course",
      match_type: "CONTAINS",
      dm_text: "Hi {name}, here it is: {link}",
      product_id: product?.id,
      auto_send: true,
      public_reply_variants: [],
    }),
  });
  check("campaign with product created", rule.status === 201, rule.json);
  await webhook(commentEvent("c_p1", "course please", { id: "u_p1", username: "asha" }));
  await drain(2);
  const dm = (await sentMessages()).find((s) => s.kind === "message" && s.body?.recipient?.comment_id === "c_p1");
  const linkMatch = (dm?.body?.message?.text ?? "").match(/\/l\/([A-Za-z0-9]+)/);
  const token = linkMatch?.[1] ?? "";
  check("first DM carries a tracked link", Boolean(token), dm);

  console.log("Link and product page");
  const click = await page(`/l/${token}`);
  const loc = click.headers.get("location") ?? "";
  check("tracked link redirects to the product page", click.status === 302 && loc.includes(`/p/reels-masterclass?t=${token}`), loc);
  check("tracked link sets a 30-day cookie", (click.headers.get("set-cookie") ?? "").includes(`ia_link=${token}`));
  const clicks = (await db.query(`SELECT click_count FROM tracked_links WHERE token = $1`, [token])).rows[0];
  check("click counted", clicks?.click_count === 1, clicks);
  const junk = await page(`/l/doesnotexist`);
  check("unknown link goes to the store front", junk.status === 302, junk.status);
  const pp = await page(`/p/reels-masterclass?t=${token}`);
  check(
    "product page shows title, price and discount",
    pp.status === 200 && pp.text.includes("Reels Masterclass") && pp.text.includes("₹499") && pp.text.includes("50% off"),
    pp.status
  );
  check("product page never shows the access link", !pp.text.includes("course-access"));
  const home = await page(`/shop`);
  check("store front lists the product", home.status === 200 && home.text.includes("Reels Masterclass"), home.status);
  const missing = await page(`/p/nope`);
  check("unknown product gives 404", missing.status === 404, missing.status);
  const co = await page(`/checkout/reels-masterclass?t=${token}`);
  check("checkout page loads", co.status === 200 && co.text.includes("Pay ₹499"), co.status);

  console.log("Checkout validation");
  const badPhone = await checkout("reels-masterclass", token, "12345");
  check("bad phone refused", badPhone.status === 400, badPhone.json);
  const badEmail = await post(`/api/checkout`, { slug: "reels-masterclass", name: "A", email: "nope", phone: "9876543210" });
  check("bad email refused", badEmail.status === 400, badEmail.json);
  const priceTamper = await post(`/api/checkout`, {
    slug: "reels-masterclass", name: "A B", email: "a@example.com", phone: "9876543210", amount: 100, price_paise: 100,
  });
  const tamperOrder = (await db.query(`SELECT amount_paise FROM orders WHERE public_id = $1`, [priceTamper.json?.public_id])).rows[0];
  check("price sent by the browser is ignored", tamperOrder?.amount_paise === 49900, tamperOrder);

  console.log("Test payment, paid");
  const c1 = await checkout("reels-masterclass", token, "+91 98765 43210");
  check("checkout started on the test gateway", c1.status === 200 && c1.json?.client?.gateway === "stub", c1.json);
  const orderPath = new URL(c1.json.order_url).pathname + new URL(c1.json.order_url).search;
  let op = await page(orderPath);
  check("order page shows confirming before payment", op.status === 200 && op.text.includes("Confirming your payment"), op.status);
  check("access link hidden before payment", !op.text.includes("course-access"));
  const noKey = await page(`/order/${c1.json.public_id}`);
  check("order page without its private key gives 404", noKey.status === 404, noKey.status);
  const wrongKey = await page(`/order/${c1.json.public_id}?k=${"x".repeat(24)}`);
  check("order page with a wrong key gives 404", wrongKey.status === 404, wrongKey.status);
  const stubBad = await post(`/api/checkout/stub`, { public_id: c1.json.public_id, access_key: "wrong", outcome: "paid" });
  check("test pay needs the order's key", stubBad.status === 404, stubBad.json);
  const paid = await post(`/api/checkout/stub`, { public_id: c1.json.public_id, access_key: c1.json.access_key, outcome: "paid" });
  check("test payment marked paid", paid.json?.result === "paid", paid.json);
  const again = await post(`/api/checkout/stub`, { public_id: c1.json.public_id, access_key: c1.json.access_key, outcome: "paid" });
  check("paying twice counts once", again.json?.result === "already_paid", again.json);
  op = await page(orderPath);
  check("order page shows the access link once paid", op.text.includes("Payment received") && op.text.includes("course-access"));
  const o1 = (await db.query(`SELECT phone_ok, link_token FROM (SELECT buyer_phone = '9876543210' AS phone_ok, link_token FROM orders WHERE public_id = $1) x`, [c1.json.public_id])).rows[0];
  check("order saved with clean phone and credited to the DM link", o1?.phone_ok === true && o1?.link_token === token, o1);

  console.log("Test payment, failed");
  const c2 = await checkout("reels-masterclass", token);
  const failed = await post(`/api/checkout/stub`, { public_id: c2.json.public_id, access_key: c2.json.access_key, outcome: "failed" });
  check("failed payment recorded", failed.json?.result === "failed", failed.json);
  const failedPage = await page(new URL(c2.json.order_url).pathname + new URL(c2.json.order_url).search);
  check("failed order page offers a retry", failedPage.text.includes("didn&#x27;t go through") || failedPage.text.includes("go through"));

  console.log("Razorpay webhook");
  const c3 = await checkout("reels-masterclass", token);
  await asGateway(c3.json.public_id, "razorpay", "order_RZPTEST0001");
  const rzBody = JSON.stringify({
    event: "order.paid",
    payload: {
      payment: { entity: { id: "pay_RZPTEST0001", order_id: "order_RZPTEST0001", amount: 49900, status: "captured" } },
      order: { entity: { id: "order_RZPTEST0001", amount_paid: 49900 } },
    },
  });
  const rzSig = crypto.createHmac("sha256", RZP_WEBHOOK).update(rzBody).digest("hex");
  const rzBad = await post(`/api/payments/webhook/razorpay`, rzBody, { "x-razorpay-signature": "0".repeat(64) });
  check("Razorpay webhook with a wrong signature refused", rzBad.status === 401, rzBad);
  check("wrong signature changes nothing", (await orderStatus(c3.json.public_id))?.status === "CREATED");
  const rzOk = await post(`/api/payments/webhook/razorpay`, rzBody, { "x-razorpay-signature": rzSig });
  check("signed Razorpay webhook marks the order paid", rzOk.json?.result === "paid", rzOk.json);
  const rzRetry = await post(`/api/payments/webhook/razorpay`, rzBody, { "x-razorpay-signature": rzSig });
  check("Razorpay retry is harmless", rzRetry.json?.result === "already_paid", rzRetry.json);
  check("payment id stored", (await orderStatus(c3.json.public_id))?.gateway_payment_id === "pay_RZPTEST0001");

  console.log("Razorpay underpaid");
  const c4 = await checkout("reels-masterclass", token);
  await asGateway(c4.json.public_id, "razorpay", "order_RZPTEST0002");
  const lowBody = JSON.stringify({
    event: "payment.captured",
    payload: { payment: { entity: { id: "pay_low", order_id: "order_RZPTEST0002", amount: 100, status: "captured" } } },
  });
  const low = await post(`/api/payments/webhook/razorpay`, lowBody, {
    "x-razorpay-signature": crypto.createHmac("sha256", RZP_WEBHOOK).update(lowBody).digest("hex"),
  });
  check("a lower amount than the price is not marked paid", low.json?.result === "amount_mismatch" && (await orderStatus(c4.json.public_id))?.status === "CREATED", low.json);

  console.log("Razorpay checkout return");
  const c5 = await checkout("reels-masterclass", token);
  await asGateway(c5.json.public_id, "razorpay", "order_RZPTEST0003");
  const vBad = await post(`/api/checkout/verify`, {
    razorpay_order_id: "order_RZPTEST0003", razorpay_payment_id: "pay_v1", razorpay_signature: "f".repeat(64),
  });
  check("forged checkout signature refused", vBad.status === 400 && (await orderStatus(c5.json.public_id))?.status === "CREATED", vBad.json);
  const vSig = crypto.createHmac("sha256", RZP_SECRET).update("order_RZPTEST0003|pay_v1").digest("hex");
  const vOk = await post(`/api/checkout/verify`, {
    razorpay_order_id: "order_RZPTEST0003", razorpay_payment_id: "pay_v1", razorpay_signature: vSig,
  });
  check("signed checkout return marks the order paid", vOk.json?.result === "paid", vOk.json);

  console.log("Cashfree webhook");
  const c6 = await checkout("reels-masterclass", token);
  await asGateway(c6.json.public_id, "cashfree", `ord_${c6.json.public_id}`);
  const cfBody = JSON.stringify({
    type: "PAYMENT_SUCCESS_WEBHOOK",
    data: {
      order: { order_id: `ord_${c6.json.public_id}`, order_amount: 499 },
      payment: { cf_payment_id: 555001, payment_status: "SUCCESS", payment_amount: 499 },
    },
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const cfSig = crypto.createHmac("sha256", CF_SECRET).update(ts + cfBody).digest("base64");
  const cfBad = await post(`/api/payments/webhook/cashfree`, cfBody, { "x-webhook-signature": "bad", "x-webhook-timestamp": ts });
  check("Cashfree webhook with a wrong signature refused", cfBad.status === 401, cfBad);
  const cfOk = await post(`/api/payments/webhook/cashfree`, cfBody, { "x-webhook-signature": cfSig, "x-webhook-timestamp": ts });
  check("signed Cashfree webhook marks the order paid", cfOk.json?.result === "paid", cfOk.json);
  check("Cashfree payment id stored", (await orderStatus(c6.json.public_id))?.gateway_payment_id === "555001");

  console.log("Orders and funnel");
  const orders = await admin(`/api/admin/orders?status=PAID`);
  check(
    "owner sees 4 paid orders, credited to @asha and the campaign",
    orders.json?.orders?.length === 4 && orders.json.orders[0].ig_username === "asha" && orders.json.orders[0].rule_name === "Course DM",
    orders.json?.orders?.map((o: any) => [o.public_id, o.ig_username, o.rule_name])
  );
  const funnel = await admin(`/api/admin/funnel?days=7`);
  const t = funnel.json?.totals ?? {};
  check(
    "funnel counts click, checkouts, 4 paid and ₹1,996 revenue",
    t.LINK_CLICK === 1 && t.PAID === 4 && t.CHECKOUT_STARTED >= 6 && funnel.json?.revenue_paise === 4 * 49900,
    funnel.json
  );
  const camp = (funnel.json?.campaigns ?? []).find((c: any) => c.name === "Course DM");
  check("revenue credited to the campaign", camp?.revenue_paise === 4 * 49900, camp);
  const prods = await admin(`/api/admin/products`);
  check("product shows 4 paid and its revenue", prods.json?.products?.[0]?.orders_paid === 4, prods.json?.products?.[0]);

  console.log("Removing a product");
  const del = await admin(`/api/admin/products/${product.id}`, { method: "DELETE" });
  check("product with orders is hidden, not deleted", del.json?.hidden === true, del.json);
  const gone = await page(`/p/reels-masterclass`);
  check("hidden product page gives 404", gone.status === 404, gone.status);
  const goneCo = await checkout("reels-masterclass", null);
  check("hidden product can't be bought", goneCo.status === 404, goneCo.json);
  const stillPaid = await page(orderPath);
  check("buyers keep their access after the product is hidden", stillPaid.text.includes("course-access"));

  process.exit(report());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
