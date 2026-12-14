# 04 — Meta App Wiring, Account Subscription & Live Publishing

| Metadata | Value |
| :--- | :--- |
| **Document ID** | `DOC-P1-04` |
| **Project** | MetaAuto — Instagram Comment-to-DM & DM Automation Engine |
| **Lifecycle Phase** | Phase 1 (Meta Platform Integration, Live Testing & Go-Live) |
| **Meta Developer App** | Vakratunda Automation (`App ID: 1505900924942089`) |
| **Business Portfolio** | Telugu Bhakti • Daily Devotion (`business_id: 1328854533639303`) |
| **Meta Business Suite Asset** | Vakratunda Mahakaya - Ganesha Bhakti (`asset_id: 1283287108206836`) |
| **Unified Login Config** | `Instagram API (Unified login)` (`config_id: 1710933550386209`) |
| **Connected Instagram Account** | `@vakratunda_.mahakaya` (`IG_ACCOUNT_ID: 17841435855127115`) |
| **Production App URL** | `https://instaauto-sandy.vercel.app` |
| **Live Publish Date** | December 13, 2026 |
| **Final Meta App Status** | **Published (Live)** · `0` Required Actions · `0%` Rate Limit · `0` Users Throttled |

---

## 1. Portal Navigation Distinction (Developer App vs. Business Suite)

All webhook, OAuth redirect, role, and publishing actions must be executed inside **Meta for Developers** (`developers.facebook.com/apps/`), **not** inside Meta Business Suite (`business.facebook.com`).

* **Navigation Path:**  
  `developers.facebook.com/apps/` → **Admin Apps** → **Vakratunda Automation (`1505900924942089`)** → Left Sidebar: **Use cases** → **Customize** *(Instagram business use case)* → **API setup with Unified login**.

---

## 2. Unified Login OAuth & Webhook Handshake Setup

### 2.1 Section 1 — Configure Your App (OAuth Redirect URL)

| Setting | Configured Production Value | Verification Status |
| :--- | :--- | :--- |
| **Configuration** | `Instagram API (Unified login)` (`1710933550386209`) | Verified active |
| **Registered Redirect URL** | `https://instaauto-sandy.vercel.app/api/auth/meta/callback` | Green checkmark: **`Redirect URL saved.`** |
| **Generated Login URL** | Includes `redirect_uri=https%3A%2F%2Finstaauto-sandy.vercel.app%2Fapi%2Fauth%2Fmeta%2Fcallback` | Verified parity with Vercel `PUBLIC_BASE_URL` |

* **Meta UI Note (Avoid Duplicate Registration):** Even after the primary URL is saved and selected in the `Select the registered URL...` dropdown, Meta keeps the `Register a new redirect URL` (`https://yourdomain.com/auth/aut...`) input visible and blank below it so developers can add secondary redirect URLs later. Once **`Redirect URL saved.`** appears with a green checkmark, do **not** re-enter the same URL.

---

### 2.2 Section 3 — Configure Webhooks (Handshake & Field Subscriptions)

| Setting | Configured Production Value | Verification Status |
| :--- | :--- | :--- |
| **Callback URL** | `https://instaauto-sandy.vercel.app/api/webhooks/instagram` | Verified & saved (Section 3 green checkmark) |
| **Verify Token** | Exact `WEBHOOK_VERIFY_TOKEN` stored in Vercel Production & `.env.local` | Passed `GET` `hub.challenge` handshake (`200 OK`) |
| **Subscribed Fields** | `comments` (**ON**), `messages` (**ON**) | Both toggled ON and tested |

#### Why Meta's Built-In "Test" Button Leaves `Webhook Events` at `(0)`
Clicking **Test** next to `comments` and `messages` inside Meta Section 3 confirmed both deliveries returned **`HTTP 200 OK`** from `https://instaauto-sandy.vercel.app/api/webhooks/instagram`. However, `Webhook Events` on the MetaAuto dashboard remained `(0)` by design:
* Meta's built-in Test dialog sends **synthetic placeholder account IDs** (`232323232`, `23245`, `"0"`) rather than `@vakratunda_.mahakaya`'s real ID (`17841435855127115`).
* MetaAuto's ingestion pipeline scopes persistence strictly to registered rows in `public.tenants`. Unknown dummy IDs are acknowledged with `200 OK` (preventing Meta retry loops) and discarded cleanly so fake test payloads never pollute production audit tables.
* **Takeaway:** Meta's **Test** button validates TLS reachability, `X-Hub-Signature-256` HMAC verification, and `200 OK` response handling—not database persistence. Database persistence is verified via real account events (Section 4).

---

## 3. Mandatory Account-Level Prerequisites (Mobile Toggle & `subscribed_apps`)

