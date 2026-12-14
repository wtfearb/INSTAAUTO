# MetaAuto (`wtfearb/INSTAAUTO`)

> **Setting up a new client or moving to the funnel version?** Follow [`CLIENT_SETUP_GUIDE.md`](./CLIENT_SETUP_GUIDE.md).


**Official Meta Graph API `v26.0` Instagram Comment-to-DM & DM Automation Platform**  
*Self-hosted on Next.js 15 (Vercel Hobby) + Supabase PostgreSQL 16 (`pg_cron` + `pg_net` + Vault)*

> **Agent & Developer Handoff Notice:** Phase 1 is **live and production-verified** on `@<your_account>`. Before modifying any code, database migration, or deployment config, read the **Non-Negotiable Engineering Invariants** section below and review [`docs/phase1-lifecycle/`](./docs/phase1-lifecycle/) so you do not regress previously resolved production incidents (`INC-01`–`INC-10`).

---

## 1. Current Production State Snapshot

| Property | Live Production Value |
| :--- | :--- |
| **Lifecycle Stage** | **Phase 1 Complete & Live** → Ready for **Phase 2** (Customizable Production Site, Multi-Step DM FSM & WhatsApp Cloud API Handoff) |
| **Production URL** | `https://<your-app>.vercel.app` (Vercel Hobby) |
| **Verified Release Commit** | `375bbb0` (Hardened from initial repo `nabhilabs/METAAUTO`) |
| **Database & Scheduler** | Supabase Free · Project Ref `<SUPABASE_PROJECT_REF>` · PostgreSQL 16 (IPv4 Transaction Pooler `:6543`) |
| **Connected Instagram Account** | `@<your_account>` (`ig_account_id: <IG_ACCOUNT_ID>`) |
| **Meta Developer App** | `<Meta app name>` (`META_APP_ID: <META_APP_ID>`) — **Status: `Published` (Live since Dec 13, 2026)** |
| **Unified Login Config** | `Instagram API (Unified login)` (`META_CONFIG_ID: <META_CONFIG_ID>`) |
| **Business Portfolio** | `<Business portfolio>` (`business_id: <BUSINESS_ID>`) |
| **Direct Meta API & Infra Cost** | ₹0 / month (Standard Access on owned Professional account + Vercel Hobby + Supabase Free) |
| **Verified Baseline Telemetry** | **6 / 6 `SENT`** outbound jobs (Attempt `1`, 0 errors) · **5 Webhook Events** · `0` Required Actions · `0%` Rate Limit · Autonomous 5-min cron returning **`HTTP 200 OK`** |

---

## 2. System Architecture

MetaAuto uses a **dual-layer ingestion** model (real-time Meta Webhooks + 5-minute Supabase polling fallback) feeding a **single idempotent PostgreSQL queue worker** so neither viral comment bursts nor Standard Access webhook drops cause lost leads or duplicate DMs.

```text
[Instagram Follower]
   │ Comments keyword (e.g., "LINK") or sends DM / Quick Reply tap
   ▼
[Meta Platform — Graph API v26.0]
   │
   ├─► (1) Real-Time HTTPS POST ──► /api/webhooks/instagram (maxDuration = 60)
   │                                  ├─ Raw-body HMAC-SHA256 verify (timingSafeEqual)
   │                                  ├─ Dedupe via webhook_events (event_id)
   │                                  ├─ Dual-key Self-Loop Guard (ig_account_id + ig_username + is_echo)
   │                                  ├─ Match active automation_rules
   │                                  ├─ Enqueue PRIVATE_REPLY + PUBLIC_COMMENT_REPLY -> outbound_jobs
   │                                  ├─ Return HTTP 200 OK immediately (fast ack)
   │                                  └─ Next.js 15 after() -> drainOutboundJobs()
   │
   └─► (2) Autonomous 5-Min Cron (Supabase pg_cron + pg_net + Vault `metaauto_cron_secret`)
         ├─ GET  /api/cron/poll-comments -> Polls recent media/comments -> Same ingestion pipeline -> after(drain)
         └─ POST /api/worker/drain       -> Reclaims PROCESSING locks > 5m -> Claims LIMIT 10 (SKIP LOCKED)
                                            -> Releases DB TX -> Calls Graph API v26.0 -> SENT / Backoff / FAILED
```

