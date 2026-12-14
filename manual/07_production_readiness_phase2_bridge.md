# 07 — Production Readiness Lockup & Phase 2/3 Architecture Bridge

| Metadata | Value |
| :--- | :--- |
| **Document ID** | `DOC-P1-07` |
| **Project** | MetaAuto — Instagram Comment-to-DM & DM Automation Engine |
| **Lifecycle Transition** | Phase 1 Complete (Single-Account Live) → Phase 2 (Production Customizable Platform & Funnel) → Phase 3 (Agency / SaaS) |
| **Current Production Deployment** | `https://instaauto-sandy.vercel.app` (Vercel Hobby · `commit 375bbb0`) |
| **Current Database & Scheduler** | Supabase Free (`wqsktcdkkpkbkkvmxifk`) · `pg_cron` + `pg_net` (`HTTP 200 OK`) |
| **Live Connected Account** | `@vakratunda_.mahakaya` (`IG_ACCOUNT_ID: 17841435855127115`) |
| **Live Meta App** | Vakratunda Automation (`App ID: 1505900924942089` · Status: `Published`) |
| **Phase 1 Verified Baseline** | **6 / 6 `SENT`** outbound jobs (Attempt `1`, 0 errors) · **5 Webhook Events** · `0%` Rate Limit · `0` Required Actions |

---

## 1. Phase 1 Final Security Lockup & Operational Hygiene Runbook

Before branching into Phase 2 development, execute these four short lockup actions to close all remaining security and operational hygiene items from Phase 1 (`INC-07` and live testing artifacts).

### 1.1 Mandatory Security Checklist

- [ ] **1. Switch GitHub Repository to Private (`wtfearb/INSTAAUTO`)**
  * **Path:** GitHub → `wtfearb/INSTAAUTO` → **Settings → General → Danger Zone → Change repository visibility → Change to private**.
  * **Verification:** Repository header displays the **Private** badge; Vercel Git integration continues building `main` seamlessly.

- [ ] **2. Rotate `META_ACCESS_TOKEN` (Closes `INC-07`)**
  * **Why:** The initial `EAA...` access token was pasted inline into PowerShell during the DNS incident (`INC-07`).
  * **Preferred Method (Unified Login):** Click **Connect Instagram (Unified Login)** on `https://instaauto-sandy.vercel.app/` to issue a fresh OAuth token encrypted directly into `public.tenants` via `TOKEN_ENCRYPTION_KEY`.
  * **Fallback Method (Meta Dashboard):** Generate a new token under **Vakratunda Automation → Use cases → Customize → API setup with Unified login → Section 2**, update `META_ACCESS_TOKEN` in **Vercel Production Environment Variables** + local `.env.local`, redeploy Vercel, and re-verify:
    ```powershell
    cd C:\Users\mahip\OneDrive\Desktop\METAAUTO
    Get-Content .env.local | ForEach-Object {
      if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$') {
        [Environment]::SetEnvironmentVariable($matches[1], $matches[2].Trim('"').Trim("'"), 'Process')
      }
    }
    Invoke-RestMethod -Method Get `
      -Uri "[https://graph.facebook.com/v26.0/17841435855127115/subscribed_apps](https://graph.facebook.com/v26.0/17841435855127115/subscribed_apps)" `
      -Headers @{ Authorization = "Bearer $env:META_ACCESS_TOKEN" } | ConvertTo-Json -Depth 5
    ```
  * **Verification:** Returns `subscribed_fields: ["comments", "messages"]` for `app_id: "1505900924942089"`, and a fresh comment test delivers `SENT`.

- [ ] **3. Clean Unused Pending App Role Invites**
  * **Path:** Meta for Developers → **Vakratunda Automation → App roles → Roles**.
  * **Action:** Remove unused pending tester invites (`pavankumarkunukuntla_`, `pavankumarkunukuntla`) now that the app is **Published (Live)** and serving public followers.

- [ ] **4. Back Up Core Cryptographic Secrets**
  * Store an encrypted offline backup (password manager) of:
    * `TOKEN_ENCRYPTION_KEY` (losing this renders encrypted OAuth tokens in `public.tenants` undecryptable)
    * `CRON_SECRET` (64-char hex, fingerprint `930c...a82f`, mirrored in Supabase Vault `metaauto_cron_secret`)
    * `WEBHOOK_VERIFY_TOKEN`, `META_APP_SECRET`, and `ADMIN_PASSWORD`

