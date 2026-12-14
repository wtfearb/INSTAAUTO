# 06 — Complete Error & Incident Post-Mortem Registry

| Metadata | Value |
| :--- | :--- |
| **Document ID** | `DOC-P1-06` |
| **Project** | MetaAuto — Instagram Comment-to-DM & DM Automation Engine |
| **Lifecycle Scope** | Phase 1 End-to-End (Red-Team Audit → Vercel/Supabase Deploy → Meta Go-Live → Autonomous Cron) |
| **Audited & Production Repos** | `nabhilabs/METAAUTO` (Pre-Hardening) → `wtfearb/INSTAAUTO` (`commit 375bbb0`, Production) |
| **Target Account & Meta App** | `@vakratunda_.mahakaya` (`17841435855127115`) · Vakratunda Automation (`1505900924942089`) |
| **Total Incidents Catalogued** | **10** (2 Blocker · 2 High · 4 Medium · 1 Low · 1 Informational) |
| **Resolution Rate** | **10 / 10 Mitigated or Resolved** (1 security follow-up queued: `INC-07` token rotation) |

---

## 1. Executive Summary & Incident Distribution

During the Phase 1 build, hardening, and go-live of MetaAuto, **10 distinct engineering, platform, network, and provisioning incidents** were caught and resolved. Catching the two **BLOCKER** defects (`INC-01`, `INC-02`) and one **HIGH** concurrency defect (`INC-03`) during the pre-deploy red-team audit prevented production downtime before a single live webhook was wired.

### Distribution by Severity & Lifecycle Stage

| Severity | Count | Incident IDs | Stage Caught |
| :--- | :---: | :--- | :--- |
| **BLOCKER** | 2 | `INC-01`, `INC-02` | Pre-Deploy Code Audit |
| **HIGH** | 2 | `INC-03`, `INC-07` | Pre-Deploy Code Audit (`INC-03`), Live Subscription (`INC-07`) |
| **MEDIUM** | 4 | `INC-04`, `INC-05`, `INC-09`, `INC-10` | Code Audit (`INC-04`), DB Setup (`INC-05`), Cron Setup (`INC-09`, `INC-10`) |
| **LOW** | 1 | `INC-08` | Meta Dashboard & Live Publish |
| **INFO** | 1 | `INC-06` | Meta Webhook Verification |

---

## 2. Master Incident Registry

| ID | Severity | Stage | Component / File | Summary | Final Status |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **INC-01** | BLOCKER | Code Audit | `src/db/client.ts:41-43` | Production PostgreSQL connection pool leak in serverless runtime | **Patched (`375bbb0`)** |
| **INC-02** | BLOCKER | Code Audit | `src/lib/meta-api.ts:210-253`, `DashboardClient.tsx` | Unified Login BISU token exchange crash & legacy `/me/accounts` lookup | **Patched (`375bbb0`)** |
| **INC-03** | HIGH | Code Audit | `src/lib/worker.ts`, 3 API routes | Stranded `PROCESSING` locks, `LIMIT 20` timeout risk & missing Meta error code `17` | **Patched (`375bbb0`)** |
| **INC-04** | MEDIUM | Code Audit | `src/lib/ingestion.ts`, `poll-comments/route.ts` | Polled-comment self-loop bypass & delayed drain after polling | **Patched (`375bbb0`)** |
| **INC-05** | MEDIUM | DB Setup | Supabase `public.*` (`wqsktcdkkpkbkkvmxifk`) | Placeholder handle (`@default_ig_account`), RLS disabled & synthetic `comment_test_%` rows | **Resolved (SQL)** |
| **INC-06** | INFO | Meta Wiring | Meta Section 3 Webhooks & Ingestion | Built-in Meta Test button returned `200 OK` while dashboard stayed at `0` events | **Verified Expected** |
| **INC-07** | HIGH | Subscription | Windows PowerShell (`graph.facebook.com`) | Local DNS outage during `subscribed_apps` call & raw `EAA...` token pasted inline | **Mitigated (Rotation Queued)** |
| **INC-08** | LOW | Meta Publish | Meta App Dashboard (`1505900924942089`) | Empty `Register a new redirect URL` UI ambiguity & missing `Category` blocking Publish | **Resolved (Meta UI)** |
| **INC-09** | MEDIUM | Cron Setup | Supabase Vault (`vault.secrets`) | Duplicate key constraint (`ERROR: 23505`) on `metaauto_cron_secret` | **Resolved (`vault.update_secret`)** |
| **INC-10** | MEDIUM | Cron Setup | Supabase `pg_net` → Vercel Cron Routes | First scheduled tick (`15:20:00 UTC`) returned `401 Unauthorized` before Vault update | **Resolved (`200 OK` at `15:25:00`)** |

