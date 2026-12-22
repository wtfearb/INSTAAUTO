---
paths:
  - "supabase/**"
  - "src/db/**"
---
# Database rules

- Connect through Supabase's IPv4 pooler (:6543) with `max: 5`, never the direct IPv6 :5432 host (INC-01).
- In `src/db/client.ts`, always cache the pool on `globalThis.__pgPool`; never gate it on NODE_ENV.
- New migrations take the next number (`0007_...sql`). Never edit one that has been applied.
- On the hosted project every migration has to run on both schemas: `public` (main site) and `client_01` (client copy).
- 0006 added `automation_rules.flow` (the conversation; null means a plain first DM) and
  `conversations.last_step_id` (the step each person last received).
- Every new `public.*` table gets `ENABLE ROW LEVEL SECURITY` in the same migration.
- Scheduler secrets live in Supabase Vault, not in SQL files.
- Try migrations on the local Postgres first, and ask the owner before applying to the hosted project.