### 1.2 Weekly Phase 1 Health Check Query (30 Seconds)
Run periodically in Supabase SQL Editor until automated Phase 2 alerting is live:

```sql
-- 1. Check tenant token status (catch Meta Error 190 early)
SELECT ig_account_id, ig_username, status, updated_at FROM public.tenants;

-- 2. Check failed or stuck outbound jobs
SELECT status, count(*), max(updated_at) AS latest
FROM public.outbound_jobs
GROUP BY status;

-- 3. Confirm autonomous 5-min cron is still returning HTTP 200
SELECT id, status_code, left(content, 120) AS summary, created
FROM net._http_response
ORDER BY created DESC
LIMIT 6;
```

---

## 2. Architecture Gap Analysis: Phase 1 MVP vs. Production Customizable Platform

Phase 1 proved the core Meta Graph API `v26.0` ingestion, deduplication, and delivery engine. Scaling it into a **production-grade, fully customizable platform** requires upgrading eight distinct layers while keeping the battle-tested Phase 1 queue core intact.

| Capability Layer | Phase 1 (Live Today) | Production Customizable Platform (Phase 2 Target) |
| :--- | :--- | :--- |
| **1. Identity, Auth & Multi-Tenancy** | Single shared `ADMIN_PASSWORD` HTTP Basic Auth (`src/middleware.ts`); single owned tenant | Full Workspace/Organization Auth (Supabase Auth / OAuth), role-based access control (`OWNER`, `ADMIN`, `EDITOR`), and strict `workspace_id` RLS policies across every table |
| **2. Customizable Public Website & Brand CMS** | Minimal operator dashboard + static `/privacy` and `/data-deletion` pages | Full production marketing site + **JSON-driven Tenant Microsite & Theme Builder** (editable logo, palette, typography, hero, offers, testimonials, FAQ, CTA blocks, and custom domains/subdomains with zero redeploys) |
| **3. Automation & Flow Engine** | Single-step keyword (`CONTAINS`/`EXACT`/`REGEX`/`ANY`) → 1 Private Reply + 1 Quick Reply + 1 Public Reply | **Deterministic Multi-Step Finite-State Machine (FSM)**: Comment/DM/Story Trigger → Optional Follow Gate → Multi-Turn Quick Replies → Email/Phone Capture → Conditional Branching → Webhook / WhatsApp Handoff |
| **4. Post, Reel & Story Targeting** | Manual `media_id` text input or `*` (all posts) | **Visual Media Picker** caching `GET /v26.0/<IG_ID>/media` (thumbnails, captions, Reel badges, live post search, per-post campaign metrics) |
| **5. Lead Attribution & Personalized Funnel** | Static URL pasted inside DM text; no click or conversion tracking | **Signed Trackable Short Links** (`https://<brand>/l/<lead_token>`) dynamically pre-filling personalized landing pages (`"Namaste <name>..."`), recording clicks, UTM parameters, and conversion events |
| **6. WhatsApp Cloud API Handoff** | None (Instagram DM only) | **Native WhatsApp Business Cloud API Integration**: pre-filled click-to-chat (`wa.me`) or web opt-in form reconciling `lead_id ↔ wa_phone`, firing instant approved WhatsApp Templates & Interactive Flows via the shared queue |
| **7. Queue, Rate Limits & Reliability** | Single-tenant `outbound_jobs` (`LIMIT 10`, `12/min`), 5-min `pg_cron` drain | Multi-tenant fair-scheduling queue (`SKIP LOCKED` per tenant), Dead-Letter Queue (DLQ) replay UI, token-expiry auto-refresh + preemptive alerts (`Code 190`), and dedicated worker option when scaling past Vercel Hobby |
| **8. Observability, Analytics & Alerts** | Manual dashboard refresh + raw SQL inspection of `net._http_response` | Real-time KPI dashboard (Comments Captured → DMs Delivered → Link CTR → WA Opt-ins → Conversions), automated failure alerts (WhatsApp/Email/Webhook) on `5xx`, `401`, or token expiry |

---

## 3. Phase 2 Target Architecture Blueprint: IG DM → Customizable Site → WhatsApp

### 3.1 End-to-End Funnel & Customization Flow

