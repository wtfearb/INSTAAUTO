/**
 * Runs the real library and route code against a throwaway database on the local Postgres and a
 * pretend Meta inside the test. Each test file gets its own database, made from the migrations and
 * dropped at the end. It refuses to start on anything but this computer.
 * Import this file before any route: Next looks for AsyncLocalStorage as soon as it loads.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach } from "node:test";
import { Client } from "pg";
import type { Flow } from "@/lib/flow";
import type { TenantRow } from "@/db/types";

Object.assign(globalThis, { AsyncLocalStorage });

export const IG = "17841400000000000";
const SERVER = process.env.TEST_PG ?? "postgresql://postgres@127.0.0.1:54329";
if (!["127.0.0.1", "localhost"].includes(new URL(SERVER).hostname)) throw new Error("Tests only run on a local database");

export interface MetaCall { method: string; path: string; body: any }
type Reply = { status?: number; body?: unknown; cutOff?: boolean; delayMs?: number };

/** The pretend Meta: records what was sent, answers OK unless `answer` says otherwise. */
export const meta = {
  sent: [] as MetaCall[],
  answer: null as ((c: MetaCall) => Reply | undefined) | null,
  to(person: string) { return this.sent.filter((s) => s.body?.recipient?.id === person); },
  dms() { return this.sent.filter((s) => s.path.endsWith("/messages")); },
  publicReplies() { return this.sent.filter((s) => s.path.endsWith("/replies")); },
};
const server = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString();
  const call: MetaCall = { method: req.method!, path: req.url!.replace("/v26.0", ""), body: raw.startsWith("{") ? JSON.parse(raw) : raw || null };
  const r = meta.answer?.(call) ?? {};
  if (r.delayMs) await new Promise((d) => setTimeout(d, r.delayMs));
  if (call.method === "POST" && (r.status ?? 200) < 400) meta.sent.push(call);
  res.writeHead(r.status ?? 200, { "Content-Type": "application/json" });
  if (r.cutOff) return void res.write('{"id":');
  res.end(JSON.stringify(r.body ?? { id: "ok" }));
});

export let db: Client;
export let tenant: TenantRow;

