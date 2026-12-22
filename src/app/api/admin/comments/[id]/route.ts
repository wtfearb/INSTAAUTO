import { after, NextRequest, NextResponse } from "next/server";
import { fail, readJson, requireTenant } from "@/lib/admin";
import { actOnComment, requireConnected, whyWaiting } from "@/lib/comment-actions";
import { InputError, uuidOrNull } from "@/lib/validate";
import { sendDueMessages, sendWindow } from "@/lib/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Approve or skip one comment: { action: "approve" | "skip", rule_id?: campaign to send } */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const deadline = sendWindow();
  try {
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;
    const { id } = await ctx.params;
    const commentId = uuidOrNull(id, "id");
    if (!commentId) throw new InputError("Unknown comment");
    const body = await readJson(req);
    const action = body.action;
    if (action !== "approve" && action !== "skip") throw new InputError("action must be approve or skip");
    const disconnected = action === "approve" ? requireConnected(tenant) : null;
    if (disconnected) return disconnected;
    const result = await actOnComment(tenant, commentId, action, uuidOrNull(body.rule_id, "rule_id"));
    if (!result.ok) {
      return NextResponse.json({ ok: false, error: result.error, status: result.status }, { status: 409 });
    }
    if (action === "approve") {
      after(async () => {
        try {
          await sendDueMessages(deadline);
        } catch (err) {
          console.error("after() sendDueMessages error:", err);
        }
      });
    }
    return NextResponse.json({ ok: true, status: result.status, waiting: action === "approve" ? await whyWaiting(tenant) : null });
  } catch (err) {
    return fail(err);
  }
}
