/**
 * Local stand-in for Meta's Graph API, for tests only. Nothing here talks to Meta.
 * Run: npx tsx scripts/stubs/meta-stub.ts   (port META_STUB_PORT, default 4010)
 * Point the app at it with META_GRAPH_BASE=http://127.0.0.1:4010/v26.0
 *
 * Test controls:
 *   GET  /__sent            -> everything the app "sent"
 *   POST /__reset           -> clear sent log and fixtures
 *   POST /__media           -> body {media:[...], comments:{[mediaId]:[...]}}
 *   POST /__fail            -> body {mode:"rate"|"500"|"hang"|"none", times:n}
 */
import http from "node:http";

type Json = Record<string, unknown>;
const sent: Json[] = [];
let media: Json[] = [];
let comments: Record<string, Json[]> = {};
let failMode = "none";
let failTimes = 0;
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
    sent.length = 0; media = []; comments = {}; failMode = "none"; failTimes = 0; repliedComments.clear();
    return send(res, 200, { ok: true });
  }
  if (path === "/__media") {
    media = (body.media as Json[]) ?? [];
    comments = (body.comments as Record<string, Json[]>) ?? {};
    return send(res, 200, { ok: true });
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
  if (m) return send(res, 200, { data: [{ subscribed_fields: ["comments", "messages"] }] });
  if (path === "/refresh_access_token") {
    return send(res, 200, { access_token: "refreshed_token", expires_in: 5184000 });
  }
  return send(res, 404, { error: { message: `stub: no route ${req.method} ${path}`, code: 100 } });
});

const port = Number(process.env.META_STUB_PORT ?? "4010");
server.listen(port, "127.0.0.1", () => console.log(`meta-stub listening on ${port}`));