### Core Platform Capabilities (Live in Phase 1)
* **Comment-to-DM (`PRIVATE_REPLY`) + Public Comment Reply (`PUBLIC_COMMENT_REPLY`):** Supports `CONTAINS`, `EXACT`, `STARTS_WITH`, `REGEX`, and `ANY` rules scoped to specific `media_id` or `*` (all posts/reels), with Quick Reply buttons and rotating public comment reply variants.
* **Inbound DM & 24-Hour Window Tracking:** Logs inbound `messages` webhooks and tracks `WINDOW_24H_OPEN` / `WINDOW_CLOSED` per `(tenant, IGSID)` in `public.conversations`.
* **Zero-Trust Frontend Dashboard:** Protected by constant-time Basic Auth (`ADMIN_PASSWORD`). Includes Account Connect (Unified Login OAuth popup), Rule Builder, Local Dry-Run Rule Tester (zero Meta API calls), and live Outbound Jobs / Webhook Events audit tables.
* **Public Compliance Routes:** `/privacy` and `/data-deletion` publicly reachable for Meta Live Publish and App Review compliance.

---

## 3. Non-Negotiable Engineering Invariants (DO NOT BREAK)

Every rule below corresponds to a real production defect or platform constraint already solved during Phase 1 (`INC-01`–`INC-10`). **Do not remove or relax any of these in Phase 2/3:**

1. **Unconditional Serverless Pool Caching (`src/db/client.ts:41`):** `globalThis.__pgPool = pool;` must **never** be gated behind `NODE_ENV !== "production"`. Always connect via Supabase's **IPv4 Transaction/Session Pooler (`:6543`)** with `max: 5`—never direct IPv6 `:5432` (`INC-01`).
2. **Graph API `v26.0` Unified Login Semantics (`src/lib/meta-api.ts:215-257`):**
   * Always target `https://graph.facebook.com/v26.0/...`.
   * Treat `grant_type=fb_exchange_token` inside `try/catch` (Unified Login BISU tokens do not support/require it).
   * Query `GET /v26.0/me/assigned_instagram_accounts?fields=id,username` with Bearer auth **first**, falling back to `/v26.0/me/accounts` only if empty.
   * Keep `prompt: "login"` on the OAuth popup URL (`src/components/DashboardClient.tsx:129`) (`INC-02`).
3. **Vercel Hobby Cron Constraint (`vercel.json`):** Keep `"crons": []` in `vercel.json` while hosting on Vercel Hobby (sub-daily crons break deploys). All `*/5 * * * *` jobs run via Supabase `pg_cron` + `pg_net` with `timeout_milliseconds := 15000` (`DOC-P1-05`).
4. **Serverless Worker Resilience (`src/lib/worker.ts`):**
   * Retain `export const maxDuration = 60;` on `/api/webhooks/instagram`, `/api/worker/drain`, and `/api/cron/poll-comments`.
   * Keep the 5-minute stale `PROCESSING` lock sweeper (`updated_at < NOW() - INTERVAL '5 minutes'`) before `FOR UPDATE SKIP LOCKED` claims.
   * Keep batch claims bounded (`LIMIT 10`) and always commit/release the DB transaction **before** making Meta HTTP calls.
   * Retry all four Meta rate-limit signals (`code 4`, `code 17`, `code 32`, `HTTP 429`) with exponential backoff (`4s → 8s → 16s`); permanently fail `code 10 / subcode 2534022` (24h window closed) and `code 100`; mark tenant expired on `code 190` (`INC-03`).
5. **Raw-Body Webhook Verification & Dual-Key Self-Loop Guard:**
   * Always compute `X-Hub-Signature-256` over raw `await req.text()` using `crypto.timingSafeEqual` (`src/lib/crypto.ts:53-76`).
   * Keep both `ig_account_id` AND case-insensitive `ig_username` checks in `src/lib/ingestion.ts:80-86` (polled comments occasionally omit `from.id`), plus `is_echo` for DMs (`INC-04`, `INC-05`).
