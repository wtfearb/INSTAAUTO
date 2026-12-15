import Link from "next/link";
import type { ReactNode } from "react";
import { supportWhatsapp } from "@/lib/config";

/** Layout for INSTAAUTO's own pages: the public page, start request and the client home. */
export default function SiteShell({ children, signedIn = false }: { children: ReactNode; signedIn?: boolean }) {
  const wa = supportWhatsapp();
  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900">
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-3">
          <Link href="/" className="font-semibold tracking-tight">INSTAAUTO</Link>
          <nav className="flex items-center gap-3 text-sm">
            {signedIn ? (
              <form action="/api/client/sign-out" method="post">
                <button className="text-zinc-600 underline">Sign out</button>
              </form>
            ) : (
              <Link href="/account/sign-in" className="text-zinc-600 underline">Client sign-in</Link>
            )}
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8">{children}</main>
      <footer className="mx-auto max-w-3xl space-y-1 px-4 pb-10 pt-4 text-xs text-zinc-500">
        {wa && (
          <p>
            Questions? <a className="underline" href={`https://wa.me/${wa}`}>Message us on WhatsApp</a>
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

export function Card({ children }: { children: ReactNode }) {
  return <section className="rounded-xl border border-zinc-200 bg-white p-5">{children}</section>;
}
