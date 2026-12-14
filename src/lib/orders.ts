import { query, withTransaction } from "@/db/client";
import type { OrderRow, ProductRow, TenantRow } from "@/db/types";
import { publicBaseUrl } from "@/lib/config";
import { randomId, timingSafeEqualStr } from "@/lib/crypto";
import { logFunnelEvent } from "@/lib/funnel";
import { activeProvider, providerFor, type PaymentUpdate } from "@/lib/payments";
import { getSettings } from "@/lib/tenant";

export interface Buyer {
  name: string;
  email: string;
  phone: string;
}

async function ruleForLink(token: string | null): Promise<{ ruleId: string | null }> {
  if (!token) return { ruleId: null };
  const res = await query<{ rule_id: string | null }>(`SELECT rule_id FROM tracked_links WHERE token = $1`, [token]);
  return { ruleId: res.rows[0]?.rule_id ?? null };
}

export function orderUrl(order: Pick<OrderRow, "public_id" | "access_key">): string {
  return `${publicBaseUrl()}/order/${order.public_id}?k=${order.access_key}`;
}

/**
 * Creates our order row, then the gateway order. The price always comes from the database,
 * never from the browser. Returns what the browser needs to open the gateway's checkout.
 */
export async function startCheckout(
  tenant: TenantRow,
  product: ProductRow,
  buyer: Buyer,
  linkToken: string | null
): Promise<{ order: OrderRow; client: Record<string, unknown> }> {
  const provider = activeProvider();
  const settings = await getSettings(tenant.id);
  const validLink = linkToken
    ? (await query(`SELECT 1 FROM tracked_links WHERE token = $1 AND tenant_id = $2`, [linkToken, tenant.id])).rows.length > 0
    : false;
  const token = validLink ? linkToken : null;

  let order: OrderRow | undefined;
  for (let i = 0; i < 5 && !order; i += 1) {
    const res = await query<OrderRow>(
      `INSERT INTO orders (tenant_id, public_id, access_key, product_id, product_title, link_token,
         buyer_name, buyer_email, buyer_phone, amount_paise, currency, gateway)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (public_id) DO NOTHING
       RETURNING *`,
      [
        tenant.id,
        randomId(10),
        randomId(24),
        product.id,
        product.title,
        token,
        buyer.name,
        buyer.email,
        buyer.phone,
        product.price_paise,
        product.currency,
        provider.name,
      ]
    );
    order = res.rows[0];
  }
  if (!order) throw new Error("Could not create the order");

  const { ruleId } = await ruleForLink(token);
  await logFunnelEvent({
    tenantId: tenant.id,
    kind: "CHECKOUT_STARTED",
    ruleId,
    productId: product.id,
    linkToken: token,
    orderId: order.id,
    amountPaise: order.amount_paise,
  });

  const created = await provider.createPayment({
    publicId: order.public_id,
    amountPaise: order.amount_paise,
    currency: order.currency,
    productTitle: product.title,
    storeName: settings.store_name,
    buyer,
    returnUrl: orderUrl(order),
  });
  const updated = await query<OrderRow>(
    `UPDATE orders SET gateway_order_id = $2, updated_at = NOW() WHERE id = $1 RETURNING *`,
    [order.id, created.gatewayOrderId]
  );
  return { order: updated.rows[0]!, client: created.client };
}

export type ApplyResult = "paid" | "already_paid" | "failed" | "ignored" | "not_found" | "amount_mismatch";

/**
 * Applies a gateway result to our order. Safe to call many times (webhook retries, the
 * browser's return and a status check can all arrive): only the first PAID counts.
 */
export async function applyPaymentUpdate(gateway: OrderRow["gateway"], u: PaymentUpdate): Promise<ApplyResult> {
  return withTransaction(async (client) => {
    const order = (
      await client.query<OrderRow>(
        `SELECT * FROM orders WHERE gateway = $1 AND gateway_order_id = $2 FOR UPDATE`,
        [gateway, u.gatewayOrderId]
      )
    ).rows[0];
    if (!order) return "not_found";

    if (u.status === "PAID") {
      if (order.status === "PAID") return "already_paid";
      if (u.amountPaise !== null && u.amountPaise < order.amount_paise) {
        console.error(`Order ${order.public_id}: paid ${u.amountPaise} but expected ${order.amount_paise}`);
        return "amount_mismatch";
      }
      await client.query(
        `UPDATE orders SET status = 'PAID', paid_at = NOW(), gateway_payment_id = COALESCE($2, gateway_payment_id), updated_at = NOW()
         WHERE id = $1`,
        [order.id, u.paymentId]
      );
      const { ruleId } = await ruleForLink(order.link_token);
      await logFunnelEvent(
        {
          tenantId: order.tenant_id,
          kind: "PAID",
          ruleId,
          productId: order.product_id,
          linkToken: order.link_token,
          orderId: order.id,
          amountPaise: order.amount_paise,
        },
        client
      );
      return "paid";
    }

    if (u.status === "FAILED") {
      if (order.status !== "CREATED") return "ignored";
      // The buyer can still retry on the same gateway order; a later success moves it to PAID.
      await client.query(`UPDATE orders SET status = 'FAILED', updated_at = NOW() WHERE id = $1`, [order.id]);
      const { ruleId } = await ruleForLink(order.link_token);
      await logFunnelEvent(
        { tenantId: order.tenant_id, kind: "PAYMENT_FAILED", ruleId, productId: order.product_id, orderId: order.id },
        client
      );
      return "failed";
    }
    return "ignored";
  });
}

/** Looks up an order for the buyer's order page. The access key is compared in constant time. */
export async function findOrderForBuyer(publicId: string, key: string | null): Promise<OrderRow | null> {
  if (!key || !/^[A-Za-z0-9]{6,40}$/.test(publicId)) return null;
  const res = await query<OrderRow>(`SELECT * FROM orders WHERE public_id = $1`, [publicId]);
  const order = res.rows[0];
  if (!order || !timingSafeEqualStr(order.access_key, key)) return null;
  return order;
}

/** If an unpaid order is still open, ask the gateway (covers a missed or slow webhook). */
export async function refreshOrderStatus(order: OrderRow): Promise<OrderRow> {
  if (order.status === "PAID" || !order.gateway_order_id || order.gateway === "stub") return order;
  try {
    const update = await providerFor(order.gateway).fetchStatus(order.gateway_order_id);
    if (update.status !== "PENDING") await applyPaymentUpdate(order.gateway, update);
  } catch (err) {
    console.error("refreshOrderStatus:", err);
  }
  const res = await query<OrderRow>(`SELECT * FROM orders WHERE id = $1`, [order.id]);
  return res.rows[0] ?? order;
}
