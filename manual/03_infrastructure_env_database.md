# 03 — Infrastructure, Environment & Database Provisioning

| Metadata | Value |
| :--- | :--- |
| **Document ID** | `DOC-P1-03` |
| **Project** | MetaAuto — Instagram Comment-to-DM & DM Automation Engine |
| **Lifecycle Phase** | Phase 1 (Cloud Provisioning, Secrets & Database Hardening) |
| **Hosting Platform** | Vercel Hobby (`https://instaauto-sandy.vercel.app`) |
| **Database Platform** | Supabase Free (`wqsktcdkkpkbkkvmxifk` · PostgreSQL 16) |
| **Source Repository** | `https://github.com/wtfearb/INSTAAUTO` (Deployed from `commit 375bbb0`) |
| **Local Operator Workspace** | `C:\Users\mahip\OneDrive\Desktop\METAAUTO` (Windows · PowerShell · Node.js) |
| **Total Monthly Infra Cost** | ₹0 (Vercel Hobby + Supabase Free) |

---

## 1. Cloud Infrastructure Topology & Free-Tier Constraints

Phase 1 was provisioned strictly on zero-cost tiers (**Vercel Hobby** + **Supabase Free**). Designing explicitly around free-tier platform constraints prevented silent production outages.

### 1.1 Vercel Hobby Runtime Configuration
* **Production Base URL:** `https://instaauto-sandy.vercel.app`
* **Cron Build Constraint (`vercel.json`):** Explicitly pinned to:
  ```json
  {
    "crons": []
  }
  ```
  Vercel Hobby rejects deployments containing sub-daily cron expressions (`*/5 * * * *`). Offloading scheduling to Supabase `pg_cron` + `pg_net` (Document 05) kept deployments clean at ₹0.
* **Serverless Execution Ceiling:** Exported `export const maxDuration = 60;` across all three background/external-HTTP routes:
  * `src/app/api/webhooks/instagram/route.ts`
  * `src/app/api/worker/drain/route.ts`
  * `src/app/api/cron/poll-comments/route.ts`
* **Build Pipeline:** Connected directly to `wtfearb/INSTAAUTO` (`main` branch, commit `375bbb0`).

### 1.2 Supabase Pooler Architecture (IPv4 vs. IPv6 Serverless Compatibility)
* **Why Direct `:5432` Fails on Vercel:** Supabase's direct database hostname (`db.wqsktcdkkpkbkkvmxifk.supabase.co:5432`) resolves over IPv6 only. Standard Vercel serverless runtimes connect over IPv4 and fail with network/DNS timeouts if pointed at the direct host.
* **Production Pooler Selection:** `DATABASE_URL` was provisioned with Supabase's **Transaction Pooler (port `6543`)** / Session Pooler endpoint (`aws-0-<region>.pooler.supabase.com`), providing IPv4 compatibility and multiplexed client pooling.
* **Client Pool Configuration (`src/db/client.ts`):**
  * Unconditional singleton caching across warm serverless invocations (`globalThis.__pgPool = pool;`).
  * Bounded pool ceiling (`max: 5`) to stay well within Supabase Free Pooler limits during webhook bursts.
  * Automatic SSL enforcement (`ssl: { rejectUnauthorized: false }` for remote hosts; disabled only for `localhost`).

---

## 2. Production Environment Variable Registry

All sensitive credentials live exclusively in **Vercel Project Environment Variables** (Production) and local git-ignored `.env.local`. Zero `.env*` files are tracked in Git (`.gitignore:4-6`).

### 2.1 Complete Variable Matrix

| Variable | Scope | Exact Value / Format | Production Rule & Verification Gate |
| :--- | :--- | :--- | :--- |
| `DATABASE_URL` | Server Only | `postgresql://postgres.wqsktcdkkpkbkkvmxifk:<pass>@aws-0-<region>.pooler.supabase.com:6543/postgres` | Must use Supabase Pooler host (`:6543`), never IPv6 direct `:5432`. |
| `PUBLIC_BASE_URL` | Server & OAuth Builder | `https://instaauto-sandy.vercel.app` | **Strictly no trailing slash.** Verified by checking the OAuth button's `redirect_uri` (must never default to `localhost:3000`). |
| `META_APP_ID` | Public / Server | `1505900924942089` | Matches `Vakratunda Automation` Meta App ID. |
| `META_CONFIG_ID` | Public / Server | `1710933550386209` | Matches `Instagram API (Unified login)` Configuration ID. |
| `META_APP_SECRET` | Server Only | `<REDACTED>` | Used for OAuth code exchange and `X-Hub-Signature-256` HMAC-SHA256 verification. |
| `META_ACCESS_TOKEN` | Server Only | `<REDACTED>` | Fallback/initial Graph API v26.0 Bearer token for `@vakratunda_.mahakaya`. |
| `WEBHOOK_VERIFY_TOKEN` | Server Only | `<REDACTED>` | Exact verification token entered in Meta Section 3 (*Configure webhooks*). |
| `TOKEN_ENCRYPTION_KEY` | Server Only | 32-byte random hex (`openssl rand -hex 32`) | Provisioned **prior to first OAuth login** so stored encrypted tokens survive `META_APP_SECRET` rotation. |
| `CRON_SECRET` | Server Only | 64-char hex (`930c...a82f`) | Must match identically across `.env.local`, Vercel Production Env Vars, and Supabase Vault (`metaauto_cron_secret`). |
| `ADMIN_PASSWORD` | Server Only (Middleware) | `<REDACTED>` | Enforces constant-time HTTP Basic Auth on `/`, `/api/dashboard`, `/api/rules/*`, and `/api/jobs/*`. |