6. **Row Level Security (RLS) on All `public.*` Tables:** Every table in `public.*` must have `ENABLE ROW LEVEL SECURITY` so Supabase's PostgREST `anon` surface stays locked down (`INC-05`).
7. **Zero-Plaintext Secret Hygiene:** Never commit `.env*` files, never hardcode tokens, and never paste raw Bearer tokens into shell history—load `.env.local` into process memory and store scheduler tokens in Supabase Vault (`INC-07`, `INC-09`).

---

## 4. Repository Map & Documentation Index

### Key Application Files
```text
.
├── src/
│   ├── middleware.ts                         # Constant-time Basic Auth + public/webhook/cron bypasses
│   ├── db/
│   │   └── client.ts                         # Singleton pg.Pool (max: 5, SSL, unconditional globalThis cache)
│   ├── lib/
│   │   ├── crypto.ts                         # AES token encryption (TOKEN_ENCRYPTION_KEY) & HMAC timingSafeEqual
│   │   ├── meta-api.ts                       # Graph API v26.0 client & Unified Login OAuth code exchange
│   │   ├── ingestion.ts                      # Deduplication, dual-key self-loop guard, rule matching, enqueue
│   │   └── worker.ts                         # Stale-lock sweeper, SKIP LOCKED claim (LIMIT 10), Meta error router
│   ├── components/
│   │   └── DashboardClient.tsx               # Operator UI, Unified Login popup (prompt=login), Dry-Run Tester
│   └── app/
│       ├── privacy/                          # Public Meta compliance page
│       ├── data-deletion/                    # Public Meta compliance page
│       └── api/
│           ├── auth/meta/callback/route.ts   # Unified Login OAuth callback
│           ├── webhooks/instagram/route.ts   # GET challenge + POST HMAC verify + after(drain) [maxDuration=60]
│           ├── cron/poll-comments/route.ts   # Bearer CRON_SECRET polling fallback + after(drain) [maxDuration=60]
│           ├── worker/drain/route.ts         # Bearer CRON_SECRET queue drain [maxDuration=60]
│           ├── dashboard/route.ts            # Admin-protected telemetry & logs
│           ├── rules/                        # Admin-protected CRUD & testing
│           └── jobs/                         # Admin-protected manual retry
├── supabase/
│   └── migrations/
│       └── 0001_initial_schema.sql           # pgcrypto + 5 core tables (tenants, automation_rules, webhook_events, conversations, outbound_jobs)
├── docs/
│   └── phase1-lifecycle/                     # Complete 7-module Phase 1 architecture, audit & post-mortem archive
├── vercel.json                               # Explicitly {"crons": []} for Vercel Hobby compatibility
└── .env.example                              # Complete environment contract
```

### Complete Phase 1 Lifecycle Documentation (`docs/phase1-lifecycle/`)

