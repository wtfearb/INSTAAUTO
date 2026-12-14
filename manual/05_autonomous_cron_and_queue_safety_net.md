# 05 — Autonomous 5-Minute Cron & Queue Safety Net

| Metadata | Value |
| :--- | :--- |
| **Document ID** | `DOC-P1-05` |
| **Project** | MetaAuto — Instagram Comment-to-DM & DM Automation Engine |
| **Lifecycle Phase** | Phase 1 (Autonomous Scheduling, Secret Vaulting & Queue Resilience) |
| **Scheduler Engine** | Supabase `pg_cron` + `pg_net` (Project Ref: `wqsktcdkkpkbkkvmxifk`) |
| **Secret Store** | Supabase Vault (`metaauto_cron_secret` — 64-char hex, encrypted at rest) |
| **Target Endpoints** | `GET https://instaauto-sandy.vercel.app/api/cron/poll-comments` <br> `POST https://instaauto-sandy.vercel.app/api/worker/drain` |
| **Schedule Cadence** | `*/5 * * * *` (Every 5 minutes, 24/7) |
| **HTTP Timeout Budget** | `15000 ms` (`pg_net`) → `60000 ms` (`maxDuration = 60` on Vercel Hobby) |
| **Verified Go-Live Tick** | `2026-12-13 15:25:00.142189+00` (8:55 PM IST) — `HTTP 200 OK` on both jobs |
| **Incremental Cost** | ₹0 (Included in Supabase Free tier) |

---

## 1. Architectural Purpose: Why Two 5-Minute Jobs Are Mandatory

Phase 1 cannot rely solely on real-time Meta webhooks or Next.js `after()` triggers for production reliability. Scheduling two independent 5-minute jobs inside Supabase solves three critical platform and distributed-systems failure modes at ₹0 cost:

### 1.1 Bypassing the Vercel Hobby Cron Constraint
* **Constraint:** Vercel Hobby rejects deployments whose `vercel.json` contains any cron schedule running more frequently than once per day (e.g., `*/5 * * * *`).
* **Solution:** `vercel.json` remains pinned to `{"crons": []}`. Scheduling lives directly inside the existing Supabase PostgreSQL 16 project (`wqsktcdkkpkbkkvmxifk`) using `pg_cron` + `pg_net`, eliminating external paid schedulers or Vercel Pro ($20/month) upgrades.

### 1.2 Mitigating Standard Access Public Webhook Drops (`metaauto-poll-comments`)
* **Constraint:** Even after switching `Vakratunda Automation` (`1505900924942089`) to **Published (Live)** mode, Standard Access apps without full SaaS App Review can occasionally miss real-time `comments` webhook pushes from regular public (non-tester) followers.
* **Solution:** `GET /api/cron/poll-comments` runs every 5 minutes, polling active tenants (`tenantsPolled: 1`) via Graph API `v26.0` (`GET /<IG_ID>/media` + `GET /<MEDIA_ID>/comments`).
* **Zero Duplicate Risk:** Polled comments enter the exact same `src/lib/ingestion.ts` pipeline as real-time webhooks—enforcing `webhook_events` deduplication (`comment_id`) and the dual-key self-loop guard (`ig_account_id` + case-insensitive `ig_username = 'vakratunda_.mahakaya'`).
* **Low-Latency Drain:** Per commit `375bbb0` (`src/app/api/cron/poll-comments/route.ts:93-101`), whenever `summary.enqueued > 0`, the polling route immediately schedules `after(async () => { await drainOutboundJobs(); })` so newly discovered comments do not wait for the next drain tick.

