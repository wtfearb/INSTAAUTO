# 02 — Codebase Red-Team Audit & Pre-Deployment Hardening

| Metadata | Value |
| :--- | :--- |
| **Document ID** | `DOC-P1-02` |
| **Project** | MetaAuto — Instagram Comment-to-DM & DM Automation Engine |
| **Lifecycle Phase** | Phase 1 (Pre-Production Hardening & Static/Runtime Audit) |
| **Initial Audited Repo** | `https://github.com/nabhilabs/METAAUTO` |
| **Hardened Production Repo** | `https://github.com/wtfearb/INSTAAUTO` |
| **Verified Release Commit** | `375bbb0` |
| **Runtime Stack** | Next.js `^15.2.4` (App Router) · TypeScript · `pg` (PostgreSQL) · Vercel Hobby · Supabase Free |
| **Audit Verdict** | **8 / 8 Gates Passed** (2 Blockers, 1 High, 2 Medium, 2 Low remediated prior to live deploy) |

---

## 1. Audit Methodology & Severity Rubric

Before provisioning production Vercel and Supabase resources or wiring live Meta webhooks, the initial codebase (`nabhilabs/METAAUTO`) was subjected to an **8-gate red-team audit** targeting failure modes specific to **Next.js 15 serverless runtimes on Vercel Hobby**, **Supabase Free Transaction Pooler**, and **Meta Graph API v26.0 Unified Login**.

| Severity | Definition | Release Gate Policy |
| :--- | :--- | :--- |
| **BLOCKER** | Causes guaranteed production outage, connection exhaustion, or broken OAuth onboarding under real traffic | Must patch & re-verify before deploy |
| **HIGH** | Causes silent job stranding, serverless timeout truncation, or irrecoverable queue locks under burst load | Must patch before live webhook wiring |
| **MEDIUM** | Causes edge-case infinite bot loops, premature failure on Meta rate limits, or avoidable delivery latency | Patch in pre-deploy hardening commit |
| **LOW** | Operational hygiene, secret-rotation decoupling, and environment contract completeness | Patch in same hardening pass |

---

## 2. Eight-Gate Audit Scorecard (Before vs. After `commit 375bbb0`)

