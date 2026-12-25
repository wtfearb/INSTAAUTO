-- INSTAAUTO 0008: a thank-you DM after an order on the client's own website, and one reminder when
-- the visitor didn't order. Run once in every client's area BEFORE the code that uses it goes live.

-- Empty means that message is off.
ALTER TABLE automation_rules ADD COLUMN IF NOT EXISTS order_text TEXT;
ALTER TABLE automation_rules ADD COLUMN IF NOT EXISTS reminder_text TEXT;
-- Minutes after the link was last opened. Under 24 hours, or Instagram refuses the DM.
ALTER TABLE automation_rules ADD COLUMN IF NOT EXISTS reminder_minutes INTEGER NOT NULL DEFAULT 60
  CHECK (reminder_minutes BETWEEN 1 AND 1380);

-- Orders the client's website told us about (POST /api/website-orders). No names or addresses.
CREATE TABLE IF NOT EXISTS website_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  link_token TEXT NOT NULL,
  igsid TEXT,
  order_no TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, link_token, order_no)
);
CREATE INDEX IF NOT EXISTS idx_website_orders_person ON website_orders (tenant_id, igsid, created_at DESC);
ALTER TABLE website_orders ENABLE ROW LEVEL SECURITY;
