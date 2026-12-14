# 01 — Architecture, Policy & Meta API Foundation

| Metadata | Value |
| :--- | :--- |
| **Document ID** | `DOC-P1-01` |
| **Project** | MetaAuto — Instagram Comment-to-DM & DM Automation Engine |
| **Lifecycle Phase** | Phase 1 (Single-Account Production Engine) |
| **Status** | Production-Verified (Live as of December 13, 2026) |
| **Production Target** | `@vakratunda_.mahakaya` (`IG_ACCOUNT_ID: 17841435855127115`) |
| **Meta App** | Vakratunda Automation (`META_APP_ID: 1505900924942089`) |
| **Unified Login Config** | `Instagram API (Unified login)` (`META_CONFIG_ID: 1710933550386209`) |
| **Business Portfolio** | Telugu Bhakti • Daily Devotion (`business_id: 1328854533639303`) |
| **API Specification** | Meta Graph API `v26.0` (`https://graph.facebook.com/v26.0`) |
| **Direct Meta API Cost** | ₹0 (Owned Professional Account under Standard Access) |

---

## 1. Executive Architectural Overview & Engineering Invariants

Phase 1 was designed to prove, harden, and ship a **fully compliant, ₹0-API-cost, self-hosted Instagram Comment-to-DM and inbound DM automation engine** for an owned Professional account before expanding into a multi-tenant customizable SaaS platform (Phase 2/3).

Every design choice in the codebase enforces **five non-negotiable engineering invariants**:

1. **Official Graph API Only (`v26.0`):** Zero headless browsers, mobile private API emulation, cookie replay, or profile scraping. Every outbound and OAuth call targets `https://graph.facebook.com/v26.0`.
2. **Zero-Trust Frontend Boundary:** The Next.js browser client never communicates with `graph.facebook.com`, never bundles `META_APP_SECRET`, and never receives raw or decrypted Meta access tokens.
3. **Fast-Ack Asynchronous Webhook Decoupling:** `POST /api/webhooks/instagram` performs raw-body HMAC-SHA256 verification, deduplicates events, writes jobs to PostgreSQL, and immediately returns `HTTP 200 OK`—never executing slow outbound Meta HTTP requests synchronously inside the webhook handler.
4. **Rate-Limited, Crash-Resilient Queueing:** Outbound delivery is decoupled into a persistent PostgreSQL queue (`outbound_jobs`) using `FOR UPDATE SKIP LOCKED`, stale-lock reclamation, and per-account rate pacing (`<= 12 jobs/min`, i.e., `720/hr`) beneath Meta's `750/hr` Private Reply ceiling.
5. **Dual-Layer Event Ingestion:** Real-time Meta Webhooks (`comments`, `messages`) are paired with an autonomous 5-minute polling fallback (`GET /api/cron/poll-comments`) routed through the exact same idempotent ingestion pipeline so Standard Access webhook drops never cause missed leads.

---

## 2. Meta Platform Onboarding Model (2026 Standard)

### 2.1 Professional Account Prerequisites
* **Basic Display API Deprecation:** Meta permanently shut down the Instagram Basic Display API for personal accounts on **December 4, 2024**. Personal Instagram accounts have zero official API automation access.
* **Account Type Requirement:** The target Instagram account must be switched to a free **Creator** or **Business** Professional account.
* **Mandatory Mobile Permission Toggle:** Even with valid OAuth tokens and webhook subscriptions, Meta silently blocks messaging API calls unless the account owner manually enables:
  > **Instagram Mobile App → Settings → Messages and story replies → Message controls → Connected tools → Allow access to messages → ON**

### 2.2 Why Instagram API with Unified Login Was Selected
Meta's recommended onboarding architecture for all new applications is **Instagram API with Unified Login** (configured under *Facebook Login for Business*).

| Dimension | Legacy Facebook Page Login | Instagram API with Unified Login (Chosen) |
| :--- | :--- | :--- |
| **Facebook Page Requirement** | Mandatory linked Facebook Page | Optional — supports Page-less Instagram Professional accounts |
| **Login Experience** | Facebook-only OAuth flow | Unified Instagram or Facebook login (`prompt=login`) |
| **Account Discovery Endpoint** | `GET /v26.0/me/accounts` | `GET /v26.0/me/assigned_instagram_accounts?fields=id,username` |
| **Token Model** | Short-lived → 60-day Page/User token | Supports Business Integration System User (BISU) tokens (survive admin/team changes) or 1h → 60d refreshable tokens |
| **Meta Feature Roadmap** | Maintenance / legacy | All new Instagram platform features ship exclusively here |

