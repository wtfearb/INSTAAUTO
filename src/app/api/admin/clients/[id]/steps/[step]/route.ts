import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import { fail, readJson } from "@/lib/admin";
import { InputError, str, uuidOrNull } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUSES = ["NOT_STARTED", "WAITING_ON_CLIENT", "WAITING_ON_US", "DONE"];

/** Moves one setup step along, with an optional note and target date the client sees. */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string; step: string }> }) {
  try {
    const p = await ctx.params;
    const id = uuidOrNull(p.id, "id");
    const step = Number(p.step);
    if (!id || !Number.isInteger(step) || step < 1 || step > 7) throw new InputError("Unknown step");
    const body = await readJson(req);
    const sets: string[] = [];
    const vals: unknown[] = [id, step];
    if ("status" in body) {
      const s = str(body.status, "status", { required: true })!;
      if (!STATUSES.includes(s)) throw new InputError("status is not valid");
      vals.push(s);
      sets.push(`status = $${vals.length}`);
    }
    if ("note" in body) {
      vals.push(str(body.note, "note", { max: 300 }));
      sets.push(`note = $${vals.length}`);
    }
    if ("due_on" in body) {
      const d = str(body.due_on, "due_on", { max: 10 });
      if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new InputError("due_on must be YYYY-MM-DD");
      vals.push(d);
      sets.push(`due_on = $${vals.length}`);
    }
    if (sets.length === 0) throw new InputError("Nothing to change");
    const res = await query(
      `UPDATE client_setup_steps SET ${sets.join(", ")}, updated_at = NOW()
       WHERE client_id = $1 AND step = $2 RETURNING *`,
      vals
    );
    if (res.rows.length === 0) return NextResponse.json({ ok: false, error: "Step not found" }, { status: 404 });
    // Moving a step along moves a new request into onboarding.
    await query(`UPDATE clients SET status = 'ONBOARDING', updated_at = NOW() WHERE id = $1 AND status = 'REQUESTED'`, [id]);
    return NextResponse.json({ ok: true, step: res.rows[0] });
  } catch (err) {
    return fail(err);
  }
}