### 2.2 Local Windows PowerShell Secret Loading Standard
To avoid pasting raw Bearer tokens or secrets into PowerShell command history (`PSReadLine`), all local operator verification commands load `.env.local` strictly into process memory:

```powershell
cd C:\Users\mahip\OneDrive\Desktop\METAAUTO
Get-Content .env.local | ForEach-Object {
  if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$') {
    [Environment]::SetEnvironmentVariable(
      $matches[1],
      $matches[2].Trim('"').Trim("'"),
      'Process'
    )
  }
}
```
* Variables exist only for the active PowerShell session (`'Process'` scope) and are discarded automatically when the terminal closes.

---

## 3. Database Schema & Table Responsibilities

Applying `supabase/migrations/0001_initial_schema.sql` enabled the `pgcrypto` extension (`line 4`) and created the five core relational tables powering MetaAuto:

| Table | Primary Responsibility | Key Columns & Concurrency / Integrity Mechanics |
| :--- | :--- | :--- |
| `public.tenants` | Connected Instagram Professional account registry | `ig_account_id` (`17841435855127115`), `ig_username` (`vakratunda_.mahakaya`), encrypted access token, `status` (`ACTIVE` / `EXPIRED`), per-minute rate cap (`12 /min`). |
| `public.automation_rules` | Keyword triggers and reply templates per tenant | Trigger keyword (`LINK`), match type (`CONTAINS`, `EXACT`, `STARTS_WITH`, `REGEX`, `ANY`), target `media_id` (`NULL` / `*` for all posts), DM text, optional Quick Reply button, comma-separated public comment reply variants, `ACTIVE` toggle. |
| `public.webhook_events` | Immutable audit ledger & idempotency barrier | Unique `event_id` (`comment_id` / `message_id`) with conflict-ignore deduplication so Meta's 7-day retries or overlapping 5-min polls never double-enqueue jobs. |
| `public.conversations` | Per-user 24-hour DM messaging window state | Tracks `(tenant_id, igsid)` conversation state (`WINDOW_24H_OPEN` upon inbound DM/Quick Reply tap; `WINDOW_CLOSED` upon expiry or Meta error `#10 / 2534022`). |
| `public.outbound_jobs` | Crash-resilient, rate-limited delivery queue | `job_type` (`PRIVATE_REPLY`, `PUBLIC_COMMENT_REPLY`, `DM_REPLY`), `recipient_ref` (`comment_id` or `IGSID`), `status` (`PENDING`, `PROCESSING`, `SENT`, `FAILED`), `attempts`, `last_error`, `updated_at`. Claimed atomically via `FOR UPDATE SKIP LOCKED` (`LIMIT 10`) with 5-minute stale-lock reclamation. |

---

## 4. Pre-Live Production SQL Hardening Pass

Immediately after verifying the initial Vercel deployment, three database discrepancies were identified and fixed in a single SQL pass inside the Supabase SQL Editor (`wqsktcdkkpkbkkvmxifk`):

1. **Unprotected PostgREST Surface:** Newly created tables in `public.*` did not yet have Row Level Security (RLS) enabled, which leaves tables exposed via Supabase's auto-generated REST API if the `anon` key is ever referenced.
2. **Placeholder Tenant Handle (`@default_ig_account`):** The initial tenant row for `17841435855127115` stored `ig_username = 'default_ig_account'` instead of `'vakratunda_.mahakaya'`. Because `src/lib/ingestion.ts:80-86` compares `commenterUsername` against `tenant.ig_username` when polled comments omit `from.id`, syncing the real handle was mandatory before enabling polling.
3. **Synthetic Local Smoke-Test Rows:** Two `FAILED` synthetic test rows (`comment_test_%`) left over from local pre-deploy verification were cluttering the production **Outbound Jobs** and **Webhook Events** tables.