Skipping either of the two prerequisites below causes Meta to silently drop live events even when Section 3 shows a green checkmark.

### 3.1 Instagram Mobile App Connected Tools Toggle
Executed on the mobile device signed into `@vakratunda_.mahakaya`:
1. Open Instagram Mobile App → **Settings**
2. Navigate to **Messages and story replies → Message controls → Connected tools**
3. Toggle **Allow access to messages → ON**

### 3.2 Graph API `v26.0` Account Webhook Subscription
Subscribed Instagram Account `17841435855127115` to Meta App `1505900924942089` for `comments` and `messages` via Windows PowerShell from `C:\Users\mahip\OneDrive\Desktop\METAAUTO` using process-scoped `.env.local` loading:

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

# 1. Subscribe @vakratunda_.mahakaya to live comments & messages webhooks
Invoke-RestMethod -Method Post `
  -Uri "[https://graph.facebook.com/v26.0/17841435855127115/subscribed_apps?subscribed_fields=comments,messages](https://graph.facebook.com/v26.0/17841435855127115/subscribed_apps?subscribed_fields=comments,messages)" `
  -Headers @{ Authorization = "Bearer $env:META_ACCESS_TOKEN" }

# 2. Verify active subscription fields
Invoke-RestMethod -Method Get `
  -Uri "[https://graph.facebook.com/v26.0/17841435855127115/subscribed_apps](https://graph.facebook.com/v26.0/17841435855127115/subscribed_apps)" `
  -Headers @{ Authorization = "Bearer $env:META_ACCESS_TOKEN" } | ConvertTo-Json -Depth 5
```

#### Verified Terminal Output
**Step 1 (`POST /subscribed_apps`):**
```text
success
-------
   True
```

**Step 2 (`GET /subscribed_apps`):**
```json
{
  "data": [
    {
      "app_id": "1505900924942089",
      "subscribed_fields": [
        "comments",
        "messages"
      ]
    }
  ]
}
```

> **Operational Security Incident Logged (see Document 06 — `INC-07`):** An initial PowerShell run failed during a brief local DNS outage (`The remote name could not be resolved: 'graph.facebook.com'`) while a raw `EAA...` token had been pasted inline. All subsequent commands switched strictly to process-scoped `$env:META_ACCESS_TOKEN` loading, and token rotation was queued in the Phase 1 lockup checklist (Document 07).

---

## 4. End-to-End Live Verification (Development Mode & Live Mode)

### 4.1 App Roles Setup (Required During Development Mode)
While `Vakratunda Automation` was in **In development** mode, Meta restricted live webhook emission to accounts explicitly listed under **Meta for Developers → App roles → Roles**:

| Account / Entity | Assigned Role | Purpose |
| :--- | :--- | :--- |
| `Telugu Bhakti Daily Devotion` | Administrator | App owner & developer control |
| `vakratunda_.mahakaya` | Instagram Tester (Accepted) | Primary target automation account |
| Secondary personal IG accounts (`pavankumarkunukuntla_`, `pavankumarkunukuntla`) | Instagram Tester (Invited) | Two-account live comment & DM sender verification |

**Tester Invite Acceptance Flow (Second Account):**
1. Sign into the second Instagram account on **Instagram Web** (`instagram.com`).
2. Open **Settings → Website permissions → Apps and websites → Tester Invites**.
3. Click **Accept** on the `Vakratunda Automation` invite.

### 4.2 First Live Comment-to-DM Pass Gate (`18199074502403364`)
1. From the secondary account, commented **`LINK`** on a post on `@vakratunda_.mahakaya`.
2. Clicked **Refresh** on `https://instaauto-sandy.vercel.app/`.
3. **Observed End-to-End Result:**
   * **Webhook Events:** Incremented from `0` → **`1`** (real comment ID `18199074502403364` persisted).
   * **Outbound Jobs:** Created and immediately delivered **`2/2 SENT`** on Attempt `1` with zero errors (`PRIVATE_REPLY` DM + `PUBLIC_COMMENT_REPLY`).
   * **Recipient Inbox:** Received `"Hey! Here is your link. Reply YES if you want the full details."` with Quick Reply button **`Send Guide`**, plus public reply `"Check your inbox!"` on the post.
   * **Inbound DM Follow-Up Check:** Tapping/replying from the tester DM inbox incremented **Webhook Events** from `1` → **`2`**, confirming inbound `messages` webhook delivery and `WINDOW_24H_OPEN` handling.

### 4.3 Cumulative Phase 1 Live Telemetry (Tester + Regular Public Followers)
After publishing the app to Live and activating the 5-minute autonomous polling fallback (Document 05), end-to-end production validation across multiple commenters recorded **5 Webhook Events** and **6/6 `SENT` Outbound Jobs** (100% first-attempt delivery rate, zero Meta API errors):