### 1.3 Stale-Lock Reclamation & Rate-Limit Backoff Recovery (`metaauto-worker-drain`)
* **Constraint:** If a Vercel serverless invocation is terminated mid-batch during a Meta HTTP call, claimed rows stay in `PROCESSING`; similarly, jobs deferred due to Meta throttling (`code 4`, `17`, `32`, or `HTTP 429`) or per-tenant pacing (`12 jobs/min`) require a reliable wake-up heartbeat.
* **Solution:** `POST /api/worker/drain` executes every 5 minutes to:
  1. Reclaim any `PROCESSING` jobs whose `updated_at < NOW() - INTERVAL '5 minutes'` back to `PENDING` (`src/lib/worker.ts:24-35`).
  2. Claim up to `LIMIT 10` eligible jobs atomically via `FOR UPDATE SKIP LOCKED`.
  3. Release the database transaction before performing outbound Graph API `v26.0` HTTP calls.
  4. Retry rate-limited jobs with exponential backoff (`4s → 8s → 16s`) and permanently fail non-retryable errors (`code 10 / 2534022`, `code 100`).

---

## 2. End-to-End Execution Pipeline Diagram

```text
+------------------------------------------------------------------------------+
|              SUPABASE POSTGRESQL 16 (wqsktcdkkpkbkkvmxifk)                   |
|                                                                              |
|  [vault.decrypted_secrets]  --->  'metaauto_cron_secret' (64-char hex)       |
|            │                                                                 |
|            ▼                                                                 |
|  [pg_cron (*/5 * * * *)]                                                     |
|    ├── Job A: metaauto-poll-comments ──► pg_net net.http_get (15s timeout)   |
|    └── Job B: metaauto-worker-drain  ──► pg_net net.http_post (15s timeout)  |
|            │                                                                 |
|            ▼ (Async HTTP responses logged to net._http_response)             |
+------------+----------------------------------+------------------------------+
             │ Authorization: Bearer <secret>   │ Authorization: Bearer <secret>
             ▼                                  ▼
+----------------------------------+  +----------------------------------------+
| GET /api/cron/poll-comments      |  | POST /api/worker/drain                 |
| (Vercel Hobby, maxDuration = 60) |  | (Vercel Hobby, maxDuration = 60)       |
|                                  |  |                                        |
| 1. Constant-time Bearer verify   |  | 1. Constant-time Bearer verify         |
| 2. Poll active tenants (v26.0)   |  | 2. Sweep PROCESSING locks > 5 min      |
| 3. Dedupe + Self-Loop Guard      |  | 3. Claim LIMIT 10 (SKIP LOCKED)        |
| 4. Match rules -> enqueue jobs   |  | 4. Release DB TX -> Call Meta v26.0    |
| 5. If enqueued > 0 -> after()    |  | 5. Update SENT / Retry / FAILED        |
+----------------------------------+  +----------------------------------------+
```

---

## 3. Step-by-Step Provisioning & Verification Log

### 3.1 Step 1 — Pre-Schedule PowerShell Endpoint Verification
Before configuring Supabase, both live production endpoints on Vercel were verified directly from `C:\Users\mahip\OneDrive\Desktop\METAAUTO` using process-scoped `.env.local` loading to confirm `CRON_SECRET` parity and zero `401` / `500` errors:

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

# 1. Verify comment polling endpoint
Invoke-RestMethod -Method Get `
  -Uri "https://instaauto-sandy.vercel.app/api/cron/poll-comments" `
  -Headers @{ Authorization = "Bearer $env:CRON_SECRET" } | ConvertTo-Json -Depth 5

# 2. Verify worker queue drain endpoint
Invoke-RestMethod -Method Post `
  -Uri "https://instaauto-sandy.vercel.app/api/worker/drain" `
  -Headers @{ Authorization = "Bearer $env:CRON_SECRET" } | ConvertTo-Json -Depth 5