| File | Doc ID | What You Will Find Inside |
| :--- | :--- | :--- |
| [`01_architecture_policy_api.md`](./docs/phase1-lifecycle/01_architecture_policy_api.md) | `DOC-P1-01` | Meta Graph API `v26.0` Unified Login model, official limits (`750/hr` Private Reply, `12/min` cap, 24h DM rule), viral queue math, Standard Access catch & ADRs |
| [`02_codebase_audit_and_hardening.md`](./docs/phase1-lifecycle/02_codebase_audit_and_hardening.md) | `DOC-P1-02` | Full 8-gate pre-deploy red-team audit (`nabhilabs/METAAUTO` → `commit 375bbb0`), exact line diffs, middleware security matrix & PR regression checklist |
| [`03_infrastructure_env_database.md`](./docs/phase1-lifecycle/03_infrastructure_env_database.md) | `DOC-P1-03` | Vercel Hobby + Supabase IPv4 Pooler (`:6543`), env registry, 5-table schema, RLS lockup SQL, `@<your_account>` handle sync & dry-run gate |
| [`04_meta_app_wiring_and_live_publish.md`](./docs/phase1-lifecycle/04_meta_app_wiring_and_live_publish.md) | `DOC-P1-04` | Meta Developer App wiring, Unified Login redirect, webhook handshake, mobile toggle, `subscribed_apps`, `6/6 SENT` telemetry & Live Publish verification |
| [`05_autonomous_cron_and_queue_safety_net.md`](./docs/phase1-lifecycle/05_autonomous_cron_and_queue_safety_net.md) | `DOC-P1-05` | PowerShell verification, Supabase Vault + `pg_cron` + `pg_net` SQL, `200 OK` telemetry, idempotent secret rotation & `cron-job.org` fallback |
| [`06_error_and_incident_postmortem.md`](./docs/phase1-lifecycle/06_error_and_incident_postmortem.md) | `DOC-P1-06` | All 10 incidents (`INC-01`–`INC-10`) in Symptom → Root Cause → Exact Fix → Guardrail format |
| [`07_production_readiness_phase2_bridge.md`](./docs/phase1-lifecycle/07_production_readiness_phase2_bridge.md) | `DOC-P1-07` | Sprint 0 lockup checklist, MVP-to-Production gap analysis, Phase 2 customizable site + WhatsApp blueprint, `v2.0` DDL plan & Phase 3 Tech Provider path |

---

## 5. Environment Variables Contract

All secrets are stored exclusively in Vercel Production Environment Variables and git-ignored `.env.local` (see `.env.example`):

| Variable | Required | Purpose & Constraints |
| :--- | :---: | :--- |
| `DATABASE_URL` | Yes | Supabase **Pooler** URI (`aws-0-<region>.pooler.supabase.com:6543/postgres`) |
| `PUBLIC_BASE_URL` | Yes | `https://<your-app>.vercel.app` (**no trailing slash**) |
| `META_APP_ID` | Yes | `<META_APP_ID>` |
| `META_CONFIG_ID` | Yes | `<META_CONFIG_ID>` (Unified Login Configuration ID) |
| `META_APP_SECRET` | Yes | Server-side OAuth exchange + `X-Hub-Signature-256` HMAC verification |
| `META_ACCESS_TOKEN` | Yes | Server-side Graph API `v26.0` Bearer token |
| `WEBHOOK_VERIFY_TOKEN` | Yes | Must match Meta Section 3 (*Configure webhooks*) verify token |
| `TOKEN_ENCRYPTION_KEY` | Yes | 32-byte random hex (`openssl rand -hex 32`); decouples DB token encryption from `META_APP_SECRET` |
| `CRON_SECRET` | Yes | 64-char hex mirrored in Supabase Vault (`metaauto_cron_secret`) |
| `ADMIN_PASSWORD` | Yes | Constant-time HTTP Basic Auth password protecting `/` and admin APIs |

---

## 6. Local Operations, Verification & Health Checks

### 6.1 Local Development
```bash
npm install
npm run dev
```

### 6.2 Safe PowerShell Endpoint & Subscription Verification (Windows)
Never paste raw tokens inline. Load `.env.local` into process memory only:

```powershell
Get-Content .env.local | ForEach-Object {
  if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$') {
    [Environment]::SetEnvironmentVariable($matches[1], $matches[2].Trim('"').Trim("'"), 'Process')
  }
}

# Verify Meta account webhook subscription
Invoke-RestMethod -Method Get `
  -Uri "[https://graph.facebook.com/v26.0/<IG_ACCOUNT_ID>/subscribed_apps](https://graph.facebook.com/v26.0/<IG_ACCOUNT_ID>/subscribed_apps)" `
  -Headers @{ Authorization = "Bearer $env:META_ACCESS_TOKEN" } | ConvertTo-Json -Depth 5

# Verify live cron endpoints on Vercel
Invoke-RestMethod -Method Get `
  -Uri "[https://<your-app>.vercel.app/api/cron/poll-comments](https://<your-app>.vercel.app/api/cron/poll-comments)" `
  -Headers @{ Authorization = "Bearer $env:CRON_SECRET" } | ConvertTo-Json -Depth 5

Invoke-RestMethod -Method Post `
  -Uri "[https://<your-app>.vercel.app/api/worker/drain](https://<your-app>.vercel.app/api/worker/drain)" `
  -Headers @{ Authorization = "Bearer $env:CRON_SECRET" } | ConvertTo-Json -Depth 5
```

