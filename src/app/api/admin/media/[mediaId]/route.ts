import { NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { TrackedMediaRow } from "@/db/types";
import { fail, readJson, requireTenant } from "@/lib/admin";
import { bool, InputError } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Turn watching on or off for one post. Watched posts are read on every poll. */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ mediaId: string }> }) {
  try {
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;
    const { mediaId } = await ctx.params;
    if (!/^[A-Za-z0-9_]{1,64}$/.test(mediaId)) throw new InputError("Unknown post");
    const body = await readJson(req);
    const selected = bool(body.is_selected, "is_selected");
    if (selected === null) throw new InputError("is_selected is required");
    const res = await query<TrackedMediaRow>(
      `UPDATE tracked_media SET is_selected = $3, updated_at = NOW()
       WHERE tenant_id = $1 AND media_id = $2 RETURNING *`,
      [tenant.id, mediaId, selected]
    );
    if (res.rows.length === 0) {
      return NextResponse.json({ ok: false, error: "Post not found. Refresh the post list first." }, { status: 404 });
    }
    return NextResponse.json({ ok: true, media: res.rows[0] });
  } catch (err) {
    return fail(err);
  }
}