```

#### Verified Pre-Schedule Terminal Output (`HTTP 200 OK`)

**`GET /api/cron/poll-comments`:**
```json
{
    "ok": true,
    "summary": {
        "tenantsPolled": 1,
        "commentsInspected": 0,
        "enqueued": 0,
        "duplicates": 0,
        "errors": []
    }
}
```

**`POST /api/worker/drain`:**
```json
{
    "ok": true,
    "summary": {
        "claimed": 0,
        "sent": 0,
        "deferred": 0,
        "retried": 0,
        "failed": 0
    }
}
```

* **Pass Interpretation:** Both routes authenticated cleanly (`CRON_SECRET` matched Vercel Production), queried Supabase over the Transaction Pooler without error, and polled `@vakratunda_.mahakaya` (`tenantsPolled: 1`, `errors: []`).

---

### 3.2 Step 2 — Extension Activation, Vault Secret & Cron Scheduling SQL
Executed inside the Supabase **SQL Editor** (`wqsktcdkkpkbkkvmxifk`).

> **Why `timeout_milliseconds := 15000` Is Critical:** `pg_net` defaults to a 5,000 ms timeout. Cold-starting a Next.js 15 route on Vercel Hobby plus connecting to Supabase Pooler and querying Meta Graph API can occasionally exceed 5 seconds. Setting `15000 ms` prevents false client-side timeouts in `net._http_response`.

> **Why Supabase Vault Is Used:** Reading `decrypted_secret` dynamically from `vault.decrypted_secrets` inside the cron command keeps the raw `CRON_SECRET` completely out of `cron.job.command` plain-text metadata and query logs, while allowing instant secret rotation via `vault.update_secret()` without ever unscheduling or editing the cron jobs.

```sql
-- 1. Enable scheduling and async HTTP extensions
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

-- 2. Store CRON_SECRET encrypted inside Supabase Vault
SELECT vault.create_secret(
  '<YOUR_64_CHAR_HEX_CRON_SECRET>',
  'metaauto_cron_secret',
  'Bearer token for MetaAuto Vercel cron endpoints'
);

-- 3. Schedule comment polling every 5 minutes
SELECT cron.schedule(
  'metaauto-poll-comments',
  '*/5 * * * *',
  $$
  SELECT net.http_get(
    url := 'https://instaauto-sandy.vercel.app/api/cron/poll-comments',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (
        SELECT decrypted_secret
        FROM vault.decrypted_secrets
        WHERE name = 'metaauto_cron_secret'
        LIMIT 1
      )
    ),
    timeout_milliseconds := 15000
  );
  $$
);

