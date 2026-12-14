import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { query } from "@/db/client";
import type { ProductRow } from "@/db/types";
import AutoRefresh from "@/components/store/AutoRefresh";
import StoreShell, { PrimaryLink } from "@/components/store/StoreShell";
import { findOrderForBuyer, refreshOrderStatus } from "@/lib/orders";
import { digitsOnly, formatInr, loadStore } from "@/lib/store";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false }, referrer: "no-referrer" };

type Props = { params: Promise<{ publicId: string }>; searchParams: Promise<{ k?: string }> };

/**
 * The buyer's order page. It needs the private key from the link the buyer was sent back
 * with, so order ids alone reveal nothing. The download link only shows once paid.
 */
export default async function OrderPage({ params, searchParams }: Props) {
  const store = await loadStore();
  const found = await findOrderForBuyer((await params).publicId, (await searchParams).k ?? null);
  if (!store || !found || found.tenant_id !== store.tenant.id) notFound();
  const order = await refreshOrderStatus(found);
  const product = order.product_id
    ? (await query<ProductRow>(`SELECT * FROM products WHERE id = $1`, [order.product_id])).rows[0] ?? null
    : null;
  const s = store.settings;
  const wa = digitsOnly(s.whatsapp_number);
  const waLink = wa
    ? `https://wa.me/${wa.length === 10 ? `91${wa}` : wa}?text=${encodeURIComponent(
        `Hi, I paid for ${order.product_title}. My order id is ${order.public_id}.`
      )}`
    : null;

  return (
    <StoreShell settings={s}>
      <div className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5">
        {order.status === "PAID" && (
          <>
            <h1 className="text-xl font-bold">Payment received. Thank you, {order.buyer_name.split(" ")[0]}!</h1>
            <p className="text-sm text-zinc-600">
              {order.product_title} · {formatInr(order.amount_paise)} · Order {order.public_id}
            </p>
            {product?.delivery_type === "DIGITAL" && product.delivery_url && (
              <>
                <PrimaryLink href={product.delivery_url}>Open your purchase</PrimaryLink>
                <p className="text-xs text-zinc-500">Bookmark this page. The link above stays here for you.</p>
              </>
            )}
            {product?.delivery_type === "WHATSAPP" && waLink && (
              <PrimaryLink href={waLink}>Get it on WhatsApp</PrimaryLink>
            )}
            {product?.delivery_note && <p className="whitespace-pre-line text-sm text-zinc-700">{product.delivery_note}</p>}
          </>
        )}
        {order.status === "CREATED" && (
          <>
            <AutoRefresh />
            <h1 className="text-xl font-bold">Confirming your payment…</h1>
            <p className="text-sm text-zinc-600">
              This usually takes a few seconds and the page updates by itself. If money left your account, it&apos;s safe:
              keep this page and order id {order.public_id}.
            </p>
          </>
        )}
        {order.status === "FAILED" && (
          <>
            <h1 className="text-xl font-bold">The payment didn&apos;t go through</h1>
            <p className="text-sm text-zinc-600">No money was taken for order {order.public_id}. You can try again.</p>
            {product?.is_active && <PrimaryLink href={`/checkout/${product.slug}`}>Try again</PrimaryLink>}
          </>
        )}
        {order.status === "REFUNDED" && (
          <h1 className="text-xl font-bold">This order was refunded</h1>
        )}
        {(s.support_email || waLink) && order.status !== "CREATED" && (
          <p className="border-t border-zinc-100 pt-3 text-xs text-zinc-500">
            Need help? {waLink && <a className="underline" href={waLink}>Message us on WhatsApp</a>}
            {waLink && s.support_email && " or "}
            {s.support_email && <a className="underline" href={`mailto:${s.support_email}`}>email {s.support_email}</a>}
            {` and mention order ${order.public_id}.`}
          </p>
        )}
      </div>
    </StoreShell>
  );
}