### 6.3 Production Health Check SQL (Supabase SQL Editor)
```sql
-- 1. Confirm tenant token status (catch Meta Error 190 early)
SELECT ig_account_id, ig_username, status, updated_at FROM public.tenants;

-- 2. Confirm outbound queue health
SELECT status, count(*), max(updated_at) AS latest
FROM public.outbound_jobs
GROUP BY status;

-- 3. Confirm autonomous 5-min pg_cron jobs are returning HTTP 200
SELECT id, status_code, left(content, 140) AS summary, created
FROM net._http_response
ORDER BY created DESC
LIMIT 6;
```

---

## 7. Continuation Brief (Where the Next Agent Picks Up)

### Immediate Pre-Work: Sprint 0 — Phase 1 Security Lockup
Confirm with the project owner whether these 3 remaining Phase 1 hygiene items are complete before starting Phase 2 branches:
- [ ] `wtfearb/INSTAAUTO` switched from **Public** → **Private** on GitHub.
- [ ] `META_ACCESS_TOKEN` rotated (closing `INC-07` from initial PowerShell exposure) via Unified Login or Meta Section 2 + Vercel Env Var update.
- [ ] Unused pending tester invites (`<test_account_1>`, `<test_account_2>`) removed from Meta App Roles.

### Active Next Milestone: Phase 2 — Production-Level Customizable Platform & Funnel
Build directly on top of the hardened Phase 1 queue and ingestion core (detailed specifications in [`docs/phase1-lifecycle/07_production_readiness_phase2_bridge.md`](./docs/phase1-lifecycle/07_production_readiness_phase2_bridge.md)):

1. **Sprint 1 — Multi-Tenant Auth & `v2.0` Schema (`0002_v2_schema.sql`):**
   * Upgrade single `ADMIN_PASSWORD` Basic Auth to Workspace/Org RBAC (`workspaces`, `workspace_members`) with per-workspace RLS.
   * Add `brand_sites`, `flows`, `flow_nodes`, `flow_edges`, `leads`, `short_links`, `funnel_events`, `whatsapp_channels`, and `media_cache` while extending `tenants`, `conversations`, and `outbound_jobs` (`channel = 'INSTAGRAM' | 'WHATSAPP'`).
2. **Sprint 2 — Customizable Public Website & Theme Engine:**
   * Build a production marketing site + JSONB-driven Tenant Site Customizer (`theme_config` + modular `sections_config`, WCAG AA contrast checks, optional bilingual toggles, live draft preview, custom domain/subdomain host router) and personalized lead landing pages (`/l/[lead_token]`).
3. **Sprint 3 — Multi-Step DM FSM & Visual Post/Reel Picker:**
   * Evolve single-step rules into a deterministic multi-turn DM state machine (Comment → Follow Gate / Quick Reply / Email or Phone Capture → Signed Trackable Link) paired with a cached visual Instagram Post/Reel picker (`GET /v26.0/<IG_ID>/media`).
4. **Sprint 4 — WhatsApp Cloud API & Funnel Analytics:**
   * Wire `/api/webhooks/whatsapp`, reconcile `REF:<lead_token>` click-to-chat or web opt-in leads inside `public.leads`, dispatch approved WhatsApp Templates/Interactive Flows through the shared `outbound_jobs` worker, and expose full funnel analytics (`Comment → DM → Click → WhatsApp → Conversion`) plus automated failure alerting.
5. **Sprint 5 — Phase 3 Agency / SaaS Onboarding:**
   * Meta Business Verification, App Review (`instagram_basic`, `instagram_manage_messages`, `instagram_manage_comments`), and Meta **Tech Provider** onboarding for external client accounts.
