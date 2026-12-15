import { NextResponse } from "next/server";
import { query } from "@/db/client";
import { fail } from "@/lib/admin";
import type { ClientRow, StepRow } from "@/lib/clients";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Every client with their seven steps, newest first. */
export async function GET() {
  try {
    const clients = (await query<ClientRow>(`SELECT * FROM clients ORDER BY created_at DESC LIMIT 200`)).rows;
    const steps = clients.length
      ? (
          await query<StepRow>(
            `SELECT * FROM client_setup_steps WHERE client_id = ANY($1::uuid[]) ORDER BY client_id, step`,
            [clients.map((c) => c.id)]
          )
        ).rows
      : [];
    const tokens = clients.map((c) => c.source_link_token).filter((t): t is string => Boolean(t));
    const sources = tokens.length
      ? (
          await query<{ token: string; username: string | null; comment_id: string | null; rule_name: string | null; media_id: string | null }>(
            `SELECT l.token, l.username, l.comment_id, COALESCE(NULLIF(r.name, ''), r.trigger_keyword) AS rule_name, r.media_id
             FROM tracked_links l LEFT JOIN automation_rules r ON r.id = l.rule_id
             WHERE l.token = ANY($1::text[])`,
            [tokens]
          )
        ).rows
      : [];
    const tenants = (await query<{ id: string; ig_username: string | null }>(`SELECT id, ig_username FROM tenants ORDER BY created_at`)).rows;
    return NextResponse.json({
      ok: true,
      clients: clients.map((c) => {
        const { source_link_token, ...rest } = c;
        const s = sources.find((x) => x.token === source_link_token);
        return {
          ...rest,
          source: s ? { username: s.username, rule_name: s.rule_name, media_id: s.media_id } : null,
          steps: steps.filter((st) => st.client_id === c.id),
        };
      }),
      tenants,
    });
  } catch (err) {
    return fail(err);
  }
}
