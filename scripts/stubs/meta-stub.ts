/**
 * Local stand-in for Meta's Graph API, for tests only. Nothing here talks to Meta.
 * Run: npx tsx scripts/stubs/meta-stub.ts   (port META_STUB_PORT, default 4010)
 * Point the app at it with META_GRAPH_BASE=http://127.0.0.1:4010/v26.0
 *
 * Test controls:
 *   GET  /__sent            -> everything the app "sent"
 *   POST /__reset           -> clear sent log and fixtures
 *   POST /__media           -> body {media:[...], comments:{[mediaId]:[...]}}
 *   POST /__inbox           -> body {data:[chats], slowNested, failChats:[ids]}: the DM inbox. slowNested makes
 *                              listing chats together with their messages hang, as it does on a busy account
 *   POST /__reads           -> ids of the single chats the app opened since the last /__inbox
 *   POST /__subscribed      -> body {fields:[...]}: the notification fields the account is subscribed to
 *   POST /__fail            -> body {mode:"rate"|"500"|"hang"|"none", times:n}
 *   POST /emails            -> Resend stand-in (RESEND_API_BASE=http://127.0.0.1:4010)
 *   GET  /__mails           -> every email "sent" through it, with the idempotency key
 *   POST /__mailfail        -> body {times:n}: refuse the next n emails with 500
 */
import http from "node:http";

type Json = Record<string, unknown>;
const sent: Json[] = [];
let media: Json[] = [];
let comments: Record<string, Json[]> = {};
let inbox: Json[] = [];
let inboxSlowNested = false;
let inboxFailChats: string[] = [];
let inboxReads: string[] = [];
const ALL_FIELDS = ["comments", "messages"];
let subscribedFields: string[] = ALL_FIELDS;
let failMode = "none";
let failTimes = 0;
const mails: Json[] = [];
let mailFailTimes = 0;
const repliedComments = new Set<string>();

