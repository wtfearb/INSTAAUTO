import { NextRequest, NextResponse } from "next/server";
import { getPrimaryTenant } from "@/lib/tenant";
import { decryptToken } from "@/lib/crypto";
import { graphBase } from "@/lib/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * TEMPORARY Phase 0 test route (conversation DMs plan). Lives only on the phase0-dm-test branch,
 * answers only on Vercel preview deployments (which Vercel Authentication protects), never merged.
 * actions: inbox | comments&media=ID | send&comment=ID&kind=button|card|quick
 */
async function call(url: string, token: string, init: RequestInit = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* keep text */
  }
  return { status: res.status, body };
}

function messageFor(kind: string) {
  const site = "https://instaauto-sandy.vercel.app/";
  if (kind === "button") {
    return {
      attachment: {
        type: "template",
        payload: {
          template_type: "button",
          text: "Phase 0 test: a message with buttons. Tap Next step.",
          buttons: [
            { type: "web_url", url: site, title: "Open site" },
            { type: "postback", title: "Next step", payload: "P0_NEXT" },
          ],
        },
      },
    };
  }
  if (kind === "card") {
    return {
      attachment: {
        type: "template",
        payload: {
          template_type: "generic",
          elements: [
            {
              title: "Phase 0 test card",
              subtitle: "Image, title, subtitle and 2 buttons",
              image_url: "https://placehold.co/600x400/png",
              buttons: [
                { type: "web_url", url: site, title: "Open site" },
                { type: "postback", title: "Next step", payload: "P0_CARD_NEXT" },
              ],
            },
          ],
        },
      },
    };
  }
  if (kind === "carousel") {
    const card = (title: string, image: string) => ({
      title,
      subtitle: image.slice(0, 80),
      image_url: image,
      buttons: [{ type: "web_url", url: site, title: "Open site" }],
    });
    return {
      attachment: {
        type: "template",
        payload: {
          template_type: "generic",
          elements: [
            card("Card A: placehold .png", "https://placehold.co/600x400.png"),
            card("Card B: Wikimedia jpg", "https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg"),
          ],
        },
      },
    };
  }
  return {
    text: "Phase 0 test: quick replies. Tap one.",
    quick_replies: [
      { content_type: "text", title: "Prices", payload: "P0_QR_PRICES" },
      { content_type: "text", title: "Sizes", payload: "P0_QR_SIZES" },
    ],
  };
}

export async function GET(req: NextRequest) {
  if (process.env.VERCEL_ENV !== "preview") {
    return new NextResponse("Not found", { status: 404 });
  }
  const tenant = await getPrimaryTenant();
  if (!tenant) return NextResponse.json({ error: "no tenant" }, { status: 400 });
  const token = decryptToken(tenant.access_token_enc);
  const ig = tenant.ig_account_id;
  const base = graphBase();
  const action = req.nextUrl.searchParams.get("action") ?? "inbox";

  if (action === "inbox") {
    const fields = "participants,updated_time,messages.limit(6){message,from,created_time,attachments,is_unsupported}";
    const r = await call(`${base}/${ig}/conversations?platform=instagram&fields=${encodeURIComponent(fields)}&limit=5`, token);
    return NextResponse.json({ base, ...r });
  }
  if (action === "comments") {
    const media = req.nextUrl.searchParams.get("media") ?? "";
    const r = await call(`${base}/${encodeURIComponent(media)}/comments?fields=id,text,timestamp,username,from&limit=20`, token);
    return NextResponse.json(r);
  }
  if (action === "send") {
    const comment = req.nextUrl.searchParams.get("comment") ?? "";
    const kind = req.nextUrl.searchParams.get("kind") ?? "button";
    if (!/^\d+$/.test(comment)) return NextResponse.json({ error: "comment id needed" }, { status: 400 });
    const r = await call(`${base}/${ig}/messages`, token, {
      method: "POST",
      body: JSON.stringify({ recipient: { comment_id: comment }, message: messageFor(kind) }),
    });
    return NextResponse.json({ kind, ...r });
  }
  if (action === "dm") {
    const to = req.nextUrl.searchParams.get("to") ?? "";
    const kind = req.nextUrl.searchParams.get("kind") ?? "carousel";
    if (!/^\d+$/.test(to)) return NextResponse.json({ error: "recipient id needed" }, { status: 400 });
    const r = await call(`${base}/${ig}/messages`, token, {
      method: "POST",
      body: JSON.stringify({ recipient: { id: to }, message: messageFor(kind) }),
    });
    return NextResponse.json({ kind, ...r });
  }
  return NextResponse.json({ error: "unknown action" }, { status: 400 });
}