### 2.3 Three-Credential Server Model (+ Encryption Decoupling)
Meta does not issue a static developer API key. Server-to-Meta authentication relies on three separate credentials plus an independent local encryption key:

| Credential | Scope & Visibility | Exact Role in MetaAuto | Lifecycle & Rotation Rule |
| :--- | :--- | :--- | :--- |
| `META_APP_ID` | Public (`1505900924942089`) | Identifies the Meta App in OAuth dialog URLs and Graph requests | Static per Meta App |
| `META_APP_SECRET` | Strictly Server-Side | Exchanges OAuth authorization `code` for access tokens; computes `X-Hub-Signature-256` HMAC-SHA256 | Static unless manually rotated in Meta Basic Settings |
| `META_ACCESS_TOKEN` | Strictly Server-Side (Encrypted at rest) | Sent as `Authorization: Bearer <token>` on all Graph API v26.0 calls | BISU token or 1-hour short-lived token exchanged for 60-day long-lived token; Error Code `190` on expiry |
| `TOKEN_ENCRYPTION_KEY` | Strictly Server-Side (32-byte hex) | Encrypts/decrypts tenant OAuth tokens stored in PostgreSQL (`src/lib/crypto.ts`) | Decoupled from `META_APP_SECRET` so rotating Meta's App Secret never invalidates encrypted database tokens |

### 2.4 Access Tier Matrix: Phase 1 (Owned) vs. Phase 3 (Agency / SaaS)

| Requirement | Phase 1: Owned Account (Standard Access) | Phase 3: External Client Accounts (Advanced Access) |
| :--- | :--- | :--- |
| **Meta API Fee** | ₹0 | ₹0 (Meta API remains free; infra costs only) |
| **Meta App Review** | **Not required** | **Mandatory** (screencasts + policy review for `instagram_basic`, `instagram_manage_messages`, `instagram_manage_comments`) |
| **Business Verification** | **Not required** | **Mandatory** inside Meta Business Portfolio |
| **Tech Provider Onboarding** | **Not required** | **Required** via Meta's *Become a Tech Provider* flow |
| **Connected Accounts** | Owned Professional account (`@vakratunda_.mahakaya`) | Unlimited external client accounts via Unified Login |

---

## 3. Official Instagram Platform Capabilities vs. Prohibited Actions

### 3.1 Six Permitted Official Service Groups

| # | Service Group | Official Graph API Endpoint(s) | Required Scopes / Webhooks | Phase 1 Status |
| :--- | :--- | :--- | :--- | :--- |
| **1** | **Comment-to-DM (Private Replies)** | `POST /v26.0/<IG_ID>/messages` (`recipient: { comment_id }`) + `POST /v26.0/<COMMENT_ID>/replies` | `instagram_manage_messages`, `instagram_manage_comments`, webhook: `comments` | **Live in Phase 1** |
| **2** | **Direct Message & Story Automation** | `POST /v26.0/<IG_ID>/messages` (`recipient: { id: IGSID }`) — text, images, quick replies, product cards, up to 4 Ice Breakers | `instagram_manage_messages`, webhook: `messages` | **Live (Inbound DM + Quick Replies)** |
| **3** | **Two-Step Content Publishing** | `POST /v26.0/<IG_ID>/media` → `POST /v26.0/<IG_ID>/media_publish` (Feed JPEG + `alt_text`, Videos, Reels, Trial Reels, Stories, Carousels up to 20 items; large Reels via `rupload.facebook.com`) | `instagram_content_publish` | Planned (Phase 2/3) |
| **4** | **Comment Moderation & Mentions** | Read/reply/hide/delete comments; track `@mentions` in captions & comments | `instagram_manage_comments`, webhooks: `comments`, `mentions` | Partial (Reply live; Hide/Delete Phase 2) |
| **5** | **Account & Media Insights** | `GET /v26.0/<IG_ID>/insights` (reach, impressions, profile views, demographics, Reel plays, Story metrics after 24h) | `instagram_manage_insights` | Planned (Phase 2 Analytics) |
| **6** | **Ads & Conversion Events** | Boosted post/ad comment payloads (`ad_id`), Marketing API, Conversions API | `ads_management`, `ads_read` | Planned (Phase 3 Agency) |

