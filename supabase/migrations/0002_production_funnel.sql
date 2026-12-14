-- 0002: Production funnel (Phase 0 safety fixes + Phase 1 post/comment control + Phase 2 storefront)
-- Additive and idempotent: safe to run on the live Phase 1 database after a backup.

-- ---------------------------------------------------------------------------
-- Phase 0: safety fixes
-- ---------------------------------------------------------------------------

-- Deleting a tenant must also delete its raw webhook payloads (privacy / data deletion).
ALTER TABLE webhook_events DROP CONSTRAINT IF EXISTS webhook_events_tenant_id_fkey;
ALTER TABLE webhook_events
  ADD CONSTRAINT webhook_events_tenant_id_fkey
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE;

-- Jobs whose outcome is unknown (worker died mid-send) wait for a human instead of being resent.
ALTER TABLE outbound_jobs DROP CONSTRAINT IF EXISTS outbound_jobs_status_check;
ALTER TABLE outbound_jobs
  ADD CONSTRAINT outbound_jobs_status_check
  CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'DEAD_LETTER', 'NEEDS_REVIEW'));

-- Conversation remembers which campaign started it, so "YES" / button taps get the follow-up.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS last_rule_id UUID;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS last_link_token TEXT;

-- ---------------------------------------------------------------------------
-- Phase 1: campaigns per post, comment inbox, pace
-- ---------------------------------------------------------------------------

ALTER TABLE automation_rules ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT '';
ALTER TABLE automation_rules ADD COLUMN IF NOT EXISTS followup_text TEXT;
ALTER TABLE automation_rules ADD COLUMN IF NOT EXISTS product_id UUID;
ALTER TABLE automation_rules ADD COLUMN IF NOT EXISTS auto_send BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE automation_rules ADD COLUMN IF NOT EXISTS once_per_user BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE automation_rules ADD COLUMN IF NOT EXISTS max_per_hour INTEGER
  CHECK (max_per_hour IS NULL OR (max_per_hour >= 1 AND max_per_hour <= 750));
ALTER TABLE automation_rules ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ;
ALTER TABLE automation_rules ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ;

-- Account-wide pace and storefront settings (one row per tenant).
CREATE TABLE IF NOT EXISTS tenant_settings (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  paused BOOLEAN NOT NULL DEFAULT FALSE,
  pace_per_min INTEGER NOT NULL DEFAULT 10 CHECK (pace_per_min >= 1 AND pace_per_min <= 12),
  pace_per_hour INTEGER NOT NULL DEFAULT 600 CHECK (pace_per_hour >= 1 AND pace_per_hour <= 750),
  public_reply_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  store_name TEXT NOT NULL DEFAULT '',
  store_tagline TEXT NOT NULL DEFAULT '',
  logo_url TEXT,
  accent_color TEXT NOT NULL DEFAULT '#4f46e5',
  support_email TEXT,
  whatsapp_number TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Posts the admin chose to watch (and the polling cursor for each).
CREATE TABLE IF NOT EXISTS tracked_media (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  media_id TEXT NOT NULL,
  caption TEXT,
  permalink TEXT,
  thumbnail_url TEXT,
  media_type TEXT,
  posted_at TIMESTAMPTZ,
  is_selected BOOLEAN NOT NULL DEFAULT FALSE,
  last_comments_count INTEGER,
  last_polled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, media_id)
);

-- Every comment seen on a watched post, with what happened to it.
CREATE TABLE IF NOT EXISTS comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  comment_id TEXT NOT NULL,
  media_id TEXT,
  igsid TEXT,
  username TEXT,
  text TEXT NOT NULL DEFAULT '',
  commented_at TIMESTAMPTZ,
  source TEXT NOT NULL DEFAULT 'WEBHOOK' CHECK (source IN ('WEBHOOK', 'POLL')),
  status TEXT NOT NULL DEFAULT 'NEW'
    CHECK (status IN ('NEW', 'AWAITING_APPROVAL', 'QUEUED', 'SENT', 'SKIPPED', 'FAILED')),
  rule_id UUID,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, comment_id)
);

CREATE INDEX IF NOT EXISTS idx_comments_tenant_created ON comments (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_comments_tenant_status ON comments (tenant_id, status);

-- ---------------------------------------------------------------------------
-- Phase 2: hosted product, checkout and order pages, tracked links
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  image_url TEXT,
  price_paise INTEGER NOT NULL CHECK (price_paise >= 100),
  compare_at_paise INTEGER CHECK (compare_at_paise IS NULL OR compare_at_paise >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  delivery_type TEXT NOT NULL DEFAULT 'DIGITAL' CHECK (delivery_type IN ('DIGITAL', 'WHATSAPP', 'MANUAL')),
  delivery_url TEXT,
  delivery_note TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, slug)
);

ALTER TABLE automation_rules DROP CONSTRAINT IF EXISTS automation_rules_product_id_fkey;
ALTER TABLE automation_rules
  ADD CONSTRAINT automation_rules_product_id_fkey
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;

-- One short link per person per campaign; attributes clicks and orders back to the comment.
CREATE TABLE IF NOT EXISTS tracked_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  product_id UUID REFERENCES products(id) ON DELETE SET NULL,
  rule_id UUID REFERENCES automation_rules(id) ON DELETE SET NULL,
  comment_id TEXT,
  igsid TEXT,
  username TEXT,
  click_count INTEGER NOT NULL DEFAULT 0,
  first_clicked_at TIMESTAMPTZ,
  last_clicked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tracked_links_tenant_created ON tracked_links (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  public_id TEXT NOT NULL UNIQUE,
  access_key TEXT NOT NULL,
  product_id UUID REFERENCES products(id) ON DELETE SET NULL,
  product_title TEXT NOT NULL,
  link_token TEXT,
  buyer_name TEXT NOT NULL,
  buyer_email TEXT NOT NULL,
  buyer_phone TEXT NOT NULL,
  amount_paise INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  gateway TEXT NOT NULL CHECK (gateway IN ('razorpay', 'cashfree', 'stub')),
  gateway_order_id TEXT,
  gateway_payment_id TEXT,
  status TEXT NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED', 'PAID', 'FAILED', 'REFUNDED')),
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_gateway_order ON orders (gateway, gateway_order_id)
  WHERE gateway_order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_tenant_created ON orders (tenant_id, created_at DESC);

-- Append-only funnel log for the live dashboard.
CREATE TABLE IF NOT EXISTS funnel_events (
  id BIGSERIAL PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN (
    'COMMENT', 'DM_SENT', 'FOLLOWUP_SENT', 'LINK_CLICK', 'CHECKOUT_STARTED', 'PAID', 'PAYMENT_FAILED'
  )),
  rule_id UUID,
  product_id UUID,
  link_token TEXT,
  order_id UUID,
  amount_paise INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_funnel_events_tenant_created ON funnel_events (tenant_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Lock every table: the app connects as the table owner (bypasses RLS);
-- Supabase's public anon/authenticated API roles get nothing.
-- ---------------------------------------------------------------------------
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracked_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracked_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE funnel_events ENABLE ROW LEVEL SECURITY;