---

## 3. Detailed Incident Dossiers

---

### INC-01 — Production PostgreSQL Connection Pool Leak

* **Severity:** `BLOCKER` | **Stage:** Pre-Deploy Red-Team Audit
* **Affected File:** `src/db/client.ts` (lines `41–43`)
* **Observed Risk / Symptom:** Under production traffic on Vercel (`NODE_ENV === "production"`), every warm serverless invocation executing `query()` or `withTransaction()` would instantiate an uncached `pg.Pool` (`max: 5`) without closing prior pools, exhausting Supabase Free Transaction Pooler connections during any webhook burst.
* **Root Cause:** A development-only hot-reload guard was mistakenly applied to singleton pool caching:
  ```ts
  if (process.env.NODE_ENV !== "production") {
    globalThis.__pgPool = pool;
  }
  ```
* **Exact Resolution (`commit 375bbb0`):** Removed the `NODE_ENV` conditional in `src/db/client.ts:41` so the pool is cached unconditionally across warm serverless invocations:
  ```ts
  globalThis.__pgPool = pool;
  ```
* **Verification:** Production deployment on `instaauto-sandy.vercel.app` sustained real-time webhooks, dashboard refreshes, and 5-minute autonomous polling/drain cycles with zero Pooler exhaustion or timeout errors.
* **Permanent Engineering Guardrail:** Every serverless database client in Phase 2/3 must cache its singleton pool unconditionally on `globalThis` and target Supabase's IPv4 Pooler (`:6543`), never direct IPv6 `:5432`.

---

### INC-02 — Unified Login OAuth Token Exchange & Account Discovery Mismatch

* **Severity:** `BLOCKER` | **Stage:** Pre-Deploy Red-Team Audit
* **Affected Files:** `src/lib/meta-api.ts` (lines `210–253`), `src/components/DashboardClient.tsx` (lines `124–130`)
* **Observed Risk / Symptom:** Completing Meta's Unified Login OAuth callback would fail with a Graph API error on Business Integration System User (BISU) tokens, or return zero Instagram accounts for Page-less Professional accounts; operators already logged into Facebook would bypass the account selector.
* **Root Cause:** Three compounding mismatches against Meta's 2026 Graph API `v26.0` Unified Login spec:
  1. Unconditional `grant_type=fb_exchange_token` call after `/v26.0/oauth/access_token`, which fails when Unified Login issues a BISU token directly.
  2. Legacy Page lookup (`GET /v26.0/me/accounts`) instead of Unified Login's `GET /v26.0/me/assigned_instagram_accounts?fields=id,username`.
  3. OAuth dialog URL omitted `prompt=login`.
* **Exact Resolution (`commit 375bbb0`):**
  1. Wrapped `fb_exchange_token` in `try/catch` (`src/lib/meta-api.ts:215-257`), falling back cleanly to `shortRes.access_token` and `shortRes.expires_in ?? null`.
  2. Queried `GET https://graph.facebook.com/v26.0/me/assigned_instagram_accounts?fields=id,username` with `Authorization: Bearer ${token}` first, falling back to `/me/accounts` only if empty or errored.
  3. Added `prompt: "login"` to `DashboardClient.tsx:129`.
* **Verification:** Inspected the live production OAuth button URL on `https://instaauto-sandy.vercel.app/`, confirming `v26.0/dialog/oauth`, `config_id=1710933550386209`, exact Vercel callback `redirect_uri`, and `prompt=login`.
* **Permanent Engineering Guardrail:** All Graph API requests must pin `https://graph.facebook.com/v26.0` and treat `fb_exchange_token` as best-effort for Unified Login flows.

---

### INC-03 — Stuck `PROCESSING` Locks, `LIMIT 20` Timeout Risk & Missing Meta Code `17`

