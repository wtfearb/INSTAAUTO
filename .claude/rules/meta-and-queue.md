---
paths:
  - "src/lib/meta-api.ts"
  - "src/lib/ingestion.ts"
  - "src/lib/worker.ts"
  - "src/lib/poller.ts"
  - "src/lib/inbox-poller.ts"
  - "src/lib/flow.ts"
  - "src/lib/crypto.ts"
  - "src/app/api/webhooks/**"
  - "src/app/api/worker/**"
  - "src/app/api/cron/**"
  - "src/app/api/auth/meta/**"
---
# Meta API and queue rules (from manual/README.md section 3 and manual/06)

- Target Graph API v26.0. The host comes from `META_API_HOST` via `src/lib/config.ts`; tests point it at the stub.
- Unified Login: wrap `grant_type=fb_exchange_token` in try/catch. Look up accounts with
  `GET /me/assigned_instagram_accounts?fields=id,username` first, and fall back to `/me/accounts` only if empty.
  Keep `prompt=login` on the OAuth start URL in `src/app/api/auth/meta/start/route.ts` (INC-02).
- Keep `export const maxDuration = 60` on the webhook, worker drain, poll-comments and poll-inbox routes.
- Worker: sweep stale PROCESSING locks older than 5 minutes before `FOR UPDATE SKIP LOCKED` claims,
  claim at most 10, and commit and release the DB transaction before any Meta HTTP call.
- Retry rate limits (code 4, 17, 32, HTTP 429) with backoff 4s, 8s, 16s. Fail permanently on
  code 10 / subcode 2534022 (24-hour window closed) and code 100. Mark the tenant expired on code 190 (INC-03).
- The webhook handler returns 200 fast and drains with `after()`; no Meta calls before the ack.
- Conversation DMs: the first step is the private reply to the comment, so it must be one message with no pause.
  Later steps go out only after a tap. Step buttons carry `F:<ruleId>:<stepId>`; every link button uses a tracked link.
- The inbox tap check runs in taps-only mode: it answers taps in chats a campaign started, skips messages older than
  15 minutes, and never starts a chat from an ordinary DM. `webhook_events` stops a tap being answered twice.
- Never list chats together with their messages: Meta took over 10 seconds on a live account (22 Dec 2026). List chats
  first, then open only recent ones a campaign started, one at a time (Meta allows 2 inbox calls a second per account).
- A tap read from the inbox has no payload, only the button's label. Plain campaigns match it to `quick_reply_label`.
- Respect the 24-hour messaging window and Meta's private-reply limits. Tests never send real messages.
