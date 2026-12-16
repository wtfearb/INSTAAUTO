-- 0003: Instagram-only first (PRD D34, D35).
-- 1. Campaigns can send buyers to the seller's own website or WhatsApp instead of a product page.
-- 2. The client site: start requests, a 7-step setup tracker, and email-code sign-in.

ALTER TABLE automation_rules ADD COLUMN IF NOT EXISTS destination_url TEXT;
ALTER TABLE tracked_links ADD COLUMN IF NOT EXISTS destination_url TEXT;

CREATE TABLE IF NOT EXISTS clients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_name TEXT NOT NULL,
  contact_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  phone TEXT,
  instagram_handle TEXT NOT NULL,
  sells TEXT NOT NULL,
  busiest_post_comments INTEGER,
  destination TEXT,
  plan TEXT NOT NULL DEFAULT 'INSTAGRAM' CHECK (plan IN ('INSTAGRAM')),
  price_note TEXT,
  monthly_price_paise INTEGER CHECK (monthly_price_paise IS NULL OR monthly_price_paise >= 0),
  next_bill_on DATE,
  status TEXT NOT NULL DEFAULT 'REQUESTED'
    CHECK (status IN ('REQUESTED', 'ONBOARDING', 'LIVE', 'PAUSED', 'CLOSED')),
  tenant_id UUID REFERENCES tenants(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS client_setup_steps (
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  step SMALLINT NOT NULL CHECK (step BETWEEN 1 AND 7),
  status TEXT NOT NULL DEFAULT 'NOT_STARTED'
    CHECK (status IN ('NOT_STARTED', 'WAITING_ON_CLIENT', 'WAITING_ON_US', 'DONE')),
  note TEXT,
  due_on DATE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (client_id, step)
);

CREATE TABLE IF NOT EXISTS client_login_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_client_login_codes_client ON client_login_codes (client_id, created_at DESC);

CREATE TABLE IF NOT EXISTS client_sessions (
  token_hash TEXT PRIMARY KEY,
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Fixed-window counters for the public forms (start request, sign-in codes).
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  window_started_at TIMESTAMPTZ NOT NULL,
  hits INTEGER NOT NULL
);

-- Mail written by the "log" mailer, for local tests only. Production mail goes through a real provider.
CREATE TABLE IF NOT EXISTS email_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- Lock every new table like 0002 does: the app connects as the table owner
-- (bypasses RLS); Supabase's public anon/authenticated API roles get nothing.
-- Login codes and sessions must never be readable through Supabase's public API.
-- ---------------------------------------------------------------------------
ALTER TABLE clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_setup_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_login_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_outbox ENABLE ROW LEVEL SECURITY;
