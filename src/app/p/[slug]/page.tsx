import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import StoreShell, { PrimaryLink } from "@/components/store/StoreShell";
import { activeProductBySlug, cleanToken, formatInr, loadStore } from "@/lib/store";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ t?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const store = await loadStore();
  const product = store ? await activeProductBySlug(store.tenant.id, (await params).slug) : null;
  if (!product || !store) return {};
  return {
    title: `${product.title} · ${store.settings.store_name}`,
    description: product.subtitle || undefined,
    openGraph: product.image_url ? { images: [product.image_url] } : undefined,
  };
}

const DELIVERY_LINE: Record<string, string> = {
  DIGITAL: "Instant access right after payment.",
  WHATSAPP: "You'll get it on WhatsApp after payment.",
  MANUAL: "We'll get in touch after payment.",
};

export default async function ProductPage({ params, searchParams }: Props) {
  const store = await loadStore();
  if (!store) notFound();
  const product = await activeProductBySlug(store.tenant.id, (await params).slug);
  if (!product) notFound();

  const token = cleanToken((await searchParams).t) ?? cleanToken((await cookies()).get("ia_link")?.value);
  const checkoutHref = `/checkout/${product.slug}${token ? `?t=${token}` : ""}`;
  const discount =
    product.compare_at_paise && product.compare_at_paise > product.price_paise
      ? Math.round(100 - (product.price_paise * 100) / product.compare_at_paise)
      : 0;

  return (
    <StoreShell settings={store.settings}>
      <article className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
        {product.image_url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={product.image_url} alt="" className="max-h-[420px] w-full object-cover" />
        )}
        <div className="space-y-4 p-5">
          <div className="space-y-1">
            <h1 className="text-2xl font-bold">{product.title}</h1>
            {product.subtitle && <p className="text-zinc-600">{product.subtitle}</p>}
          </div>
          <p className="flex items-baseline gap-2">
            <span className="text-2xl font-bold">{formatInr(product.price_paise)}</span>
            {discount > 0 && (
              <>
                <span className="text-zinc-400 line-through">{formatInr(product.compare_at_paise!)}</span>
                <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-xs font-semibold text-emerald-700">{`${discount}% off`}</span>
              </>
            )}
          </p>
          <PrimaryLink href={checkoutHref}>Buy now</PrimaryLink>
          <p className="text-center text-xs text-zinc-500">{DELIVERY_LINE[product.delivery_type]} Secure payment by UPI, card or netbanking.</p>
          {product.description && (
            <div className="whitespace-pre-line border-t border-zinc-100 pt-4 text-sm leading-relaxed text-zinc-700">
              {product.description}
            </div>
          )}
        </div>
      </article>
    </StoreShell>
  );
}