| Comment ID (`recipient_ref`) | Job Type | Delivery Status | Attempts | Last Error |
| :--- | :--- | :--- | :---: | :--- |
| `18199074502403364` | `PRIVATE_REPLY` | **`SENT`** | `1` | `—` |
| `18199074502403364` | `PUBLIC_COMMENT_REPLY` | **`SENT`** | `1` | `—` |
| `17941751790411959` | `PRIVATE_REPLY` | **`SENT`** | `1` | `—` |
| `17941751790411959` | `PUBLIC_COMMENT_REPLY` | **`SENT`** | `1` | `—` |
| `18047930723840071` | `PRIVATE_REPLY` | **`SENT`** | `1` | `—` |
| `18047930723840071` | `PUBLIC_COMMENT_REPLY` | **`SENT`** | `1` | `—` |

---

## 5. Compliance Settings & Switching Meta App to Published (Live)

### 5.1 App Settings → Basic Configuration
Before Meta unlocks the **Publish** action, compliance metadata must be populated and saved under **App settings → Basic**:

| Basic Settings Field | Production Value Configured | Requirement Notes |
| :--- | :--- | :--- |
| **App domains** | `instaauto-sandy.vercel.app` | Bare domain tag only (no `https://` protocol or trailing slash) |
| **Privacy policy URL** | `https://instaauto-sandy.vercel.app/privacy` | Must return HTTP `200 OK` publicly (bypassed in `src/middleware.ts`) |
| **User data deletion** | `Data deletion instructions URL` → `https://instaauto-sandy.vercel.app/data-deletion` | Must return HTTP `200 OK` publicly (bypassed in `src/middleware.ts`) |
| **Contact email** | `telugubhaktidailydevotion@gmail.com` | Verified developer contact |
| **Category** | Selected (*Business and Pages* / *Messaging*) | **Required to unblock Publish** (initially empty; fixed before saving) |
| **App icon** | Optional unless prompted during Publish | Square `1024×1024` PNG/JPG recommended for Phase 3 branding |
| **Terms of Service / DPO** | Left blank | Not required for Phase 1 single-account Live mode |

### 5.2 Publishing & Post-Publish Health Verification
1. Saved **App settings → Basic** with zero URL or domain validation errors.
2. Opened **Publish** in the Meta App Dashboard left sidebar and switched **Vakratunda Automation** from `Unpublished / In development` to **`Published` (Live)**.

#### Verified Post-Publish Dashboard Snapshot (December 13, 2026)

| Dashboard Metric | Observed Value | Interpretation |
| :--- | :--- | :--- |
| **App Publish Status** | **`Published`** | Live mode active for `@vakratunda_.mahakaya` |
| **Required Actions** | **`0`** | Zero pending compliance or security remediations |
| **Application Rate Limit** | **`0%`** (`100% Remaining`) | Healthy API quota headroom |
| **Users Throttled** | **`0`** | Zero anti-spam or rate-limit penalties |
| **Become a Tech Provider Card** | Deferred | Not required for Phase 1; reserved for Phase 3 external client onboarding |

### 5.3 Alert Inbox Verification (`Inbox (1)`)
Immediately after publishing, the single unread notification in **Alert Inbox** was inspected to rule out any hidden webhook or policy restriction:
* **Alert Title:** `App Mode Change`
* **Alert Message:** *"Vakratunda Automation was switched to live mode on 13 Dec, 2026."*
* **Action Required:** None (`0` warnings, `0` policy flags).

---

## 6. Stage Completion Snapshot (End of Module 04)

| Verification Checkpoint | Expected Outcome | Observed Result |
| :--- | :--- | :--- |
| Unified Login Redirect URL | `https://instaauto-sandy.vercel.app/api/auth/meta/callback` saved | **PASS** (Green checkmark) |
| Webhook Callback & Verify Token | `https://instaauto-sandy.vercel.app/api/webhooks/instagram` verified | **PASS** (Green checkmark) |
| Webhook Field Subscriptions | `comments` + `messages` ON; test pings return `200 OK` | **PASS** |
| Mobile Connected Tools Access | `Allow access to messages` ON for `@vakratunda_.mahakaya` | **PASS** |
| Account-Level `subscribed_apps` | `POST` returns `True`; `GET` lists `comments`, `messages` | **PASS** |
| End-to-End Live Delivery | Real comments trigger `PRIVATE_REPLY` + `PUBLIC_COMMENT_REPLY` | **PASS** (`6/6 SENT`, Attempt `1`) |
| Meta Basic Compliance & Publish | Compliance URLs + Category saved; App status `Published` | **PASS** (`0` Required actions) |
| Alert Inbox Audit | Zero warnings or policy flags | **PASS** (Mode-change notice only) |
