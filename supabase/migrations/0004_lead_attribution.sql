-- INSTAAUTO 0004: credit each start request to the DM link that brought the person in.
-- The tracked link leaves a 30-day cookie on our own site; the start form reads it.

ALTER TABLE clients ADD COLUMN IF NOT EXISTS source_link_token TEXT;

ALTER TABLE funnel_events DROP CONSTRAINT IF EXISTS funnel_events_kind_check;
ALTER TABLE funnel_events ADD CONSTRAINT funnel_events_kind_check CHECK (kind IN (
  'COMMENT', 'DM_SENT', 'FOLLOWUP_SENT', 'LINK_CLICK', 'LEAD', 'CHECKOUT_STARTED', 'PAID', 'PAYMENT_FAILED'
));