| Gate # | Audit Domain | Initial State (`nabhilabs/METAAUTO`) | Hardened State (`wtfearb/INSTAAUTO` @ `375bbb0`) |
| :--- | :--- | :--- | :--- |
| **G1** | **Secrets Hygiene & Env Contract** | **PASS (1 Low gap)** — `git ls-files` confirmed zero `.env*` tracked; `.gitignore:4-6` ignores all `.env*`; zero hardcoded tokens in `src/` or `scripts/`. Missing `TOKEN_ENCRYPTION_KEY` in `.env.example`. | **PASS** — Documented `TOKEN_ENCRYPTION_KEY` in `.env.example:14` (consumed in `src/lib/crypto.ts:7`) to decouple DB encryption from `META_APP_SECRET`. |
| **G2** | **Self-Loop & Echo Prevention** | **PASS (1 Medium gap)** — `src/lib/ingestion.ts:66-68` blocked `commenterIgsid === igAccountId`; `178-180` blocked `isEcho \|\| senderIgsid === igAccountId`. Polled comments omitting `from.id` bypassed line 66. | **PASS** — `src/lib/ingestion.ts:80-86` added case-insensitive `commenterUsername === tenant.ig_username` fallback guard immediately after tenant lookup. |
| **G3** | **Raw-Body HMAC & Serverless Timing** | **PASS (1 High hardening)** — `src/app/api/webhooks/instagram/route.ts:76,86-87` hashed exact `await req.text()` via `verifyMetaSignature` (`src/lib/crypto.ts:53-76`, `crypto.timingSafeEqual`) and scheduled `after(drainOutboundJobs)`. Missing explicit `maxDuration`. | **PASS** — Exported `export const maxDuration = 60;` (`webhooks/instagram/route.ts:13`) to prevent Vercel Hobby from prematurely killing `after()` background drains. |
| **G4** | **Vercel Hobby Cron Trap** | **PASS** — `vercel.json:3` explicitly set `"crons": []`, preventing Vercel Hobby build/deploy rejection on sub-daily schedules. | **PASS** — Retained `"crons": []`; offloaded 5-minute polling and drain schedules to Supabase `pg_cron` + `pg_net`. |
| **G5** | **Meta Graph API v26.0 Unified Login** | **FAIL (BLOCKER)** — `exchangeUnifiedLoginCode()` (`src/lib/meta-api.ts:210-253`) unconditionally executed `fb_exchange_token` (breaking BISU tokens) and queried legacy `/v26.0/me/accounts` (failing Page-less IG accounts); OAuth URL omitted `prompt=login`. | **PASS** — `src/lib/meta-api.ts:215-257` wraps `fb_exchange_token` in `try/catch`, queries `/v26.0/me/assigned_instagram_accounts?fields=id,username` with Bearer auth first, falls back to `/me/accounts`; `src/components/DashboardClient.tsx:129` adds `prompt: "login"`. |
| **G6** | **Supabase Pooler & SQL Migration** | **FAIL (BLOCKER)** — `src/db/client.ts:41-43` only cached `globalThis.__pgPool = pool` when `NODE_ENV !== "production"`, leaking a fresh 5-connection `pg.Pool` on every production query. | **PASS** — `src/db/client.ts:41` unconditionally caches `globalThis.__pgPool = pool` across warm serverless invocations; `supabase/migrations/0001_initial_schema.sql:4` declares `pgcrypto`. |
| **G7** | **Worker Locking, Batching & Meta Errors** | **PASS (1 High, 2 Medium gaps)** — Used `FOR UPDATE SKIP LOCKED` releasing TX before Meta HTTP calls; handled `190`, `10/2534022`, `4/32/429`. Missing stale `PROCESSING` recovery, `LIMIT 20` timeout risk, Meta code `17`, and `poll-comments` auto-drain. | **PASS** — `src/lib/worker.ts:24-35,239` reclaims `PROCESSING` rows older than 5 min, lowers batch `LIMIT` to `10`, handles error code `17`, exports `maxDuration = 60` on `worker/drain` & `cron/poll-comments`, and triggers `after(drainOutboundJobs)` in `poll-comments:93-101`. |
| **G8** | **Admin Auth & Public Compliance Routes** | **PASS** — `src/middleware.ts:3-45,87-100` locks `/`, `/api/dashboard`, `/api/rules`, `/api/jobs` with constant-time Basic Auth (`ADMIN_PASSWORD`) while bypassing webhooks, OAuth, worker, cron, `/privacy`, and `/data-deletion`. | **PASS** — Preserved intact and verified live across all public and protected routes. |

---

## 3. Deep-Dive Defect Forensics & Exact Patches (`commit 375bbb0`)

### 3.1 [BLOCKER] Production PostgreSQL Pool Exhaustion (`src/db/client.ts`)
* **Affected Lines:** `src/db/client.ts:41-43`
* **Vulnerable Code (Before):**
  ```ts
  const pool = globalThis.__pgPool ?? new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 5,
    ssl: isLocalhost ? false : { rejectUnauthorized: false },
  });

  if (process.env.NODE_ENV !== "production") {
    globalThis.__pgPool = pool;
  }
  ```
* **Failure Mechanism:** Classic Next.js development-hot-reload pattern misapplied to production serverless containers. On Vercel (`NODE_ENV === "production"`), `globalThis.__pgPool` stayed `undefined`. Every warm invocation calling `query()` or `withTransaction()` instantiated a brand-new `pg.Pool` (`max: 5`) without closing prior pools—rapidly exhausting Supabase Free's Pooler client cap during any webhook burst.
* **Patched Code (After — `src/db/client.ts:41`):**
  ```ts
  globalThis.__pgPool = pool;
  ```
* **Verification:** Warm serverless invocations share a single bounded 5-connection pool over Supabase Transaction Pooler (`:6543`).

---