### 3.2 Hard Policy Prohibitions (Account Suspension Risks)
Meta strictly prohibits and actively enforces against:
* **Cold Outbound DMs:** Messaging any Instagram user who has not first commented on a post/reel/live or initiated a DM/story interaction.
* **Engagement Automation:** Automated liking, following, unfollowing, or mass commenting on third-party accounts.
* **Data Scraping:** Automated scraping of user profiles, follower lists, or public posts outside official Graph API permissions.
* **Window Abuse:** Sending promotional automation outside the 24-hour messaging window or abusing the 7-day `HUMAN_AGENT` tag for automated bots (strictly reserved for live human support agents).

---

## 4. Hard Rate Limits, Messaging Windows & Viral Burst Queue Math

Meta enforces identical quotas across all accounts regardless of follower count or Meta Verified status.

### 4.1 Published Limits & Window Enforcement Table

| Service / Endpoint | Published Meta Limit | Window / Scope | Enforcement Rule / Meta Error Code | MetaAuto Pacing Policy |
| :--- | :--- | :--- | :--- | :--- |
| **Private Replies (Post / Reel)** | **750 calls / hr** | 1 DM per comment within **7 days** of comment creation | Follow-up DMs unlock **only** after user replies to the Private Reply | Hard cap: **12 jobs/min (720/hr)** per tenant |
| **Private Replies (IG Live)** | **100 calls / sec** | Active Live broadcast only | Window closes immediately when broadcast ends | N/A in Phase 1 |
| **DM Replies (Text & Links)** | **100 msgs / sec** | **24 hours** from user's last inbound message | Error `#10` / subcode `2534022` once 24h window closes | Conservative anti-spam pacing target: **~200/hr** |
| **DM Replies (Audio & Video)** | **10 msgs / sec** | **24 hours** from user's last inbound message | `HUMAN_AGENT` 7-day extension prohibited for bots | Text + Quick Reply only in Phase 1 |
| **Content Publishing** | **50–100 posts / 24h** | Rolling 24 hours per IG account | Carousel counts as 1 post; verify via `/content_publishing_limit` | Reserved for Phase 2 |
| **App / Non-Messaging Calls** | **200 × active users / hr** | Rolling 60 min (or `4,800 × impressions / 24h`) | Error Codes `4`, `17`, `32`, or HTTP `429` | Exponential backoff (`4s → 8s → 16s`) |
| **Access Token Lifetime** | **1 hr → 60 days** (or BISU) | Per OAuth grant | Error Code `190` on expiry/revocation | Mark tenant expired + alert for re-auth |

### 4.2 Viral Burst Drain Modeling (Within 7-Day Private Reply Window)

Because Meta allows a **7-day (168-hour)** window to deliver a Private Reply after a comment is posted, a persistent PostgreSQL queue guarantees zero dropped leads even during sudden viral spikes:

| Viral Post Comment Volume | Drain Time at Meta Ceiling (`750/hr`) | Drain Time at MetaAuto Worker Cap (`720/hr`) | Drain Time at Anti-Spam Pacing (`200/hr`) | Fits 168-Hr (7-Day) Window? |
| :--- | :--- | :--- | :--- | :--- |
| **500 comments** | 0.67 hrs (40 min) | 0.69 hrs (42 min) | 2.50 hrs | Yes (1.5% of window) |
| **1,500 comments** | 2.00 hrs | 2.08 hrs | 7.50 hrs | Yes (4.5% of window) |
| **3,000 comments** | 4.00 hrs | 4.17 hrs | 15.00 hrs | Yes (8.9% of window) |
| **5,000 comments** | 6.67 hrs | 6.94 hrs | 25.00 hrs | Yes (14.9% of window) |

### 4.3 Deterministic Meta Error Code Handling Matrix