-- 4. Schedule worker queue drain every 5 minutes
SELECT cron.schedule(
  'metaauto-worker-drain',
  '*/5 * * * *',
  $$
  SELECT net.http_post(
    url := 'https://instaauto-sandy.vercel.app/api/worker/drain',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (
        SELECT decrypted_secret
        FROM vault.decrypted_secrets
        WHERE name = 'metaauto_cron_secret'
        LIMIT 1
      ),
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 15000
  );
  $$
);
```

---

### 3.3 Step 3 — Production Recovery During Setup (`ERROR 23505` & `401` Resolution)
During initial provisioning, the setup SQL was executed once with the placeholder string `'YOUR_CRON_SECRET'` before substituting the real 64-character hex secret.

1. **Duplicate Key Collision (`INC-09`):** Re-running `vault.create_secret(...)` with the real secret triggered:
   ```text
   ERROR:  23505: duplicate key value violates unique constraint "secrets_name_idx"
   DETAIL:  Key (name)=(metaauto_cron_secret) already exists.
   ```
2. **In-Place Vault Overwrite:** Because both cron jobs dynamically resolve `metaauto_cron_secret` at execution time, only the Vault entry needed updating:
   ```sql
   SELECT vault.update_secret(
     (SELECT id FROM vault.secrets WHERE name = 'metaauto_cron_secret' LIMIT 1),
     '<YOUR_REAL_64_CHAR_HEX_CRON_SECRET>'
   );
   ```
3. **Zero-Leak Fingerprint Verification:** Confirmed the real secret was active without printing the full credential on screen:
   ```sql
   SELECT
     name,
     decrypted_secret = 'YOUR_CRON_SECRET' AS is_still_placeholder,
     length(decrypted_secret) AS secret_length,
     left(decrypted_secret, 4) AS first_4_chars,
     right(decrypted_secret, 4) AS last_4_chars
   FROM vault.decrypted_secrets
   WHERE name = 'metaauto_cron_secret';
   ```
   **Verified Result:**
   | `name` | `is_still_placeholder` | `secret_length` | `first_4_chars` | `last_4_chars` |
   | :--- | :---: | :---: | :---: | :---: |
   | `metaauto_cron_secret` | `false` | `64` | `930c` | `a82f` |

---

### 3.4 Step 4 — Verified `net._http_response` Execution Timeline
Queried in the Supabase SQL Editor immediately after the `8:55 PM IST` (`15:25 UTC`) tick:

```sql
SELECT id, status_code, content, created
FROM net._http_response
ORDER BY created DESC
LIMIT 6;
```

#### Observed Production Telemetry (December 13, 2026)

| Response `id` | Timestamp (UTC) | Timestamp (IST) | `status_code` | Response `content` | Operational State |
| :---: | :--- | :--- | :---: | :--- | :--- |
| **`3`** | `2026-12-13 15:25:00.142189+00` | **8:55 PM IST** | **`200`** | `{"ok":true,"summary":{"tenantsPolled":1,"commentsInspected":0,"enqueued":0,...}}` | **Healthy** — Polling live with real Vault secret |
| **`4`** | `2026-12-13 15:25:00.142189+00` | **8:55 PM IST** | **`200`** | `{"ok":true,"summary":{"claimed":0,"sent":0,"deferred":0,"retried":0,"failed":0}}` | **Healthy** — Worker drain live with real Vault secret |
| `1` | `2026-12-13 15:20:00.111774+00` | 8:50 PM IST | `401` | `{"error":"Unauthorized"}` | Pre-update tick (placeholder secret — `INC-10`) |
| `2` | `2026-12-13 15:20:00.111774+00` | 8:50 PM IST | `401` | `{"error":"Unauthorized"}` | Pre-update tick (placeholder secret — `INC-10`) |

> **SQL Editor Quirk Noted:** When running multiple `SELECT` statements in a single Supabase SQL Editor execution, the grid displays only the **last** `SELECT` statement's output. Run `cron.job` and `net._http_response` queries individually when inspecting both tables.

---

## 4. Operational Runbook & Maintenance SQL

### 4.1 Inspect Active Schedules & Cron Run History
```sql
-- 1. Verify both jobs exist and are active
SELECT jobid, jobname, schedule, active
FROM cron.job
ORDER BY jobid;

-- 2. Inspect recent pg_cron scheduler execution status (did Postgres fire the job?)
SELECT runid, jobid, status, return_message, start_time, end_time
FROM cron.job_run_details
ORDER BY start_time DESC
LIMIT 10;

-- 3. Inspect recent HTTP responses from Vercel (did Vercel return 200 OK?)
SELECT id, status_code, left(content, 200) AS content_preview, error_msg, created
FROM net._http_response
ORDER BY created DESC
LIMIT 10;
```

### 4.2 Idempotent Secret Rotation (Zero Duplicate-Key Risk)
When rotating `CRON_SECRET`, update Vercel Environment Variables first, deploy/verify, then run this idempotent PostgreSQL block in Supabase:

```sql
DO $$
DECLARE
  existing_id uuid;
BEGIN
  SELECT id INTO existing_id
  FROM vault.secrets
  WHERE name = 'metaauto_cron_secret'
  LIMIT 1;

  IF existing_id IS NOT NULL THEN
    PERFORM vault.update_secret(existing_id, '<NEW_64_CHAR_HEX_CRON_SECRET>');
  ELSE
    PERFORM vault.create_secret(
      '<NEW_64_CHAR_HEX_CRON_SECRET>',
      'metaauto_cron_secret',
      'Bearer token for MetaAuto Vercel cron endpoints'
    );
  END IF;
END $$;
```

### 4.3 Pausing, Unscheduling & Log Hygiene
```sql
-- Temporarily pause jobs without deleting them
UPDATE cron.job
SET active = false
WHERE jobname IN ('metaauto-poll-comments', 'metaauto-worker-drain');