```text
+-------------------------------------------------------------------------------------+
| [STAGE 1] INSTAGRAM ENGAGEMENT (Comment / Story Reply / Inbound DM)                 |
|  Follower comments "LINK" / "GUIDE" / "BOOK" on a Post, Reel, or Ad                 |
+------------------------------------------+------------------------------------------+
                                           |
                                           v
+-------------------------------------------------------------------------------------+
| [STAGE 2] METAAUTO DETERMINISTIC FSM ENGINE (Next.js 15 + PostgreSQL 16)            |
|  1. Verify HMAC-SHA256 + Dedupe (webhook_events) + Dual-Key Self-Loop Guard         |
|  2. Upsert `leads` record (workspace_id, ig_user_id, ig_username, source_media_id)  |
|  3. Mint signed trackable short link: https://<custom-domain>/l/<lead_token>        |
|  4. Enqueue PRIVATE_REPLY + PUBLIC_COMMENT_REPLY into `outbound_jobs`               |
|  5. Multi-turn 24h DM FSM captures intent / quick-reply tap / optional phone/email  |
+------------------------------------------+------------------------------------------+
                                           | Follower taps personalized link in DM
                                           v
+-------------------------------------------------------------------------------------+
| [STAGE 3] CUSTOMIZABLE PERSONALIZED WEBSITE (/l/<lead_token> & Branded Site)        |
|  1. Resolves tenant via custom domain / subdomain (Cloudflare DNS -> Vercel)        |
|  2. Loads `brand_sites` JSON theme (colors, fonts, logo, bilingual EN/TE toggles,   |
|     ordered modular sections: Hero, Video/Reel Embed, Offer Cards, Social Proof)    |
|  3. Injects lead personalization (IG handle, source post context, campaign offer)   |
|  4. Logs `LINK_CLICKED` attribution event (`funnel_events`)                         |
|  5. Renders primary CTA:                                                            |
|     - Path A: Pre-filled WhatsApp Click-to-Chat (`wa.me/<num>?text=REF:<token>`)    |
|     - Path B: Verified Phone Opt-In Form (explicit WhatsApp consent checkbox)       |
+------------------------------------------+------------------------------------------+
                                           | Lead opens WhatsApp / submits opt-in
                                           v
+-------------------------------------------------------------------------------------+
| [STAGE 4] WHATSAPP CLOUD API HANDOFF & CLOSED-LOOP ATTRIBUTION                      |
|  1. POST /api/webhooks/whatsapp verifies Meta WA signature + matches `REF:<token>`  |
|  2. Links `leads.wa_phone` <-> `leads.ig_user_id` inside unified Lead CRM           |
|  3. Enqueues instant WhatsApp Cloud API response (Template / Interactive Buttons /  |
|     PDF Guide / Booking Link) onto the same crash-resilient `outbound_jobs` queue   |
|  4. Updates full funnel analytics: Comment -> DM -> Click -> WA Chat -> Conversion  |
+-------------------------------------------------------------------------------------+
```

### 3.2 Customizable Site & Theme Engine Design (Zero-Redeploy Customization)

To ensure the website is truly **production-level and customizable** for both your own brands and future agency clients, all public-facing pages (Main Marketing Site, Branded Link-in-Bio Hub, and Personalized Campaign Landing Pages `/l/[token]`) are driven by a versioned JSON schema stored in PostgreSQL and validated via Zod at write time:

1. **Theme Token Layer (`theme_config` JSONB):**
   * Brand identity: `brand_name`, `logo_url`, `favicon_url`, `tagline`
   * Visual tokens: `primary_color`, `accent_color`, `surface_bg`, `text_primary`, `border_radius`, `button_style` (enforcing WCAG AA contrast validation on save)
   * Typography presets: curated editorial & modern font pairings (e.g., serif display + clean sans-serif + regional script support)
   * Localization toggle: optional bilingual switcher (e.g., `EN | తెలుగు`) with per-field localized strings
2. **Modular Section Registry (`sections_config` JSONB):**
   * Ordered array of toggleable, reorderable blocks: `hero_banner`, `personalized_greeting`, `lead_magnet_card`, `whatsapp_cta_bar`, `offer_pricing_grid`, `video_reel_showcase`, `testimonials`, `faq_accordion`, `footer_compliance`
   * Every block supports live preview inside the dashboard before clicking **Publish Site Revision**.
3. **Custom Domain & Wildcard Subdomain Routing (Next.js Middleware):**
   * Incoming `Host` header maps automatically to `brand_sites.custom_domain` or `brand_sites.slug` (`<client>.yourdomain.com`), rewriting internally to `/sites/[siteId]/[...path]` without affecting `/api/*` or the admin app.

---

## 4. Target PostgreSQL `v2.0` Data Model Blueprint

