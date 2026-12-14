import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import CheckoutForm from "@/components/store/CheckoutForm";
import StoreShell from "@/components/store/StoreShell";
import { activeProductBySlug, cleanToken, formatInr, loadStore, safeAccent } from "@/lib/store";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false } };

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ t?: string }> };

export default async function CheckoutPage({ params, searchParams }: Props) {
  const store = await loadStore();
  if (!store) notFound();
  const product = await activeProductBySlug(store.tenant.id, (await params).slug);
  if (!product) notFound();
  const token = cleanToken((await searchParams).t) ?? cleanToken((await cookies()).get("ia_link")?.value);
  const price = formatInr(product.price_paise);

  return (
    <StoreShell settings={store.settings}>
      <div className="space-y-5">
        <Link href={`/p/${product.slug}${token ? `?t=${token}` : ""}`} className="text-sm text-zinc-500 underline">
          Back
        </Link>
        <section className="flex items-center gap-3 rounded-xl border border-zinc-200 bg-white p-4">
          {product.image_url && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={product.image_url} alt="" className="h-14 w-14 rounded-lg object-cover" />
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold">{product.title}</p>
            {product.subtitle && <p className="truncate text-sm text-zinc-500">{product.subtitle}</p>}
          </div>
          <p className="font-bold">{price}</p>
        </section>
        <section className="rounded-xl border border-zinc-200 bg-white p-4">
          <CheckoutForm slug={product.slug} token={token} accent={safeAccent(store.settings.accent_color)} priceLabel={price} />
        </section>
        <p className="text-center text-xs text-zinc-500">
          Payment goes straight to {store.settings.store_name || "the seller"}. UPI, cards and netbanking accepted.
        </p>
      </div>
    </StoreShell>
  );
}
