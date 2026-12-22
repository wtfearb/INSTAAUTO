-- INSTAAUTO 0007: a slower hourly limit, holds, limit alerts and the ready-made phrase list.
-- Run once in every client's area BEFORE the code that uses it goes live. No new tables, so no
-- RLS change.

-- The hourly limit now counts only first DMs to comments. 600 was the old default; a number the
-- owner picked stays as it is.
ALTER TABLE tenant_settings ALTER COLUMN pace_per_hour SET DEFAULT 90;
UPDATE tenant_settings SET pace_per_hour = 90, updated_at = NOW() WHERE pace_per_hour = 600;

-- When Instagram pushes back, sending waits until hold_until. hold_count is how many times in a
-- row; 0 means no hold. ALL stops everything, COMMENT_DMS only the first DMs to comments.
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS hold_until TIMESTAMPTZ;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS hold_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS hold_kind TEXT NOT NULL DEFAULT 'ALL'
  CHECK (hold_kind IN ('ALL', 'COMMENT_DMS'));
-- When the owner was last emailed that DMs are waiting.
ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS limit_alert_at TIMESTAMPTZ;

-- Off for campaigns that exist today; the admin page switches it on for new ones.
ALTER TABLE automation_rules ADD COLUMN IF NOT EXISTS match_phrases BOOLEAN NOT NULL DEFAULT FALSE;

-- A public reply looks up the DM to the same comment, many times over while DMs wait.
CREATE INDEX IF NOT EXISTS idx_outbound_jobs_recipient ON outbound_jobs (tenant_id, recipient_ref);
