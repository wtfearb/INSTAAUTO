# INSTAAUTO

Instagram comment-to-DM automation for small Instagram sellers (package name: metaauto-ig-dm).
Built first for the owner's own account, then white-labelled: one Meta app per client, in the client's name.
Stack: Next.js 15 (App Router, TypeScript) on Vercel Hobby, Supabase Postgres 16 through `pg` (no supabase-js),
Meta Graph API v26.0 (Instagram API with Unified Login), Tailwind 4.

## How we work
- Plan and document before building. Confirm the plan with the owner before writing feature code.
- Ask before: git push, any deploy, migrations against a real database, changing live Meta app settings,
  sending real DMs or emails, or touching production env vars.
- Keep diffs small and run the checks below before calling anything done.
- Work on a branch. Pushing `main` puts both Vercel projects live (the main site and the client copy).
  Pushing a branch only makes a preview, but previews share the live database: save test campaigns switched off.

## Commands
- `npm run dev` starts the app on :3000
- `npm run typecheck`, `npm test` and `npx tsx scripts/test-flow.ts` (conversation DM checks, no database) before every commit.
  `npm test` runs `tests/unit` (needs nothing running) and `tests/integration` (real code on a throwaway database it makes
  and drops on the local Postgres, with a pretend Meta inside the test). Fix a bug by adding a failing test there first
- `npm run lint` does not work yet: ESLint was never set up, so it only opens a setup question
- `npm run build` before anything that will be deployed
- End-to-end tests run locally against a Meta stand-in and a local Postgres, never real Meta:
  1. `npx tsx scripts/stubs/meta-stub.ts` (port 4010); start the app with `META_GRAPH_BASE=http://127.0.0.1:4010/v26.0`
  2. Local DB at `postgresql://postgres@127.0.0.1:54329/instaauto` (or set `DATABASE_URL`), with every file in
     `supabase/migrations/` applied in number order. The tests empty its tables, so never point them at a real database
  3. One at a time (they share the database): `npx tsx scripts/e2e/phase0.ts`, `phase1.ts`,
     `phase3.ts` (store off, `ALLOW_LOG_MAIL=1`), `phase5-flows.ts` (conversation DMs and the inbox tap check),
     `phase4.ts` (email; app started with `MAIL_MODE=resend` and Resend pointed at the stub, see the file header),
     `phase6-admin-login.ts` (admin login page), `phase7-taps.ts` (plain campaign button taps, slow inbox, link clicks),
     `phase8-reliability.ts` (one bad event in a webhook call, messages that go out by themselves),
     `phase9-clicks.ts` (every admin and client button clicked in a hidden Chrome; add a part name to run one page, and
     `STORE_ENABLED=1` for the app and the script to click the shop),
     `phase2.ts` (only with `STORE_ENABLED=1` and test payment values)
- `npm run test:webhook` sends a signed sample webhook

## Where things are
- `src/app/api/webhooks/instagram`: Meta webhook (fast ack, then drain)
- `src/app/api/worker/drain`, `src/app/api/cron/*`: queue worker and cron entry points
- `src/lib/meta-api.ts` Graph API client, `ingestion.ts` webhook and poll intake, `worker.ts` outbound queue,
  `limits.ts` hourly limit, holds when Instagram pushes back, and the owner's alert email
- `src/lib/flow.ts`: conversation DMs, meaning a campaign's steps of text, buttons, quick replies, cards, pictures
  and pauses, plus Instagram's limits. Editor, phone preview and templates: `src/components/admin/FlowEditor.tsx`
- `src/lib/inbox-poller.ts` and `src/app/api/cron/poll-inbox`: the inbox tap check, run every minute. It is the backup
  for taps whose webhook doesn't arrive
- Every client's Meta app needs webhooks on (`messages`, `messaging_postbacks`, and Webhook Subscription for the
  account). Without them Meta refused replies after a tap (code 10 / 2534022); with them taps were answered in
  seconds on an unpublished app, for a tester and for two accounts with no role on it (22 Dec 2026).
  Steps: `manual/CLIENT_SETUP_GUIDE.md` section 7
- `src/lib/rule-engine.ts` (campaign matching) with `comment-words.ts` (whole words, typing slips, ready-made phrases), `funnel.ts`, `clients.ts`, `client-steps.ts`: automation rules, DM links, client setup
- `src/middleware.ts`, `src/lib/admin-session.ts`: admin access. `/admin/login` sets a signed 7-day cookie; scripts and
  tests may send the password as a Basic Auth header instead
- `src/lib/payments/`: Razorpay, Cashfree and a stub (store is off unless `STORE_ENABLED=1`)
- `src/db/`: pg pool and types. `supabase/migrations/`: numbered SQL migrations, 0001 to 0007 (0006 adds conversation DMs,
  0007 sending limits and the phrase switch)
- `manual/`: architecture, incidents (INC-01 to INC-10) and the client setup guide

## Non-negotiables (each fixed a real production incident; details in manual/README.md section 3)
- Never commit `.env*` files, print tokens, or paste Bearer tokens into commands. Env var names are in `.env.example`.
- Webhooks: verify `X-Hub-Signature-256` over the raw body with `timingSafeEqual`, dedupe by event id,
  keep the self-loop guard (account id AND case-insensitive username, plus `is_echo`).
- Every `public.*` table has row level security enabled.
- Only daily crons in `vercel.json` (Hobby plan). The every-minute and five-minute jobs run in Supabase `pg_cron` + `pg_net`.
- More rules load automatically when you work in Meta, queue or database files (see `.claude/rules/`).

## Product docs
- The PRD, business plan and Claude setup plan are Claude Docs, not files in this repo.
  Ask the owner rather than guessing product decisions.

# Compact instructions
When compacting, keep failing test names and output, open decisions, files changed, and any step waiting on the owner.