Phase 2 preserves all 5 hardened Phase 1 tables (`tenants`, `automation_rules`, `webhook_events`, `conversations`, `outbound_jobs`) and extends the schema cleanly via incremental SQL migrations (`0002_*.sql` onward), with `ENABLE ROW LEVEL SECURITY` mandated on every new `public.*` table.

### 4.1 Core New Entities

| Table | Purpose | Key Columns & Constraints |
| :--- | :--- | :--- |
| `public.workspaces` | Top-level tenant/brand isolation boundary | `id`, `slug` (unique), `name`, `plan_tier`, `status`, `created_at` |
| `public.workspace_members` | RBAC user membership | `(workspace_id, user_id)` unique, `role` (`OWNER`, `ADMIN`, `EDITOR`) |
| `public.brand_sites` | Customizable public site & landing page CMS | `workspace_id`, `slug`, `custom_domain` (unique), `theme_config` (JSONB), `sections_config` (JSONB), `published_version`, `draft_config` (JSONB), `seo_meta` (JSONB) |
| `public.flows` | Multi-step automation campaigns (supersedes flat rules) | `workspace_id`, `tenant_id`, `name`, `trigger_type` (`COMMENT`, `DM_KEYWORD`, `STORY_REPLY`, `STORY_MENTION`), `media_scope` (`*` or array of `media_id`), `status` (`DRAFT`, `ACTIVE`, `PAUSED`) |
| `public.flow_nodes` & `public.flow_edges` | Deterministic FSM graph definitions | `flow_id`, `node_key`, `node_type` (`PRIVATE_REPLY`, `DM_TEXT`, `QUICK_REPLY`, `CAPTURE_INPUT`, `CONDITION`, `SEND_SHORT_LINK`, `WHATSAPP_HANDOFF`, `WEBHOOK`), `config` (JSONB), `next_node_key` |
| `public.leads` | Unified cross-channel contact CRM | `workspace_id`, `ig_user_id`, `ig_username`, `full_name`, `email`, `wa_phone`, `wa_opted_in_at`, `source_media_id`, `source_flow_id`, `tags` (TEXT[]), `stage` |
| `public.short_links` | Signed attribution links injected into DMs | `token` (unique, indexed), `workspace_id`, `lead_id`, `flow_id`, `site_id`, `destination_path`, `utm_params` (JSONB), `expires_at`, `click_count`, `first_clicked_at` |
| `public.funnel_events` | Append-only conversion & analytics ledger | `workspace_id`, `lead_id`, `flow_id`, `event_type` (`COMMENT_MATCHED`, `DM_SENT`, `QUICK_REPLY_TAPPED`, `LINK_CLICKED`, `FORM_SUBMITTED`, `WA_CONVERSATION_STARTED`, `CONVERTED`), `metadata` (JSONB), `created_at` |
| `public.whatsapp_channels` | Encrypted WhatsApp Business Cloud API credentials | `workspace_id`, `waba_id`, `phone_number_id`, `display_phone`, `encrypted_access_token`, `webhook_verify_token`, `status` |
| `public.media_cache` | Cached Instagram posts/reels for visual picker | `(tenant_id, media_id)` unique, `media_type`, `caption`, `thumbnail_url`, `permalink`, `posted_at`, `synced_at` |

### 4.2 Extensions to Existing Phase 1 Tables
* **`public.tenants`:** Add `workspace_id` FK, `token_expires_at`, `last_health_check_at`, `ig_profile_pic_url`.
* **`public.conversations`:** Add `active_flow_id`, `current_node_key`, `fsm_context` (JSONB) to persist multi-step DM state cleanly across messages.
* **`public.outbound_jobs`:** Add `workspace_id`, `channel` (`INSTAGRAM`, `WHATSAPP`), `priority` (`SMALLINT`), and `dead_lettered_at` so Instagram and WhatsApp outbound traffic share one proven, crash-resilient worker.

---

## 5. Phase 3 Agency & SaaS Readiness (Onboarding External Clients)

Once Phase 2 is live and validated on your own properties, four steps unlock unlimited external client accounts under official Meta compliance:

1. **Meta Business Verification:**
   * Verify your business entity inside **Meta Business Portfolio** (Business Info → Security Center → Business Verification) using official business registration documents and domain verification.
