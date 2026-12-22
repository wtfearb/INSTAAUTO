import { NextRequest, NextResponse } from "next/server";
import { allow, createStartRequest } from "@/lib/clients";
import { clientIp } from "@/lib/client-ip";
import { cleanToken } from "@/lib/store";
import { destination, email, errorResponse, InputError, int, str } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public start request (PRD G2). Same answer whether or not the email is already a client. */
export async function POST(req: NextRequest) {
  try {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    // Hidden field that people never fill; bots often do.
    if (typeof b.website_check === "string" && b.website_check.trim() !== "") {
      return NextResponse.json({ ok: true });
    }
    const handle = str(b.instagram_handle, "Instagram handle", { required: true, max: 40 })!.replace(/^@/, "");
    if (!/^[A-Za-z0-9._]{1,30}$/.test(handle)) throw new InputError("Instagram handle can only have letters, numbers, dots and underscores");
    const phone = str(b.phone, "Phone", { max: 20 });
    if (phone && !/^\+?[\d\s()-]{8,20}$/.test(phone)) throw new InputError("Phone doesn't look right");

    const request = {
      businessName: str(b.business_name, "Business name", { required: true, max: 80 })!,
      contactName: str(b.contact_name, "Your name", { required: true, max: 80 })!,
      email: email(b.email, "Email"),
      phone,
      instagramHandle: handle,
      sells: str(b.sells, "What you sell", { required: true, max: 200 })!,
      busiestPostComments: int(b.busiest_post_comments, "Comments on your busiest post", 0, 1_000_000),
      destination: destination(b.destination, "Where buyers should go"),
      sourceLinkToken: cleanToken(req.cookies.get("ia_link")?.value),
    };
    // After the checks above, so a typing mistake doesn't use up one of the tries.
    if (!(await allow(`start:${clientIp(req)}`, 5, 60 * 60))) {
      return NextResponse.json({ ok: false, error: "Too many requests from here. Please try again in an hour." }, { status: 429 });
    }
    await createStartRequest(request);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const { status, body } = errorResponse(err);
    if (status === 500) console.error("start request failed:", err);
    return NextResponse.json(status === 500 ? { ok: false, error: "Something went wrong. Please try again." } : body, { status });
  }
}