-- Re-enable paused jobs
UPDATE cron.job
SET active = true
WHERE jobname IN ('metaauto-poll-comments', 'metaauto-worker-drain');

-- Permanently remove jobs (e.g., if migrating to a dedicated worker or external scheduler)
SELECT cron.unschedule('metaauto-poll-comments');
SELECT cron.unschedule('metaauto-worker-drain');
```

### 4.4 Diagnostic Troubleshooting Matrix

| Symptom in `net._http_response` | Likely Root Cause | Exact Diagnostic & Fix |
| :--- | :--- | :--- |
| `status_code = 401` | Vault secret mismatch, trailing whitespace/quotes, or un-redeployed Vercel `CRON_SECRET` | Run fingerprint query on `vault.decrypted_secrets`; confirm exact match with Vercel Env Vars; re-run `vault.update_secret()`. |
| `status_code IS NULL` + `error_msg` timeout | Vercel cold start exceeded `timeout_milliseconds` | Increase `timeout_milliseconds` from `15000` to `25000` in `cron.schedule`. |
| `status_code = 500` | Database pooler hiccup or unhandled exception in route | Inspect Vercel Runtime Logs for the exact timestamp in `created`. |
| Zero new rows in `net._http_response` | `pg_cron` job paused (`active = false`) or Supabase Free project paused due to inactivity | Check `cron.job`; confirm project is active (5-min cron itself keeps Supabase Free continuously active). |
| `poll-comments` returns `errors: [...]` | Meta token expired (`code 190`) or rate limit (`4`/`17`/`32`) | Check `tenants.status`; re-authenticate via Unified Login if `190`. |

---

## 5. Alternative Zero-Cost Fallback Scheduler (`cron-job.org`)

If external email/webhook failure alerts are desired alongside or instead of Supabase `pg_cron`, configure two identical free jobs on `cron-job.org`:

| Parameter | Job 1 — Comment Poller | Job 2 — Worker Queue Drain |
| :--- | :--- | :--- |
| **Title** | `MetaAuto Poll Comments` | `MetaAuto Worker Drain` |
| **URL** | `https://instaauto-sandy.vercel.app/api/cron/poll-comments` | `https://instaauto-sandy.vercel.app/api/worker/drain` |
| **HTTP Method** | `GET` | `POST` |
| **Schedule** | Every 5 minutes (`*/5 * * * *`) | Every 5 minutes (`*/5 * * * *`) |
| **Header 1** | `Authorization: Bearer <CRON_SECRET>` | `Authorization: Bearer <CRON_SECRET>` |
| **Header 2** | *(None required)* | `Content-Type: application/json` |
| **Request Body** | *(Empty)* | `{}` |
| **Failure Alerts** | Email on HTTP != 200 | Email on HTTP != 200 |

---

## 6. Stage Completion Snapshot (End of Module 05)

| Verification Checkpoint | Expected Outcome | Observed Result |
| :--- | :--- | :--- |
| PowerShell `poll-comments` Test | `HTTP 200 OK`, `ok: true`, `tenantsPolled: 1`, `errors: []` | **PASS** |
| PowerShell `worker/drain` Test | `HTTP 200 OK`, `ok: true`, zero errors | **PASS** |
| Extensions Activated | `pg_cron` and `pg_net` enabled in Supabase | **PASS** |
| Vault Secret Stored & Verified | `is_still_placeholder: false`, length `64`, `930c...a82f` | **PASS** |
| Both 5-Min Cron Jobs Active | `metaauto-poll-comments` & `metaauto-worker-drain` scheduled | **PASS** |
| Autonomous Production Tick | `net._http_response` `id: 3` & `id: 4` return `status_code = 200` at `15:25:00+00` | **PASS** |
| Live Public Follower Test | Regular public account receives DM & public reply (`6/6 SENT`) | **PASS** |