| Meta Error Code / HTTP Status | Meaning | Required Worker Action | Retryable? |
| :--- | :--- | :--- | :--- |
| **Code `190`** | Access token expired, invalidated, or password changed | Pause tenant (`EXPIRED`), stop burning API calls, alert operator to re-authenticate | No (until re-auth) |
| **Code `10` / Subcode `2534022`** | Messaging outside allowed 24-hour customer window | Mark `conversations.status = 'WINDOW_CLOSED'`, mark job `FAILED` permanently | **Never retry** |
| **Code `4`** | Application-level request limit reached | Pause & retry with exponential backoff (`4s → 8s → 16s`) | Yes |
| **Code `17`** | User-level request limit reached | Pause & retry with exponential backoff (`4s → 8s → 16s`) | Yes |
| **Code `32`** | Page / Business Use Case (BUC) rate limit reached | Pause & retry with exponential backoff (`4s → 8s → 16s`) | Yes |
| **HTTP `429`** | Too Many Requests (edge throttling) | Pause & retry with exponential backoff (`4s → 8s → 16s`) | Yes |
| **Code `100`** | Invalid parameter / non-existent `comment_id` (e.g., deleted comment or synthetic ID) | Mark job `FAILED` with diagnostic payload; do not spin-retry | No |

---

## 5. Reference System Architecture & Request Lifecycle

### 5.1 End-to-End Topology Diagram

```text
+-----------------------------------------------------------------------------------+
|                                  INSTAGRAM USER                                   |
|  (1) Comments "LINK" on @vakratunda_.mahakaya post/reel   OR   (2) Sends DM/Tap   |
+-----------------------------------------+-----------------------------------------+
                                          |
                                          v
+-----------------------------------------------------------------------------------+
|                        META PLATFORM (Graph API v26.0)                            |
|   App: Vakratunda Automation (1505900924942089) | Config: 1710933550386209        |
+------------------+---------------------------------------------+------------------+
                   | (A) Real-Time HTTPS POST                    ^ (D) Outbound API
                   |     X-Hub-Signature-256 (HMAC-SHA256)       |     Bearer Token
                   v                                             |
+-----------------------------------------------------------------------------------+
|                   NEXT.JS 15 SERVERLESS BACKEND (Vercel Hobby)                    |
|                        [https://instaauto-sandy.vercel.app](https://instaauto-sandy.vercel.app)                         |
|                                                                                   |
|  [POST /api/webhooks/instagram]  [GET /api/cron/poll-comments]  [POST /api/worker]|
|   1. Raw body HMAC verify         1. Bearer CRON_SECRET auth     1. Reclaim >5m   |
|   2. Parse changes[]/messaging[]  2. Fetch recent IG comments       stale locks   |
|   3. Dedupe (webhook_events)      3. Run same ingestion guard    2. SKIP LOCKED   |
|   4. Dual-key Self-Loop Guard     4. after(drainOutboundJobs)       (LIMIT 10)    |
|   5. Match automation_rules                                      3. Release TX    |
|   6. Enqueue outbound_jobs                                       4. Call Meta API |
|   7. Return HTTP 200 FAST                                        5. SENT / Retry  |
|   8. after(drainOutboundJobs)                                                     |
+------------------+---------------------------------------------+------------------+
                   | SQL over Transaction Pooler (:6543, max: 5) ^
                   v                                             |
+-----------------------------------------------------------------------------------+
|                     SUPABASE POSTGRESQL 16 (wqsktcdkkpkbkkvmxifk)                 |
|  Tables (RLS ON): tenants | automation_rules | webhook_events | conversations |   |
|                   outbound_jobs                                                   |
|  Scheduler:       pg_cron + pg_net (every 5 min) + Supabase Vault (CRON_SECRET)   |
+-----------------------------------------------------------------------------------+
                   ^
                   | Protected by Constant-Time Basic Auth (src/middleware.ts)
+------------------+----------------------------------------------------------------+
|                       OPERATOR FRONTEND DASHBOARD (Next.js)                       |
|  - Account Connect Popup (client_id + config_id only — ZERO secrets in browser)   |
|  - Rule Builder & Local Dry-Run Tester (zero Meta API calls)                      |
|  - Live Outbound Jobs & Webhook Events Audit Log                                  |
+-----------------------------------------------------------------------------------+
```

### 5.2 Safe Frontend-to-Backend API Contract

The browser never holds Meta credentials. The sole direct browser-to-Meta interaction is launching the Unified Login OAuth popup (`client_id` and `config_id` are public identifiers):

