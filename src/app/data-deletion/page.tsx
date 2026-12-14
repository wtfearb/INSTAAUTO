import type { Metadata } from "next";
import StoreShell from "@/components/store/StoreShell";
import { loadStore } from "@/lib/store";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Data deletion" };

/** Data deletion instructions (Meta asks every app for this page). */
export default async function DataDeletionPage() {
  const store = await loadStore().catch(() => null);
  const s = store?.settings ?? null;
  const contact = s?.support_email;
  const ig = store?.tenant.ig_username;

  return (
    <StoreShell settings={s}>
      <article className="space-y-5 rounded-xl border border-zinc-200 bg-white p-5 text-sm leading-relaxed text-zinc-700">
        <h1 className="text-2xl font-bold text-zinc-900">Delete your data</h1>
        <p>To have your data removed, send us a request with your Instagram username (and your order id if you bought something):</p>
        <ul className="list-disc space-y-1 pl-5">
          {contact && (
            <li>
              Email <a className="underline" href={`mailto:${contact}?subject=Data%20deletion%20request`}>{contact}</a>, or
            </li>
          )}
          <li>Send a direct message to {ig ? `@${ig}` : "our Instagram account"} saying &ldquo;delete my data&rdquo;.</li>
        </ul>
        <p>
          We delete your comments, messages, link history and conversation records within 30 days and confirm when it&apos;s
          done. Order records may be kept where the law requires them for accounting.
        </p>
        <h2 className="font-semibold text-zinc-900">Stop us using your Instagram data</h2>
        <p>
          You can also stop all automated messages from us by blocking or restricting our account in Instagram, or by deleting
          your comment.
        </p>
      </article>
    </StoreShell>
  );
}
