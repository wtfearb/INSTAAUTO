-- INSTAAUTO 0006: conversation-style DMs.
-- A campaign can now hold a "flow": steps of messages (text with buttons or quick replies,
-- pictures, cards, carousels, pauses) joined by taps. Campaigns without a flow keep working
-- exactly as before (first DM text, optional quick reply, optional follow-up).
-- Additive only: two nullable columns, no data changed, no RLS change needed (existing tables).

ALTER TABLE automation_rules ADD COLUMN IF NOT EXISTS flow JSONB;

-- Which step each person last received, so a tap or a typed button label sends the right next step.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS last_step_id TEXT;