| Frontend Module | User Action | Backend Endpoint | Auth Mechanism |
| :--- | :--- | :--- | :--- |
| **Account Connect** | Clicks *Connect Instagram (Unified Login)*; views status & rate cap | `GET /api/auth/meta/callback` & `GET /api/dashboard` | Meta OAuth `code` / Admin Basic Auth |
| **Rule Builder** | Creates, toggles, or deletes keyword rules (`CONTAINS`, `EXACT`, `STARTS_WITH`, `REGEX`, `ANY`) | `POST /api/rules`, `PATCH /api/rules/:id`, `DELETE /api/rules/:id` | Admin Basic Auth |
| **Dry-Run Rule Tester** | Tests sample comment text and optional `media_id` locally with zero Meta API calls | Local deterministic evaluator / `POST /api/rules/test` | Admin Basic Auth |
| **Live Queue & Logs** | Inspects `Outbound Jobs`, `Webhook Events`, attempt counts, Meta error codes, and manual retries | `GET /api/dashboard`, `POST /api/jobs/:id/retry` | Admin Basic Auth |
| **Compliance Pages** | Publicly accessible Meta policy URLs | `GET /privacy`, `GET /data-deletion` | Public (Middleware Bypass) |

---

## 6. The Standard Access Webhook Catch & Dual-Layer Mitigation

### 6.1 The Core Platform Constraint
A frequent silent failure for solo developers building on Meta's API is the **Standard Access Webhook Catch**:
* While a Meta App is in **Development Mode** (Standard Access), Meta **never pushes real-time comment webhooks triggered by regular public followers**.
* Only Instagram accounts explicitly listed under **App Roles** (Administrators, Developers, or accepted Instagram Testers) emit real-time webhook payloads.

### 6.2 Phase 1 Two-Layer Solution (Without App Review)
MetaAuto eliminates missed public leads without waiting weeks for SaaS App Review by combining two mechanisms:
1. **Live Mode for Owned Account:** After populating `App domains`, `Privacy policy URL`, `User data deletion URL`, and `Category` in Meta Basic Settings, the app (`Vakratunda Automation`) is switched to **Published (Live)** mode while keeping only `@vakratunda_.mahakaya` connected.
2. **Autonomous 5-Minute Polling Fallback:** Supabase `pg_cron` + `pg_net` triggers `GET /api/cron/poll-comments` every 5 minutes, fetching recent media (`GET /v26.0/<IG_ID>/media`) and comments (`GET /v26.0/<MEDIA_ID>/comments`). Every discovered comment passes through the exact same deduplication (`webhook_events`) and dual-key self-loop guard (`ingestion.ts`) as real-time webhooks, guaranteeing **exactly-once Private Reply delivery** whether the webhook arrived instantly or was recovered via polling.

---

## 7. Core Protocol & Payload Contracts

### 7.1 Webhook Handshake & Raw-Body HMAC-SHA256 Verification
Meta retries any non-`200` webhook response for up to **7 days**, creating duplicate event storms if signatures fail or handlers time out. The signature must be computed against the **exact raw UTF-8 request body** (`await req.text()`), never re-serialized JSON:

```ts
// GET /api/webhooks/instagram — Meta Challenge Handshake
if (
  mode === "subscribe" &&
  verifyToken === process.env.WEBHOOK_VERIFY_TOKEN
) {
  return new Response(challenge, { status: 200 });
}
return new Response("Forbidden", { status: 403 });

// POST /api/webhooks/instagram — Constant-Time HMAC-SHA256 Verification
const rawBody = await req.text();
const signature = req.headers.get("x-hub-signature-256");
const expected =
  "sha256=" +
  crypto
    .createHmac("sha256", process.env.META_APP_SECRET!)
    .update(rawBody)
    .digest("hex");

const isValid =
  Boolean(signature) &&
  signature!.length === expected.length &&
  crypto.timingSafeEqual(Buffer.from(signature!), Buffer.from(expected));
```

### 7.2 Outbound Private Reply (Comment-to-DM) Contract
```http
POST [https://graph.facebook.com/v26.0/17841435855127115/messages](https://graph.facebook.com/v26.0/17841435855127115/messages)
Authorization: Bearer <META_ACCESS_TOKEN>
Content-Type: application/json

{
  "recipient": { "comment_id": "<COMMENT_ID_FROM_WEBHOOK_OR_POLL>" },
  "message": {
    "text": "Hey! Here is your link. Reply YES if you want the full details.",
    "quick_replies": [
      {
        "content_type": "text",
        "title": "Send Guide",
        "payload": "QUICK_REPLY_SEND_GUIDE"
      }
    ]
  }
}
```