### 4.1 Executed Hardening & Cleanup SQL

```sql
-- 1. Lock down PostgREST / anon exposure on all 5 tables
--    (Backend server queries use direct postgres credentials via DATABASE_URL and bypass RLS cleanly)
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.automation_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.outbound_jobs ENABLE ROW LEVEL SECURITY;

-- 2. Sync real Instagram username for the polled-comment self-loop guard
UPDATE public.tenants
SET ig_username = 'vakratunda_.mahakaya'
WHERE ig_account_id = '17841435855127115';

-- 3. Purge synthetic pre-deploy local smoke-test artifacts
DELETE FROM public.outbound_jobs WHERE recipient_ref LIKE 'comment_test_%';
DELETE FROM public.webhook_events WHERE event_id LIKE 'comment_test_%';
```

### 4.2 Post-SQL Verification Gate (Passed)
Clicking **Refresh** on `https://instaauto-sandy.vercel.app/` immediately confirmed:
* **Tenant Header:** Updated from `@default_ig_account` → **`@vakratunda_.mahakaya`** (`ACTIVE` · ID: `17841435855127115` · Rate cap: `12 /min`).
* **Outbound Jobs Counter:** Dropped from `2 (FAILED)` → **`(0)`**.
* **Webhook Events Counter:** Dropped to **`(0)`**.
* **RLS Status:** Enabled on all 5 `public.*` tables (`tenants`, `automation_rules`, `webhook_events`, `conversations`, `outbound_jobs`).

---

## 5. First Live Automation Rule & Pre-Meta Verification Gates

Before connecting Meta webhooks, the production dashboard (`https://instaauto-sandy.vercel.app/`) passed two functional verification gates with zero external Meta API calls.

### 5.1 Live Rule Configuration (`Configured Rules (1)`)

| Rule Field | Configured Production Value |
| :--- | :--- |
| **Trigger Keyword** | `LINK` |
| **Match Type** | `CONTAINS` |
| **Target Media ID** | *(blank → `*`, applies across all posts and Reels)* |
| **Quick Reply Button** | `Send Guide` |
| **DM Reply Text** | `Hey! Here is your link. Reply YES if you want the full details.` |
| **Public Comment Reply Variants** | `Sent to your DMs!, Check your inbox!` |
| **Rule Status** | `ACTIVE` |

### 5.2 Gate A — Local Dry-Run Rule Tester
* **Sample Input:** `"Send me the link please!"` (Media ID blank)
* **Initial State (0 rules):** *"No active rule matched this input"*
* **Post-Save Verification (1 rule):** Turned green, matching `CONTAINS "LINK"` and previewing:
  * **Private Reply DM:** `"Hey! Here is your link. Reply YES if you want the full details."` + Quick Reply `"Send Guide"`
  * **Public Comment Reply:** Rotated variant (`"Check your inbox!"` / `"Sent to your DMs!"`)

### 5.3 Gate B — OAuth Redirect URI Parity Check
Hovered **Connect Instagram (Unified Login)** on the live production dashboard and verified Chrome's URL preview pointed strictly to Vercel (not `localhost:3000`):

```text
[https://www.facebook.com/v26.0/dialog/oauth](https://www.facebook.com/v26.0/dialog/oauth)
  ?client_id=1505900924942089
  &config_id=1710933550386209
  &redirect_uri=https%3A%2F%2Finstaauto-sandy.vercel.app%2Fapi%2Fauth%2Fmeta%2Fcallback
  &response_type=code
  &prompt=login
```

* Confirmed `PUBLIC_BASE_URL` (`https://instaauto-sandy.vercel.app`) had no trailing slash and `prompt=login` was present from commit `375bbb0`.

---

## 6. Stage Completion Snapshot (End of Module 03)

| Verification Checkpoint | Expected Outcome | Observed Result |
| :--- | :--- | :--- |
| Vercel Hobby Production Deploy | Build succeeds with `"crons": []` and `maxDuration = 60` | **PASS** (`instaauto-sandy.vercel.app`) |
| Supabase Pooler Connectivity | Zero IPv6 errors; singleton pool active | **PASS** (Port `6543` Pooler) |
| All 5 Tables RLS Locked | `ENABLE ROW LEVEL SECURITY` active on `public.*` | **PASS** |
| Tenant Handle Synced | `@vakratunda_.mahakaya` matches live IG account | **PASS** |
| Synthetic Test Data Purged | `Outbound Jobs (0)`, `Webhook Events (0)` | **PASS** |
| First Rule Active & Dry-Run Verified | `LINK` (`CONTAINS`, `*`) matches sample text | **PASS** |
| OAuth Redirect URI Parity | Points to `https://instaauto-sandy.vercel.app/api/auth/meta/callback` | **PASS** |
