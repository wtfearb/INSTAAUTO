import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Privacy Policy — MetaAuto",
};

export default function PrivacyPage() {
  return (
    <article className="mx-auto max-w-3xl space-y-6 rounded-xl border border-zinc-800 bg-zinc-900/50 p-6 sm:p-8">
      <div className="space-y-2 border-b border-zinc-800 pb-4">
        <h1 className="text-2xl font-semibold text-white">Privacy Policy</h1>
        <p className="text-xs text-zinc-400">
          Effective Date: December 12, 2026
        </p>
      </div>

      <section className="space-y-2 text-sm leading-relaxed text-zinc-300">
        <h2 className="text-base font-medium text-white">1. Data We Collect</h2>
        <p>
          MetaAuto connects to Meta&apos;s Instagram Graph API via Facebook
          Login for Business (Unified Login). We store only the minimum data
          required to operate Comment-to-DM and Direct Message automations:
        </p>
        <ul className="list-disc space-y-1 pl-5 text-zinc-400">
          <li>
            Your Instagram Business Account ID, username, and encrypted OAuth
            access token.
          </li>
          <li>
            Webhook event identifiers (<code>comment_id</code>,{" "}
            <code>message_id</code>) and payloads solely for idempotency
            deduplication and rule execution.
          </li>
          <li>
            Instagram-scoped user IDs (IGSID) and 24-hour messaging window
            timestamps for active conversation state management.
          </li>
        </ul>
      </section>

      <section className="space-y-2 text-sm leading-relaxed text-zinc-300">
        <h2 className="text-base font-medium text-white">2. How We Use Data</h2>
        <p>
          Data is used exclusively to match incoming comments and messages
          against your configured automation rules and deliver replies via{" "}
          <code>graph.facebook.com/v26.0</code>. We never sell, rent, or share
          Instagram user data with third parties.
        </p>
      </section>

      <section className="space-y-2 text-sm leading-relaxed text-zinc-300">
        <h2 className="text-base font-medium text-white">
          3. Security &amp; Retention
        </h2>
        <p>
          Access tokens are encrypted at rest using AES-256-GCM. Webhook
          payloads are verified with HMAC-SHA256 (<code>X-Hub-Signature-256</code>
          ). You may revoke access or request deletion at any time.
        </p>
      </section>
    </article>
  );
}