### 3.2 [BLOCKER] Unified Login Token Exchange & Account Discovery (`src/lib/meta-api.ts` & `DashboardClient.tsx`)
* **Affected Lines:** `src/lib/meta-api.ts:210-253` and `src/components/DashboardClient.tsx:124-130`
* **Three Compounding Defects (Before):**
  1. **Unconditional `fb_exchange_token`:** Unified Login configurations frequently issue Business Integration System User (BISU) tokens directly from `/v26.0/oauth/access_token`. Forcing `grant_type=fb_exchange_token` caused Meta to reject the exchange and abort the entire OAuth callback.
  2. **Legacy Page Lookup (`/me/accounts`):** Querying `GET /v26.0/me/accounts` returned an empty array for Page-less Instagram Professional accounts connected via Unified Login.
  3. **Missing `prompt=login`:** Browser sessions already logged into Facebook silently skipped the Instagram/Facebook account picker.
* **Patched Flow (After — `src/lib/meta-api.ts:215-257`):**
  ```ts
  // Step 1: Exchange OAuth code for token
  const shortRes = await fetchGraphJson(`/v26.0/oauth/access_token?...`);
  let accessToken = shortRes.access_token;
  let expiresIn: number | null = shortRes.expires_in ?? null;

  // Step 2: Best-effort long-lived exchange (safe fallback for BISU tokens)
  try {
    const longRes = await fetchGraphJson(`/v26.0/oauth/access_token?grant_type=fb_exchange_token&...`);
    if (longRes?.access_token) {
      accessToken = longRes.access_token;
      expiresIn = longRes.expires_in ?? expiresIn;
    }
  } catch {
    // Unified Login BISU tokens do not require/support fb_exchange_token; keep shortRes token
  }

  // Step 3: Unified Login account discovery first, legacy /me/accounts fallback second
  let igAccount = null;
  try {
    const assigned = await fetch(
      "[https://graph.facebook.com/v26.0/me/assigned_instagram_accounts?fields=id,username](https://graph.facebook.com/v26.0/me/assigned_instagram_accounts?fields=id,username)",
      { headers: { Authorization: `Bearer ${accessToken}` } }
    ).then((r) => r.json());
    igAccount = assigned?.data?.[0] ?? null;
  } catch {
    // Fall through to legacy Page-linked discovery
  }

  if (!igAccount) {
    // Fallback: legacy /v26.0/me/accounts?fields=instagram_business_account{id,username}
  }
  ```
* **Frontend OAuth Patch (`src/components/DashboardClient.tsx:129`):**
  Added `prompt: "login"` to the OAuth URL parameters so operators can reliably switch accounts when authenticating.

---

### 3.3 [HIGH] Stuck `PROCESSING` Locks & Serverless Execution Timeouts (`src/lib/worker.ts` & API Routes)
* **Affected Files:**
  * `src/lib/worker.ts:24-35`
  * `src/app/api/worker/drain/route.ts`
  * `src/app/api/webhooks/instagram/route.ts:13`
  * `src/app/api/cron/poll-comments/route.ts`
* **Failure Mechanism:**
  1. `drainOutboundJobs()` claimed up to `LIMIT 20` `PENDING` rows using `FOR UPDATE SKIP LOCKED`, updated them to `PROCESSING`, committed the transaction, and then executed up to 20 sequential HTTPS calls to `graph.facebook.com`.
  2. If Vercel Hobby terminated the function mid-batch (default timeout), every unclaimed job already marked `PROCESSING` stayed stranded permanently because the claim query only selected `status = 'PENDING'`.
* **Patched Behavior:**
  1. **Stale-Lock Sweeper (`src/lib/worker.ts:24-35`):** Runs at the start of every drain cycle before claiming new rows:
     ```sql
     UPDATE outbound_jobs
     SET status = 'PENDING',
         updated_at = NOW()
     WHERE status = 'PROCESSING'
       AND updated_at < NOW() - INTERVAL '5 minutes';
     ```
  2. **Bounded Batch Size:** Reduced claim limit from `LIMIT 20` → **`LIMIT 10`** so a single serverless invocation completes comfortably within timeout even under slow Meta responses.
  3. **Explicit Serverless Budget:** Added `export const maxDuration = 60;` to all three background-capable routes (`webhooks/instagram`, `worker/drain`, `cron/poll-comments`).