* **Severity:** `HIGH` | **Stage:** Pre-Deploy Red-Team Audit
* **Affected Files:** `src/lib/worker.ts` (lines `24–35`, `239`), `src/app/api/worker/drain/route.ts`, `src/app/api/webhooks/instagram/route.ts:13`, `src/app/api/cron/poll-comments/route.ts`
* **Observed Risk / Symptom:**
  1. If a Vercel Hobby invocation timed out while iterating through sequential Meta HTTP calls, remaining claimed rows stayed permanently stuck in `PROCESSING`.
  2. Claiming `LIMIT 20` sequential outbound HTTP calls risked exceeding default serverless function timeouts.
  3. Meta user-level rate-limit error code `17` (*"User request limit reached"*) fell through to permanent `FAILED` instead of retrying with backoff.
* **Root Cause:** Worker claim query lacked a stale-lock visibility sweeper, batch size was oversized for Hobby serverless budgets without explicit `maxDuration`, and the retry classifier checked only codes `4`, `32`, and HTTP `429`.
* **Exact Resolution (`commit 375bbb0`):**
  1. Added stale-lock reclamation at the top of `drainOutboundJobs()` (`src/lib/worker.ts:24-35`):
     ```sql
     UPDATE outbound_jobs
     SET status = 'PENDING', updated_at = NOW()
     WHERE status = 'PROCESSING'
       AND updated_at < NOW() - INTERVAL '5 minutes';
     ```
  2. Lowered batch claim limit from `LIMIT 20` → **`LIMIT 10`**.
  3. Added `err.code === 17` to the exponential-backoff retry branch (`4s → 8s → 16s`) at `src/lib/worker.ts:239`.
  4. Exported `export const maxDuration = 60;` in `webhooks/instagram/route.ts`, `worker/drain/route.ts`, and `cron/poll-comments/route.ts`.
* **Verification:** All 6 live production jobs (`PRIVATE_REPLY` + `PUBLIC_COMMENT_REPLY` across 3 real comments) drained on Attempt `1` with zero stranded locks.
* **Permanent Engineering Guardrail:** Never deploy a `FOR UPDATE SKIP LOCKED` worker without pairing it with a visibility-timeout sweeper and bounded batch sizing.

---

### INC-04 — Polled-Comment Self-Loop Bypass & Delayed Drain

* **Severity:** `MEDIUM` | **Stage:** Pre-Deploy Red-Team Audit
* **Affected Files:** `src/lib/ingestion.ts` (lines `80–86`), `src/app/api/cron/poll-comments/route.ts` (lines `93–101`)
* **Observed Risk / Symptom:**
  1. Comments retrieved via Meta's polling API occasionally omit `from.id`, bypassing the `commenterIgsid === tenant.ig_account_id` self-loop guard and risking recursive replies to the bot's own public replies.
  2. Newly enqueued jobs from `poll-comments` waited up to 5 minutes for the next `/api/worker/drain` tick.
* **Root Cause:** Self-loop check relied solely on numeric `IGSID` equality; `poll-comments` returned immediately without scheduling `drainOutboundJobs()`.
* **Exact Resolution (`commit 375bbb0`):**
  1. Added case-insensitive username guard in `src/lib/ingestion.ts:80-86`:
     ```ts
     if (
       input.commenterUsername &&
       tenant.ig_username &&
       input.commenterUsername.toLowerCase() === tenant.ig_username.toLowerCase()
     ) {
       return { status: "ignored_self", jobsCreated: 0 };
     }
     ```
  2. Added `after(async () => { await drainOutboundJobs(); })` inside `poll-comments/route.ts:93-101` whenever `summary.enqueued > 0`.
* **Verification:** Bot's own public comment replies (`"Check your inbox!"`, `"Sent to your DMs!"`) never triggered recursive jobs across live runs or 5-minute polling cycles.
* **Permanent Engineering Guardrail:** Enforce dual-key self-loop guards (`ig_account_id` + normalized `ig_username` + `is_echo`) across every ingestion channel.

---

### INC-05 — Tenant Handle Desync (`@default_ig_account`), Disabled RLS & Synthetic Test Rows

