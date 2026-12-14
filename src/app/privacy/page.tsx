import type { Metadata } from "next";
import StoreShell from "@/components/store/StoreShell";
import { loadStore } from "@/lib/store";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Privacy policy" };

/**
 * Template privacy policy for one store. It describes what this app actually stores.
 * Each client should read it, set PRIVACY_EFFECTIVE_DATE, and have it checked for their business.
 */
export default async function PrivacyPage() {
  const store = await loadStore().catch(() => null);
  const s = store?.settings ?? null;
  const name = s?.store_name || process.env.STORE_NAME || "This store";
  const contact = s?.support_email;
  const date = process.env.PRIVACY_EFFECTIVE_DATE || "the date this store went live";

  return (
    <StoreShell settings={s}>
      <article className="space-y-5 rounded-xl border border-zinc-200 bg-white p-5 text-sm leading-relaxed text-zinc-700">
        <header className="space-y-1">
          <h1 className="text-2xl font-bold text-zinc-900">Privacy policy</h1>
          <p className="text-xs text-zinc-500">{name} · effective from {date}</p>
        </header>

        <section className="space-y-2">
          <h2 className="font-semibold text-zinc-900">What we collect</h2>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              When you comment on or message our Instagram account: your Instagram username, the account id Instagram gives us,
              the text of the comment or message, and when it was sent.
            </li>
            <li>When you open a link we sent you: that it was opened and when.</li>
            <li>When you buy: your name, email, mobile number, what you bought and the amount.</li>
          </ul>
          <p>
            Payments are handled by our payment provider (Razorpay or Cashfree). We never see or store your card, UPI or bank
            details; we only receive whether the payment succeeded and its reference number.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="font-semibold text-zinc-900">How we use it</h2>
          <p>
            To reply to your comment or message, send you the link you asked for, process your order, deliver what you bought,
            and help you if something goes wrong. We count clicks and sales to see which posts work. We don&apos;t sell your data
            or share it with anyone except the payment provider and the services that run this website.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="font-semibold text-zinc-900">Security and how long we keep it</h2>
          <p>
            Our Instagram access key is stored encrypted. Messages from Instagram and the payment provider are checked with
            their signatures before we act on them. We keep conversation data only as long as needed to run our replies, and
            order records as long as the law requires for accounting.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="font-semibold text-zinc-900">Your choices</h2>
          <p>
            You can ask us to delete your data at any time. See <a className="underline" href="/data-deletion">data deletion</a>
            {contact ? (
              <>
                {" "}or email <a className="underline" href={`mailto:${contact}`}>{contact}</a>.
              </>
            ) : (
              "."
            )}
          </p>
        </section>
      </article>
    </StoreShell>
  );
}