---

### 3.4 [MEDIUM] Missing Meta Rate-Limit Error Code `17` (`src/lib/worker.ts:239`)
* **Defect:** The worker's rate-limit retry classifier checked `err.code === 4 || err.code === 32 || err.httpStatus === 429`, omitting Meta's standard user-level rate-limit error **`code === 17`** (*"User request limit reached"*). Any job hitting code `17` was incorrectly marked permanently `FAILED`.
* **Patch (`src/lib/worker.ts:239`):**
  ```ts
  const isRateLimit =
    err.httpStatus === 429 ||
    err.code === 4 ||
    err.code === 17 ||
    err.code === 32;
  ```
* **Result:** All four Meta throttling signals (`4`, `17`, `32`, `429`) now schedule exponential backoff (`4s → 8s → 16s`) up to max attempts before escalating.

---

### 3.5 [MEDIUM] Polled-Comment Self-Loop Bypass (`src/lib/ingestion.ts:80-86`)
* **Defect:** Real-time comment webhooks supply `from.id` (`commenterIgsid`), caught by `input.commenterIgsid === tenant.ig_account_id`. However, Meta's polling endpoint (`GET /<MEDIA_ID>/comments`) frequently omits `from.id` on certain comment payloads and returns only `username`. Without a username guard, the bot's own public comment replies (`"Sent to your DMs!"`, `"Check your inbox!"`) could theoretically re-enter rule evaluation if a rule used `ANY` or matched reply text.
* **Patch (`src/lib/ingestion.ts:80-86`):**
  ```ts
  if (
    input.commenterUsername &&
    tenant.ig_username &&
    input.commenterUsername.toLowerCase() === tenant.ig_username.toLowerCase()
  ) {
    return { status: "ignored_self", jobsCreated: 0 };
  }
  ```
* **Operational Dependency Created:** Required `tenants.ig_username` in Supabase to match the real handle (`vakratunda_.mahakaya`) instead of `@default_ig_account`—explicitly synchronized in Module 03 (`INC-05`).

---

### 3.6 [LOW] Immediate Drain on Polled Comments & Encryption Key Decoupling
1. **Immediate Polled Drain (`src/app/api/cron/poll-comments/route.ts:93-101`):**
   Added Next.js 15 `after()` invocation whenever polling discovers and enqueues new matching comments, eliminating up to 5 minutes of unnecessary wait for `/api/worker/drain`:
   ```ts
   if (summary.enqueued > 0) {
     after(async () => {
       await drainOutboundJobs();
     });
   }
   ```
2. **Encryption Key Decoupling (`.env.example:14` & `src/lib/crypto.ts:7`):**
   Documented and enforced dedicated `TOKEN_ENCRYPTION_KEY` (32-byte hex) for AES-256-GCM token encryption at rest so resetting `META_APP_SECRET` in Meta Dashboard never renders existing encrypted tokens unreadable.

---

## 4. Security Architecture & Middleware Access Control Matrix

### 4.1 Route Protection Enforcement (`src/middleware.ts:3-45, 87-100`)

`src/middleware.ts` enforces strict defense-in-depth by defaulting admin surfaces to constant-time HTTP Basic Auth (`ADMIN_PASSWORD`) while explicitly whitelisting server-to-server endpoints that carry their own cryptographic authentication:

