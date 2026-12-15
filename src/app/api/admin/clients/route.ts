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
    const tenants = (await query<{ id: string; ig_username: string | null }>(`SELECT id, ig_username FROM tenants ORDER BY created_at`)).rows;
    return NextResponse.json({
      ok: true,
      clients: clients.map((c) => ({ ...c, steps: steps.filter((s) => s.client_id === c.id) })),
      tenants,
    });
  } catch (err) {
    return fail(err);
  }
}
