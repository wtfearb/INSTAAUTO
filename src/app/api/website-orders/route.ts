import { after, NextRequest, NextResponse } from "next/server";
import { readJson } from "@/lib/admin";
import { timingSafeEqualStr } from "@/lib/crypto";
import { cleanToken } from "@/lib/store";
import { errorResponse, str } from "@/lib/validate";
import { orderSecret, recordWebsiteOrder } from "@/lib/website-orders";
import { sendDueSoon, sendWindow } from "@/lib/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The client's own website reports an order here, from its server: { token, order_id, items }.
 * `token` is the ?ia= code the visitor arrived with. The thank-you DM goes out straight away.
 */
export async function POST(req: NextRequest) {
  const deadline = sendWindow();
  const secret = orderSecret();
  if (!secret) return NextResponse.json({ ok: false, error: "ORDER_API_SECRET is not set" }, { status: 503 });
  const auth = req.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ") || !timingSafeEqualStr(auth.slice(7).trim(), secret)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  try {
    const b = await readJson(req);
    const orderNo = str(b.order_id, "order_id", { required: true, max: 60 })!;
    const items = str(b.items, "items", { max: 1000 });
    const token = cleanToken(str(b.token, "token"));
    const result = token ? await recordWebsiteOrder({ token, orderNo, items }) : null;
    if (!result) return NextResponse.json({ ok: false, error: "Unknown visitor code" }, { status: 404 });
    if (result === "queued") after(() => sendDueSoon(deadline));
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    const { status, body } = errorResponse(err);
    return NextResponse.json(body, { status });
  }
}