| Route / Path Pattern | Middleware Policy | Primary Auth Mechanism | Reason for Policy |
| :--- | :--- | :--- | :--- |
| `/` | **Protected** | Constant-time Basic Auth (`ADMIN_PASSWORD`) | Operator UI dashboard |
| `/api/dashboard` | **Protected** | Constant-time Basic Auth (`ADMIN_PASSWORD`) | Exposes tenant metadata, rules, jobs, and webhook logs |
| `/api/rules`, `/api/rules/*` | **Protected** | Constant-time Basic Auth (`ADMIN_PASSWORD`) | Mutates live automation triggers & reply payloads |
| `/api/jobs`, `/api/jobs/*` | **Protected** | Constant-time Basic Auth (`ADMIN_PASSWORD`) | Triggers manual outbound retries |
| `/api/webhooks/instagram` | **Bypassed** | `WEBHOOK_VERIFY_TOKEN` (`GET`) + `X-Hub-Signature-256` raw-body HMAC (`POST`) | Meta servers cannot send Basic Auth headers |
| `/api/auth/meta/callback` | **Bypassed** | Meta OAuth `code` + server-side `META_APP_SECRET` exchange | Browser redirect landing target from Meta OAuth dialog |
| `/api/worker/drain` | **Bypassed** | `Authorization: Bearer <CRON_SECRET>` | External Supabase `pg_cron` / `pg_net` caller |
| `/api/cron/poll-comments` | **Bypassed** | `Authorization: Bearer <CRON_SECRET>` | External Supabase `pg_cron` / `pg_net` caller |
| `/privacy` | **Public** | None (Static compliance page) | Required publicly reachable by Meta Live Publish & App Review |
| `/data-deletion` | **Public** | None (Static compliance page) | Required publicly reachable by Meta Live Publish & App Review |

### 4.2 Cryptographic Verification Controls (`src/lib/crypto.ts`)
* **Webhook Signature Check (`lines 53-76`):** Computes HMAC-SHA256 over the exact unparsed UTF-8 body (`await req.text()`) using `META_APP_SECRET` and compares length + bytes with `crypto.timingSafeEqual()` to eliminate timing side-channels.
* **Admin Password Check (`src/middleware.ts`):** Uses constant-time comparison against `process.env.ADMIN_PASSWORD` rather than naive `===` string equality.
* **Token Encryption (`src/lib/crypto.ts:7`):** Encrypts stored tenant tokens at rest using `TOKEN_ENCRYPTION_KEY` before persisting to `public.tenants`.

---

## 5. Concurrency & Idempotency Verification Summary

| Failure Scenario | Engineered Defense | Verified File Location |
| :--- | :--- | :--- |
| Meta delivers duplicate webhook retry | Unique event constraint in `webhook_events` (`ON CONFLICT DO NOTHING`) | `src/lib/ingestion.ts` + `0001_initial_schema.sql` |
| Same comment caught by webhook AND 5-min poll | Both paths share identical `comment_id` deduplication key | `src/lib/ingestion.ts` |
| Two concurrent `drainOutboundJobs()` runs (`after()` + `pg_cron`) | PostgreSQL row-level `FOR UPDATE SKIP LOCKED` claims disjoint job sets | `src/lib/worker.ts` |
| Serverless function killed mid-Meta-HTTP call | Transaction released before HTTP call + 5-min stale `PROCESSING` sweeper | `src/lib/worker.ts:24-35` |
| Bot replies to its own comment or DM echo | Dual-key guard (`ig_account_id` + case-insensitive `ig_username` + `is_echo`) | `src/lib/ingestion.ts:66-86,178-180` |
| Viral post triggers >750 comments/hr | Per-tenant sliding rate cap (`12 jobs/min`) + `4`/`17`/`32`/`429` exponential backoff | `src/lib/worker.ts:239` |

---

## 6. Permanent Pre-Deploy Regression Checklist (For Phase 2/3 PRs)

Every future pull request touching backend routes, database access, or Meta API clients must pass these 6 automated/manual checks before merging to `main`:

1. `git ls-files | grep -i "\.env"` returns empty (zero committed secrets).
2. `src/db/client.ts` caches `globalThis.__pgPool` unconditionally (never gated by `NODE_ENV`).
3. `vercel.json` contains `"crons": []` while on Vercel Hobby.
4. Every route invoking `drainOutboundJobs()` or Meta Graph API exports `export const maxDuration = 60;`.
5. Every Meta Graph API URL targets `https://graph.facebook.com/v26.0/...` (never `graph.instagram.com` legacy paths).
6. All database migrations declare required extensions (`pgcrypto`) and include `ENABLE ROW LEVEL SECURITY` on newly created `public.*` tables.