export function useTestApp() {
  const name = `instaauto_it_${randomBytes(5).toString("hex")}`;
  const root = new Client({ connectionString: `${SERVER}/postgres` });

  before(async () => {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    Object.assign(process.env, {
      DATABASE_URL: `${SERVER}/${name}`, TOKEN_ENCRYPTION_KEY: "integration-test-key", CLIENT_AUTH_SECRET: "integration-test-client-secret-0001",
      META_GRAPH_BASE: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v26.0`, META_FETCH_TIMEOUT_MS: "400",
      PUBLIC_BASE_URL: "https://app.example", MAIL_MODE: "log", IG_ACCOUNT_ID: IG,
    });
    delete process.env.META_ACCESS_TOKEN;
    delete process.env.STORE_ENABLED;
    await root.connect();
    await root.query(`CREATE DATABASE ${name}`);
    db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    for (const f of readdirSync("supabase/migrations").filter((x) => x.endsWith(".sql")).sort()) {
      await db.query(readFileSync(`supabase/migrations/${f}`, "utf8"));
    }
  });

  beforeEach(async () => {
    meta.sent = [];
    meta.answer = null;
    later.length = 0;
    await db.query(`TRUNCATE tenants, clients, rate_limits, email_outbox, oauth_states RESTART IDENTITY CASCADE`);
    const { encryptToken } = await import("@/lib/crypto");
    tenant = (
      await db.query<TenantRow>(
        `INSERT INTO tenants (ig_account_id, ig_username, access_token_enc, token_status, rate_limit_per_min)
         VALUES ($1, 'my_shop', $2, 'ACTIVE', 12) RETURNING *`,
        [IG, encryptToken("test-token")]
      )
    ).rows[0]!;
  });

  after(async () => {
    server.closeAllConnections();
    server.close();
    await globalThis.__pgPool?.end();
    await db?.end();
    await root.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await root.end();
  });
}

export async function campaign(over: Record<string, unknown> = {}) {
  const r: Record<string, unknown> = {
    tenant_id: tenant.id, name: "Test", trigger_keyword: "link", match_type: "CONTAINS", dm_text: "Hi {name}!",
    public_reply_variants: "[]", auto_send: true, once_per_user: true, is_active: true, ...over,
  };
  for (const k of ["flow", "public_reply_variants"]) if (r[k] && typeof r[k] !== "string") r[k] = JSON.stringify(r[k]);
  const keys = Object.keys(r);
  return (await db.query(`INSERT INTO automation_rules (${keys.join(",")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(",")}) RETURNING *`, Object.values(r))).rows[0];
}

export async function comment(commentId: string, person: string, text = "link", over: Record<string, unknown> = {}) {
  const { ingestCommentEvent } = await import("@/lib/ingestion");
  return ingestCommentEvent({
    igAccountId: IG, commentId, mediaId: "post1", text, commenterIgsid: person, commenterUsername: `user_${person}`,
    commentedAt: new Date().toISOString(), eventType: "COMMENT", rawPayload: {}, ...over,
  });
}

/** A DM or tap as the webhook route passes it on. */
export async function dm(mid: string, person: string, text: string, payload: string | null = null, at = Date.now()) {
  const { ingestMessageEvent } = await import("@/lib/ingestion");
  return ingestMessageEvent({
    igAccountId: IG, messageId: mid, senderIgsid: person, text, isEcho: false, isQuickReply: Boolean(payload), quickReplyPayload: payload,
    rawPayload: { sender: { id: person }, recipient: { id: IG }, timestamp: at, message: { mid, text } },
  });
}

export async function send(limit = 10) {
  const { drainOutboundJobs } = await import("@/lib/worker");
  return drainOutboundJobs(limit);
}

/** Changes the shop's settings. */
export const setting = async (sql: string) => {
  await db.query(`INSERT INTO tenant_settings (tenant_id) VALUES ($1) ON CONFLICT DO NOTHING`, [tenant.id]);
  await db.query(`UPDATE tenant_settings SET ${sql}`);
};
/** Moves every stored time back, which is the same as that many minutes passing. */
export const pass = async (minutes: number) => {
  const back = `- interval '${minutes} minutes'`;
  await db.query(`UPDATE outbound_jobs SET scheduled_for = scheduled_for ${back}, created_at = created_at ${back}, sent_at = sent_at ${back}, updated_at = updated_at ${back}`);
  await db.query(`UPDATE website_orders SET created_at = created_at ${back}`);
  await db.query(`UPDATE tenant_settings SET hold_until = hold_until ${back}, limit_alert_at = limit_alert_at ${back}`);
};
/** Runs the sender until nothing more is ready now. */
export const sendAll = async () => { while ((await send()).claimed > 0); };

export const rows = async (sql: string, vals: unknown[] = []) => (await db.query(sql, vals)).rows;
export const jobs = () => rows(`SELECT * FROM outbound_jobs ORDER BY created_at, scheduled_for`);
export const commentRow = async (id: string) => (await rows(`SELECT * FROM comments WHERE comment_id = $1`, [id]))[0];

/** Two steps that both have a "Next" button, like many real conversations. */
export const NEXT_NEXT: Flow = {
  version: 1, start: "s1",
  steps: [
    { id: "s1", blocks: [{ type: "text", text: "One", buttons: [{ type: "step", title: "Next", next: "s2" }] }] },
    { id: "s2", blocks: [{ type: "text", text: "Two", buttons: [{ type: "step", title: "Next", next: "s3" }] }] },
    { id: "s3", blocks: [{ type: "text", text: "Three" }] },
  ],
};

/**
 * Calls a route the way Next does, so that work it leaves for after the answer is allowed. That work
 * runs when the test calls `finish`.
 */
export async function asRequest<T>(call: () => Promise<T>): Promise<T> {
  const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external");
  const store = { afterContext: { after: (task: unknown) => { later.push(task as () => Promise<void>); } } };
  return workAsyncStorage.run(store as never, call);
}
const later: Array<() => Promise<void>> = [];
export const finish = async () => { for (const task of later.splice(0)) await task(); };

/** Calls a route and reads its answer. `id` fills the address: /api/x/<id>, or { id, step } for two parts. */
export async function call(
  route: (req: any, ctx: any) => Promise<Response>, body?: unknown, id: string | Record<string, string> = "", query = "", headers: Record<string, string> = {}
): Promise<{ status: number; json: any; res: Response }> {
  const { NextRequest } = await import("next/server");
  const req = new NextRequest(`https://app.example/x${query}`, {
    method: body === undefined ? "GET" : "POST", headers: { "x-forwarded-for": "9.9.9.9", ...headers },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  const res = await asRequest(() => route(req, { params: Promise.resolve(typeof id === "string" ? { id } : id) }));
  const text = await res.text();
  return { status: res.status, json: text.startsWith("{") ? JSON.parse(text) : text, res };
}
/** An id that looks right but belongs to nothing. */
export const NOBODY = "6f1c1d8e-7a7b-4f0e-9a51-2f3b8f1b2c3d";