2. **Meta App Review (Advanced Access):**
   * Submit screencasts, privacy policy (`https://<domain>/privacy`), data deletion workflow (`https://<domain>/data-deletion`), and test credentials for:
     * `instagram_basic`
     * `instagram_manage_messages`
     * `instagram_manage_comments`
     * *(Optional for Phase 2/3 expansions)* `instagram_manage_insights`, `instagram_content_publish`
3. **Meta Tech Provider Onboarding:**
   * Complete the **Become a Tech Provider** workflow surfaced on your Meta App Dashboard so clients connect their own Instagram Professional accounts via a 60-second **Unified Login** popup without sharing passwords or being added to App Roles.
4. **Multi-Tenant Operational Isolation:**
   * Enforce per-tenant token-bucket rate caps (`<= 12 jobs/min` per connected IG account) so one viral client post never starves another client's outbound queue.
   * Store all client IG and WhatsApp tokens encrypted via `TOKEN_ENCRYPTION_KEY`, with automated 7-day pre-expiry notifications and one-click re-authentication banners.

---

## 6. Recommended Execution Roadmap (Building the Production Platform)

| Sprint | Focus Area | Concrete Deliverables | Pass Gate |
| :--- | :--- | :--- | :--- |
| **Sprint 0** *(15 min)* | **Phase 1 Lockup** | Private GitHub repo, rotated `META_ACCESS_TOKEN`, cleaned tester invites, backed-up secrets | Live comment test still delivers `SENT` post-rotation |
| **Sprint 1** | **Multi-Tenant Foundation & `v2.0` DDL** | Workspace Auth (replacing single Basic Auth), `0002_v2_schema.sql` with full RLS, unified Lead CRM schema, upgraded App Shell navigation | Zero cross-workspace data leakage under RLS red-team test |
| **Sprint 2** | **Customizable Site & Theme Engine** | Public marketing site, JSON Theme & Section Customizer with live preview, custom domain/subdomain host router, personalized `/l/[token]` landing pages | Theme/section edits publish live with zero Vercel redeploy; Lighthouse & WCAG AA pass |
| **Sprint 3** | **Visual Flow Builder & Media Picker** | Multi-step DM FSM engine (`flow_nodes`/`flow_edges`), visual IG Post/Reel Picker (`media_cache`), signed short-link generator, DLQ retry UI | End-to-end multi-step Comment → Quick Reply → Personalized Link flow verified live |
| **Sprint 4** | **WhatsApp Cloud API & Funnel Analytics** | `/api/webhooks/whatsapp`, `REF:<token>` attribution reconciler, WhatsApp template/interactive worker, closed-loop funnel dashboard & failure alerts | Real test journeys track cleanly from IG Comment → DM → Site Click → WA Reply |
| **Sprint 5** | **Agency / SaaS Launch (Phase 3)** | Business Verification, Meta App Review submission, Tech Provider onboarding, client self-serve onboarding wizard | External non-admin IG account connects via Unified Login and runs end-to-end |

---

## 7. Complete Phase 1 Documentation Index

| File | Document ID | Scope Covered |
| :--- | :--- | :--- |
| `01_architecture_policy_api.md` | `DOC-P1-01` | Meta Graph API `v26.0` Unified Login foundation, rate limits, viral queue math, security boundaries & ADRs |
| `02_codebase_audit_and_hardening.md` | `DOC-P1-02` | 8-gate pre-deploy red-team audit (`nabhilabs/METAAUTO` → `wtfearb/INSTAAUTO` `commit 375bbb0`) & middleware matrix |
| `03_infrastructure_env_database.md` | `DOC-P1-03` | Vercel Hobby, Supabase IPv4 Pooler (`:6543`), env registry, 5-table schema, RLS SQL & dry-run gate |
| `04_meta_app_wiring_and_live_publish.md` | `DOC-P1-04` | Unified Login redirect, webhook handshake, mobile toggle, `subscribed_apps`, `6/6 SENT` telemetry & Live Publish |
| `05_autonomous_cron_and_queue_safety_net.md` | `DOC-P1-05` | PowerShell endpoint check, Supabase Vault + `pg_cron` + `pg_net` 5-min scheduling, `200 OK` verification & runbook |
| `06_error_and_incident_postmortem.md` | `DOC-P1-06` | Complete 10-incident post-mortem registry (`INC-01`–`INC-10`) with root causes, patches & permanent guardrails |
| `07_production_readiness_phase2_bridge.md` | `DOC-P1-07` | Phase 1 security lockup, MVP-to-Production gap analysis, Phase 2 customizable site/WhatsApp blueprint & Sprint roadmap |
