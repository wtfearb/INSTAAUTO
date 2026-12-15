import Link from "next/link";
import StoreShell from "@/components/store/StoreShell";
import { activeProducts, formatInr, loadStore } from "@/lib/store";

export const dynamic = "force-dynamic";

/** Public storefront: every active product. Most buyers land on a product page from a DM instead. */
export default async function HomePage() {
  const store = await loadStore();
  if (!store) {
    return (
      <StoreShell settings={null}>
        <p className="text-sm text-zinc-600">This store isn&apos;t set up yet.</p>
      </StoreShell>
    );
  }
  const products = await activeProducts(store.tenant.id);
  return (
    <StoreShell settings={store.settings}>
      {store.settings.store_tagline && <p className="mb-5 text-sm text-zinc-600">{store.settings.store_tagline}</p>}
      {products.length === 0 ? (
        <p className="text-sm text-zinc-600">Nothing for sale right now. Check back soon.</p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2">
          {products.map((p) => (
            <li key={p.id}>
              <Link href={`/p/${p.slug}`} className="block overflow-hidden rounded-xl border border-zinc-200 bg-white">
                {p.image_url && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={p.image_url} alt="" className="aspect-square w-full object-cover" />
                )}
                <div className="space-y-1 p-4">
                  <p className="font-semibold">{p.title}</p>
                  {p.subtitle && <p className="text-sm text-zinc-600">{p.subtitle}</p>}
                  <p className="text-sm">
                    <span className="font-semibold">{formatInr(p.price_paise)}</span>
                    {p.compare_at_paise && p.compare_at_paise > p.price_paise && (
                      <span className="ml-2 text-zinc-400 line-through">{formatInr(p.compare_at_paise)}</span>
                    )}
                  </p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </StoreShell>
  );
}
