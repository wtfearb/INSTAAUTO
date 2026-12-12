-- Multi-tenant Instagram Comment-to-DM & DM Automation Schema
-- Designed for PostgreSQL / Supabase with Serverless Vercel Workers

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Tenants (Connected Instagram Business / Creator Accounts)
CREATE TABLE IF NOT EXISTS tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ig_account_id TEXT NOT NULL UNIQUE,
  ig_username TEXT NOT NULL DEFAULT '',
  access_token_enc TEXT NOT NULL,
  token_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (token_status IN ('ACTIVE', 'EXPIRED', 'REVOKED')),
  token_expires_at TIMESTAMPTZ,
  rate_limit_per_min INTEGER NOT NULL DEFAULT 12 CHECK (rate_limit_per_min >= 1 AND rate_limit_per_min <= 60),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Automation Rules
CREATE TABLE IF NOT EXISTS automation_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  media_id TEXT,
  trigger_keyword TEXT NOT NULL,
  match_type TEXT NOT NULL DEFAULT 'CONTAINS' CHECK (match_type IN ('EXACT', 'CONTAINS', 'STARTS_WITH', 'REGEX', 'ANY')),
  dm_text TEXT NOT NULL,
  quick_reply_label TEXT,
  public_reply_variants JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_automation_rules_tenant_active
  ON automation_rules (tenant_id, is_active);

-- 3. Webhook Events (Idempotency & Audit Log)
CREATE TABLE IF NOT EXISTS webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id) ON DELETE SET NULL,
  event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_webhook_events_processed_at
  ON webhook_events (processed_at DESC);

-- 4. Conversations (24-hour messaging window & FSM state per IGSID)
CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  igsid TEXT NOT NULL,
  ig_username TEXT,
  fsm_state TEXT NOT NULL DEFAULT 'IDLE' CHECK (fsm_state IN ('IDLE', 'AWAITING_REPLY', 'LEAD_CAPTURED', 'WINDOW_CLOSED')),
  lead_token TEXT,
  window_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, igsid)
);

CREATE INDEX IF NOT EXISTS idx_conversations_tenant_igsid
  ON conversations (tenant_id, igsid);

-- 5. Outbound Jobs (Transactional Queue drained with FOR UPDATE SKIP LOCKED)
CREATE TABLE IF NOT EXISTS outbound_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id TEXT REFERENCES webhook_events(event_id) ON DELETE SET NULL,
  job_type TEXT NOT NULL CHECK (job_type IN ('PRIVATE_REPLY', 'DM_REPLY', 'PUBLIC_COMMENT_REPLY')),
  recipient_ref TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'DEAD_LETTER')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  scheduled_for TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_outbound_jobs_pending
  ON outbound_jobs (scheduled_for ASC, created_at ASC)
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_outbound_jobs_tenant_sent
  ON outbound_jobs (tenant_id, sent_at DESC)
  WHERE status = 'SENT';

CREATE INDEX IF NOT EXISTS idx_outbound_jobs_created_at
  ON outbound_jobs (created_at DESC);
