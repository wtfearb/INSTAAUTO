import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Data Deletion Instructions — MetaAuto",
};

export default function DataDeletionPage() {
  return (
    <article className="mx-auto max-w-3xl space-y-6 rounded-xl border border-zinc-800 bg-zinc-900/50 p-6 sm:p-8">
      <div className="space-y-2 border-b border-zinc-800 pb-4">
        <h1 className="text-2xl font-semibold text-white">
          User Data Deletion Instructions
        </h1>
        <p className="text-xs text-zinc-400">
          Meta Platform Compliance &amp; Account Removal
        </p>
      </div>

      <section className="space-y-3 text-sm leading-relaxed text-zinc-300">
        <p>
          MetaAuto respects your privacy and provides full control over your
          Instagram Business Account data, automation rules, conversation logs,
          and webhook records.
        </p>
        <h2 className="text-base font-medium text-white">
          How to Remove Your Data
        </h2>
        <ol className="list-decimal space-y-2 pl-5 text-zinc-400">
          <li>
            Open your Facebook Account &rarr;{" "}
            <strong className="text-zinc-200">
              Settings &amp; Privacy &rarr; Settings &rarr; Business Integrations
            </strong>
            .
          </li>
          <li>
            Locate <strong className="text-zinc-200">MetaAuto</strong> and click{" "}
            <strong className="text-zinc-200">Remove</strong> to revoke OAuth
            permissions immediately.
          </li>
          <li>
            To purge all stored tenant records, automation rules, webhook
            events, conversations, and outbound jobs from PostgreSQL, contact
            your workspace administrator or delete the corresponding row in the{" "}
            <code>tenants</code> table (cascades to all dependent tables).
          </li>
        </ol>
      </section>
    </article>
  );
}
