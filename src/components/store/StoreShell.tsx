import Link from "next/link";
import type { ReactNode } from "react";
import type { TenantSettingsRow } from "@/db/types";
import { safeAccent } from "@/lib/store";

/** Light, mobile-first layout for buyers arriving from an Instagram DM. */
export default function StoreShell({ settings, children }: { settings: TenantSettingsRow | null; children: ReactNode }) {
  const accent = safeAccent(settings?.accent_color);
  const name = settings?.store_name || "Store";
  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900" style={{ ["--accent" as string]: accent }}>
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
          <Link href="/shop" className="flex items-center gap-2">
            {settings?.logo_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={settings.logo_url} alt="" className="h-8 w-8 rounded-full object-cover" />
            ) : (
              <span
                className="flex h-8 w-8 items-center justify-center rounded-full text-sm font-semibold text-white"
                style={{ background: accent }}
              >
                {name.charAt(0).toUpperCase()}
              </span>
            )}
            <span className="font-semibold">{name}</span>
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-6">{children}</main>
      <footer className="mx-auto max-w-3xl space-y-1 px-4 pb-10 pt-4 text-xs text-zinc-500">
        {settings?.support_email && (
          <p>
            Questions? Email <a className="underline" href={`mailto:${settings.support_email}`}>{settings.support_email}</a>
          </p>
        )}
        <p>
          <Link className="underline" href="/privacy">Privacy</Link> ·{" "}
          <Link className="underline" href="/data-deletion">Data deletion</Link>
        </p>
      </footer>
    </div>
  );
}

export function PrimaryLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="block w-full rounded-lg px-4 py-3 text-center text-base font-semibold text-white shadow-sm"
      style={{ background: "var(--accent)" }}
    >
      {children}
    </Link>
  );
}