* **Severity:** `MEDIUM` | **Stage:** Post-Deploy Database Hardening
* **Affected System:** Supabase PostgreSQL 16 (`wqsktcdkkpkbkkvmxifk`, `public.*` schema)
* **Observed Symptom:** Live dashboard (`https://instaauto-sandy.vercel.app/`) displayed `@default_ig_account` instead of `@vakratunda_.mahakaya`, showed 2 `FAILED` `comment_test_*` jobs from local pre-deploy tests, and lacked explicit Row Level Security (RLS) on the 5 `public.*` tables.
* **Root Cause:** Initial tenant bootstrap used placeholder handle `default_ig_account` (which would also weaken `INC-04`'s username self-loop guard), local smoke tests targeted the same database, and `0001_initial_schema.sql` did not enable RLS on `public.*`.
* **Exact Resolution:** Executed a single hardening & cleanup SQL pass in Supabase SQL Editor:
  ```sql
  ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.automation_rules ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.outbound_jobs ENABLE ROW LEVEL SECURITY;

  UPDATE public.tenants
  SET ig_username = 'vakratunda_.mahakaya'
  WHERE ig_account_id = '17841435855127115';

  DELETE FROM public.outbound_jobs WHERE recipient_ref LIKE 'comment_test_%';
  DELETE FROM public.webhook_events WHERE event_id LIKE 'comment_test_%';
  ```
* **Verification:** Refreshing the dashboard immediately displayed **`@vakratunda_.mahakaya`** (`ACTIVE`, ID `17841435855127115`, Rate cap `12 /min`), `Outbound Jobs (0)`, and `Webhook Events (0)`.
* **Permanent Engineering Guardrail:** Include `ENABLE ROW LEVEL SECURITY` directly inside every future migration file (`0002_*.sql+`) and isolate local smoke-test runs from production Supabase instances.

---

### INC-06 — Meta Built-In Test Webhook Showing `0` Events on Dashboard

* **Severity:** `INFO` (Expected Behavior — Operator Diagnostics) | **Stage:** Meta Webhook Verification
* **Affected System:** Meta App Dashboard Section 3 (*Configure webhooks*) & `/api/webhooks/instagram`
* **Observed Symptom:** Clicking **Test** on `comments` and `messages` in Meta returned `HTTP 200 OK`, yet `Webhook Events` on the MetaAuto dashboard remained `(0)`.
* **Root Cause:** Meta's built-in Test button transmits synthetic placeholder IDs (`232323232`, `23245`, `"0"`) instead of `@vakratunda_.mahakaya`'s real ID (`17841435855127115`). MetaAuto validates HMAC-SHA256, acknowledges with `200 OK` (preventing Meta retry storms), and intentionally discards unregistered tenant IDs so dummy payloads never pollute `webhook_events`.
* **Exact Resolution:** Verified live ingestion end-to-end using a real comment (`18199074502403364`) from a secondary Instagram account, immediately recording `Webhook Events (1)` and `2/2 SENT`.
* **Permanent Engineering Guardrail:** Document clearly in operator onboarding playbooks that Meta's **Test** button validates TLS + HMAC + `200 OK` reachability only—live persistence must be verified with a real account comment.

---

### INC-07 — PowerShell DNS Resolution Failure & Inline Access Token Exposure

* **Severity:** `HIGH` (Security Hygiene) | **Stage:** Account Webhook Subscription
* **Affected System:** Windows PowerShell (`C:\WINDOWS\system32`) → `https://graph.facebook.com/v26.0/17841435855127115/subscribed_apps`
* **Observed Error Output:**
  ```text
  Invoke-RestMethod : The remote name could not be resolved: 'graph.facebook.com'
  At line:1 char:1
  + Invoke-RestMethod -Method Post -Uri "[https://graph.facebook.com/v26.0](https://graph.facebook.com/v26.0) ...
      + CategoryInfo          : InvalidOperation: (System.Net.HttpWebRequest:HttpWebRequest) [Invoke-RestMethod], WebException
      + FullyQualifiedErrorId : WebCmdletWebResponseException,Microsoft.PowerShell.Commands.InvokeRestMethodCommand
  ```
* **Root Cause:**
  1. Transient local internet/DNS drop (open Meta browser tabs simultaneously displayed *"You are currently offline"*).
  2. The literal `EAA...` Meta Access Token was pasted directly inline into the PowerShell command (exposing it in terminal history and chat logs).
* **Exact Resolution:**
  1. Restored internet connectivity and switched to `C:\Users\mahip\OneDrive\Desktop\METAAUTO`.
  2. Loaded `.env.local` into process-scoped memory (`[Environment]::SetEnvironmentVariable(..., 'Process')`) and referenced `Bearer $env:META_ACCESS_TOKEN`.
  3. Re-ran `POST` and `GET /v26.0/17841435855127115/subscribed_apps`, confirming `success : True` and `subscribed_fields: ["comments", "messages"]`.
  4. Queued immediate access token rotation via **Connect Instagram (Unified Login)** / Meta Section 2 token regeneration (tracked in Document 07).
* **Permanent Engineering Guardrail:** Never paste raw Bearer tokens into shell arguments, scripts, or chat transcripts. Standardize on process-scoped `.env.local` loaders and rotate any token immediately upon accidental plaintext exposure.

---

### INC-08 — Redirect URL Box Ambiguity & Missing `Category` Blocking Live Publish

* **Severity:** `LOW` | **Stage:** Meta App Configuration & Go-Live
* **Affected System:** Meta for Developers UI (`Vakratunda Automation`, App ID `1505900924942089`)
* **Observed Symptoms:**
  1. In Section 1 (*Unified login*), the `Register a new redirect URL` field remained visible and blank even after saving `https://instaauto-sandy.vercel.app/api/auth/meta/callback`, causing uncertainty about whether the URL persisted.
  2. In **App settings → Basic**, `App domains` (`instaauto-sandy.vercel.app`), `Privacy policy URL`, `User data deletion URL`, and `Contact email` were all populated, but **Category** remained empty—blocking Meta's Publish flow.
* **Root Cause:** Meta intentionally keeps the secondary redirect input visible below the saved dropdown (`Redirect URL saved.`); Meta enforces a mandatory app **Category** before transitioning an app from `Unpublished` to `Published (Live)`.
* **Exact Resolution:** Verified the green `Redirect URL saved.` confirmation without re-submitting; selected a Category (*Business and Pages* / *Messaging*) on **Basic**, clicked **Save changes**, and published **Vakratunda Automation** to **Live**. Confirmed `0` Required actions and inspected the single Alert Inbox notice (`App Mode Change` on December 13, 2026).
* **Permanent Engineering Guardrail:** Maintain a 5-field Meta Basic Settings checklist (`App domains`, `Privacy policy URL`, `User data deletion URL`, `Contact email`, `Category`) for every future agency client app.

---

### INC-09 — Supabase Vault Duplicate Secret Key (`ERROR: 23505`)

* **Severity:** `MEDIUM` | **Stage:** Autonomous 5-Minute Cron Setup
* **Affected System:** Supabase SQL Editor / `vault.secrets` (`wqsktcdkkpkbkkvmxifk`)
* **Observed Error Output:**
  ```text
  Failed to run sql query: ERROR:  23505: duplicate key value violates unique constraint "secrets_name_idx"
  DETAIL:  Key (name)=(metaauto_cron_secret) already exists.
  CONTEXT:  SQL statement "INSERT INTO vault.secrets (secret, name, description)
    VALUES (new_secret, new_name, new_description)
    RETURNING *"
  PL/pgSQL function vault.create_secret(text,text,text,uuid) line 5 at SQL statement
  ```
* **Root Cause:** The provisioning SQL script was executed first with the placeholder `'YOUR_CRON_SECRET'` (which created the `metaauto_cron_secret` Vault row and both `pg_cron` jobs), and then executed a second time with the real 64-character hex secret—colliding with `vault.secrets`'s unique `name` index.
* **Exact Resolution:** Updated the existing Vault record in place without touching the scheduled cron jobs:
  ```sql
  SELECT vault.update_secret(
    (SELECT id FROM vault.secrets WHERE name = 'metaauto_cron_secret' LIMIT 1),
    '<REAL_64_CHAR_HEX_CRON_SECRET>'
  );
  ```
* **Verification:** Executed a zero-leak fingerprint query against `vault.decrypted_secrets`, confirming `is_still_placeholder = false`, `secret_length = 64`, `first_4_chars = 930c`, and `last_4_chars = a82f`.
* **Permanent Engineering Guardrail:** Replace raw `vault.create_secret()` calls in runbooks with idempotent `DO $$ ... IF EXISTS THEN vault.update_secret(...) ELSE vault.create_secret(...) END IF; $$` blocks (documented in Module 05).

---

### INC-10 — Initial Scheduled Cron Tick Returning `401 Unauthorized` (`15:20:00 UTC`)

* **Severity:** `MEDIUM` | **Stage:** Autonomous 5-Minute Cron Verification
* **Affected System:** Supabase `pg_net` → Vercel `/api/cron/poll-comments` & `/api/worker/drain`
* **Observed Telemetry (`net._http_response`):**
  | `id` | `status_code` | `content` | `created` (UTC) |
  | :---: | :---: | :--- | :--- |
  | `1` | `401` | `{"error":"Unauthorized"}` | `2026-12-13 15:20:00.111774+00` |
  | `2` | `401` | `{"error":"Unauthorized"}` | `2026-12-13 15:20:00.111774+00` |
* **Root Cause:** The first 5-minute `pg_cron` tick (`8:50 PM IST` / `15:20:00 UTC`) fired while `metaauto_cron_secret` still contained the placeholder string from `INC-09`, prior to running `vault.update_secret()`. Additionally, running `cron.job` and `net._http_response` together in Supabase SQL Editor displayed only the final `SELECT` grid, masking the active job list.
* **Exact Resolution:** Verified the Vault fingerprint (`INC-09`) and waited for the next 5-minute tick (`8:55 PM IST` / `15:25:00 UTC`), querying `net._http_response` standalone.
* **Verification (`net._http_response` Recovery Proof):**
  | `id` | `status_code` | `content` | `created` (UTC) |
  | :---: | :---: | :--- | :--- |
  | **`3`** | **`200`** | `{"ok":true,"summary":{"tenantsPolled":1,"commentsInspected":0,"enqueued":0,...}}` | `2026-12-13 15:25:00.142189+00` |
  | **`4`** | **`200`** | `{"ok":true,"summary":{"claimed":0,"sent":0,"deferred":0,"retried":0,"failed":0}}` | `2026-12-13 15:25:00.142189+00` |
* **Permanent Engineering Guardrail:** Always validate secret fingerprints immediately after Vault writes and inspect at least one complete post-update `net._http_response` cycle before closing a deployment.

---

## 4. Cross-Cutting Engineering Lessons for Phase 2 & Phase 3

Analyzing all 10 incidents together surfaces four systemic patterns that directly inform the architecture of our upcoming production-grade customizable platform:

1. **Serverless-First Database & Worker Discipline (`INC-01`, `INC-03`, `INC-04`):**
   * Serverless functions can freeze or die between any two lines of code. Always share pools unconditionally across warm containers, enforce `maxDuration = 60`, pair `FOR UPDATE SKIP LOCKED` with stale-lock sweepers, and verify dual-key self-loop guards.
2. **Meta Platform Specificity (`INC-02`, `INC-06`, `INC-08`):**
   * Never assume legacy Facebook Page APIs work under Unified Login (`v26.0`), never mistake Meta's dummy Test webhook for real tenant ingestion, and codify Meta Basic Settings compliance checks in onboarding scripts.
3. **Zero-Plaintext Secret Hygiene (`INC-07`, `INC-09`, `INC-10`):**
   * Load local secrets strictly via process-scoped `.env.local` scripts, store scheduler credentials in encrypted Vaults with idempotent upsert scripts, and verify secrets via safe length/prefix/suffix fingerprints rather than printing raw values.
4. **Environment Isolation (`INC-05`):**
   * Separate local/staging test databases from production Supabase projects so synthetic `comment_test_*` records and placeholder tenant rows never enter live customer databases.

---

## 5. Pre-Phase-2 Verification & Regression Sign-Off

| Guardrail Check | Linked Incident(s) | Status |
| :--- | :--- | :---: |
| `globalThis.__pgPool` cached unconditionally in production | `INC-01` | **Verified** |
| Unified Login handles BISU tokens + `/assigned_instagram_accounts` + `prompt=login` | `INC-02` | **Verified** |
| 5-min stale `PROCESSING` sweeper + `LIMIT 10` + `maxDuration = 60` + error code `17` | `INC-03` | **Verified** |
| Dual-key self-loop guard (`ig_account_id` + `ig_username`) + `after(drain)` on poll | `INC-04`, `INC-05` | **Verified** |
| RLS enabled on all 5 `public.*` tables & synthetic rows purged | `INC-05` | **Verified** |
| Live delivery verified on real Tester + Public accounts (`6/6 SENT`, Attempt `1`) | `INC-06`, `INC-08` | **Verified** |
| Autonomous 5-min `pg_cron` + Vault verified returning `HTTP 200 OK` | `INC-09`, `INC-10` | **Verified** |
| Rotate PowerShell-exposed `META_ACCESS_TOKEN` & switch GitHub repo to Private | `INC-07` | **Queued (Doc 07)** |