function send(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://stub");
  const path = url.pathname.replace(/^\/v[0-9.]+/, "");
  const raw = await readBody(req);
  const body = raw && raw.startsWith("{") ? (JSON.parse(raw) as Json) : {};

  if (path === "/__sent") return send(res, 200, { sent });
  if (path === "/__reset") {
    sent.length = 0; media = []; comments = {}; inbox = []; inboxSlowNested = false; inboxFailChats = []; inboxReads = []; subscribedFields = ALL_FIELDS; failMode = "none"; failTimes = 0; repliedComments.clear();
    mails.length = 0; mailFailTimes = 0;
    return send(res, 200, { ok: true });
  }
  if (path === "/__media") {
    media = (body.media as Json[]) ?? [];
    comments = (body.comments as Record<string, Json[]>) ?? {};
    return send(res, 200, { ok: true });
  }
  if (path === "/__inbox") {
    inbox = (body.data as Json[]) ?? [];
    inboxSlowNested = body.slowNested === true;
    inboxFailChats = (body.failChats as string[]) ?? [];
    inboxReads = [];
    return send(res, 200, { ok: true });
  }
  if (path === "/__reads") return send(res, 200, { reads: inboxReads });
  if (path === "/__subscribed") {
    subscribedFields = (body.fields as string[]) ?? ALL_FIELDS;
    return send(res, 200, { ok: true });
  }
  if (path === "/__mails") return send(res, 200, { mails });
  if (path === "/__mailfail") {
    mailFailTimes = Number(body.times ?? 1);
    return send(res, 200, { ok: true });
  }
  if (path === "/emails" && req.method === "POST") {
    if (mailFailTimes > 0) {
      mailFailTimes -= 1;
      return send(res, 500, { name: "internal_server_error", message: "stub refused" });
    }
    const auth = String(req.headers.authorization ?? "");
    if (!auth.startsWith("Bearer re_")) return send(res, 401, { name: "missing_api_key", message: "bad key" });
    const key = req.headers["idempotency-key"];
    const dup = key ? mails.find((m) => m.idempotencyKey === key) : undefined;
    if (dup) return send(res, 200, { id: dup.id });
    const id = `stub_mail_${mails.length + 1}`;
    mails.push({ id, idempotencyKey: key ?? null, ...body });
    return send(res, 200, { id });
  }
  if (path === "/__fail") {
    failMode = String(body.mode ?? "none");
    failTimes = Number(body.times ?? 1);
    return send(res, 200, { ok: true });
  }

  const isWrite = req.method === "POST" && (path.endsWith("/messages") || path.endsWith("/replies"));
  if (isWrite && failTimes > 0 && failMode !== "none") {
    failTimes -= 1;
    if (failMode === "rate") {
      return send(res, 400, { error: { message: "Application request limit reached", code: 4 } });
    }
    if (failMode === "500") {
      return send(res, 500, { error: { message: "An unexpected error has occurred", code: 2 } });
    }
    if (failMode === "hang") {
      sent.push({ path, body, note: "delivered-but-hung" });
      await new Promise((r) => setTimeout(r, 15_000));
      return send(res, 200, { ok: true });
    }
  }

  // POST /{ig}/messages
  let m = path.match(/^\/([^/]+)\/messages$/);
  if (m && req.method === "POST") {
    const recipient = (body.recipient ?? {}) as Json;
    if (recipient.comment_id) {
      const cid = String(recipient.comment_id);
      if (repliedComments.has(cid)) {
        return send(res, 400, {
          error: { message: "This comment already has a private reply", code: 10900 },
        });
      }
      repliedComments.add(cid);
    }
    sent.push({ kind: "message", account: m[1], body });
    return send(res, 200, { recipient_id: "igsid_x", message_id: `mid.${sent.length}` });
  }
  // POST /{comment}/replies
  m = path.match(/^\/([^/]+)\/replies$/);
  if (m && req.method === "POST") {
    sent.push({ kind: "public_reply", comment_id: m[1], body });
    return send(res, 200, { id: `reply_${sent.length}` });
  }
  // GET /{ig}/conversations (DM inbox)
  m = path.match(/^\/([^/]+)\/conversations$/);
  if (m && req.method === "GET") {
    const fields = url.searchParams.get("fields") ?? "id,updated_time";
    const nested = fields.includes("messages");
    if (nested && inboxSlowNested) await new Promise((r) => setTimeout(r, 15_000));
    const limit = Number(url.searchParams.get("limit") ?? "25");
    const data = inbox.slice(0, limit).map((c) => {
      const out: Json = { id: c.id };
      if (fields.includes("updated_time")) out.updated_time = c.updated_time;
      if (fields.includes("participants")) out.participants = c.participants;
      if (nested) out.messages = c.messages;
      return out;
    });
    return send(res, 200, { data });
  }
  // GET /{conversation}?fields=messages... (one chat)
  m = path.match(/^\/([^/]+)$/);
  const chat = m && req.method === "GET" ? inbox.find((c) => c.id === m![1]) : undefined;
  if (chat) {
    inboxReads.push(String(chat.id));
    if (inboxFailChats.includes(String(chat.id))) {
      return send(res, 500, { error: { message: "An unexpected error has occurred", code: 2 } });
    }
    return send(res, 200, { id: chat.id, messages: chat.messages });
  }
  // GET /{ig}/media
  m = path.match(/^\/([^/]+)\/media$/);
  if (m && req.method === "GET") {
    return send(res, 200, { data: media });
  }
  // GET /{media}/comments with paging (page size from ?limit, cursor ?after)
  m = path.match(/^\/([^/]+)\/comments$/);
  if (m && req.method === "GET") {
    const all = comments[m[1]!] ?? [];
    const limit = Number(url.searchParams.get("limit") ?? "50");
    const after = Number(url.searchParams.get("after") ?? "0");
    const page = all.slice(after, after + limit);
    const nextIdx = after + limit;
    const paging: Json = {};
    if (nextIdx < all.length) {
      const next = new URL(`http://${req.headers.host}${url.pathname}`);
      url.searchParams.forEach((v, k) => next.searchParams.set(k, v));
      next.searchParams.set("after", String(nextIdx));
      paging.next = next.toString();
    }
    return send(res, 200, { data: page, paging });
  }
  m = path.match(/^\/([^/]+)\/subscribed_apps$/);
  if (m) return send(res, 200, { data: subscribedFields.length ? [{ subscribed_fields: subscribedFields }] : [] });
  // Meta login (Facebook Login for Business): code exchange and the assigned Instagram account.
  if (path === "/oauth/access_token") {
    return send(res, 200, { access_token: "stub_user_token", expires_in: 5184000 });
  }
  if (path === "/me/assigned_instagram_accounts") {
    return send(res, 200, { data: [{ id: process.env.IG_ACCOUNT_ID ?? "17841400000000000", username: "stub_shop" }] });
  }
  if (path === "/refresh_access_token") {
    return send(res, 200, { access_token: "refreshed_token", expires_in: 5184000 });
  }
  return send(res, 404, { error: { message: `stub: no route ${req.method} ${path}`, code: 100 } });
});

const port = Number(process.env.META_STUB_PORT ?? "4010");
server.listen(port, "127.0.0.1", () => console.log(`meta-stub listening on ${port}`));