### 7.3 Unified Login OAuth Popup URL Contract
```text
[https://www.facebook.com/dialog/oauth](https://www.facebook.com/dialog/oauth)
  ?client_id=1505900924942089
  &config_id=1710933550386209
  &redirect_uri=[https://instaauto-sandy.vercel.app/api/auth/meta/callback](https://instaauto-sandy.vercel.app/api/auth/meta/callback)
  &response_type=code
  &display=popup
  &prompt=login
```

### 7.4 Two-Step Content Publishing Contract (Phase 2 Expansion Reference)
```http
# Step 1: Create media container -> returns { "id": "<CONTAINER_ID>" }
POST [https://graph.facebook.com/v26.0/17841435855127115/media](https://graph.facebook.com/v26.0/17841435855127115/media)
  ?image_url=[https://cdn.yourdomain.com/post.jpg](https://cdn.yourdomain.com/post.jpg)
  &caption=Hello
  &access_token=<META_ACCESS_TOKEN>

# Step 2: Publish container
POST [https://graph.facebook.com/v26.0/17841435855127115/media_publish](https://graph.facebook.com/v26.0/17841435855127115/media_publish)
  ?creation_id=<CONTAINER_ID>
  &access_token=<META_ACCESS_TOKEN>
```

---

## 8. Phase 1 Architectural Decision Records (ADRs)

| ADR ID | Decision | Alternative Rejected | Engineering Rationale |
| :--- | :--- | :--- | :--- |
| **ADR-01** | **Instagram API with Unified Login (`v26.0`)** | Legacy Facebook Page Login / `graph.instagram.com` | Eliminates Facebook Page dependency, supports BISU tokens, and aligns with Meta's 2026 feature roadmap. |
| **ADR-02** | **PostgreSQL Queue (`FOR UPDATE SKIP LOCKED`)** | Managed Redis / BullMQ / Upstash | Zero extra infrastructure cost or moving parts; transactional atomicity with `webhook_events` deduplication. |
| **ADR-03** | **Next.js 15 `after()` for Post-Ack Draining** | Unawaited `Promise` or synchronous send inside webhook | Prevents Vercel from freezing background work after HTTP `200 OK` while keeping webhook latency sub-second. |
| **ADR-04** | **Supabase `pg_cron` + `pg_net` + Vault** | Vercel Pro Cron ($20/mo) | Vercel Hobby rejects sub-daily crons; Supabase runs 5-min schedules + encrypted secret storage at ₹0. |
| **ADR-05** | **Dedicated `TOKEN_ENCRYPTION_KEY`** | Deriving encryption key from `META_APP_SECRET` | Rotating `META_APP_SECRET` in Meta Dashboard will never break decryption of stored tenant tokens. |
| **ADR-06** | **Dual-Key Self-Loop Guard (`IG_ID` + `ig_username`)** | Checking `from.id === ig_account_id` only | Polling API occasionally omits `from.id`; normalized username comparison guarantees zero recursive bot-reply loops. |

---

## 9. Reference Sources

1. Meta for Developers — *Instagram API with Unified Login* (Updated Oct 13, 2026)
2. Meta for Developers — *Get Started with the Instagram API with Unified Login* (Updated Oct 27, 2026)
3. Meta for Developers — *Content Publishing API Reference*
4. Meta for Developers — *Private Replies for Instagram Messaging* (Updated Jul 2, 2026)
5. PostMCP AI — *Instagram Messaging API: Rate Limits & 24h Rule* (Sep 2026)
6. PlugKit — *Instagram Automation in 2026: What Meta Allows and Rate Limits* (Sep 2026)
7. Unipile — *Is the Instagram API Free? Credentials, Tokens & Costs in 2026* (Dec 2026)
8. InstantDM & CreatorFlow — *Instagram API Rate Limits & Pacing Benchmarks* (2026)
9. Reference Pattern — `CharanMN7/ig-comment-dm` (*Self-Hosted Instagram Comment-to-DM & Polling Fallback Architecture*)
