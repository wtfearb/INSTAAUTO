/** Shared helpers for the local end-to-end tests (Meta and payments are stubbed). */
import crypto from "node:crypto";
import { Client } from "pg";

export const APP = process.env.E2E_APP ?? "http://127.0.0.1:3000";
export const STUB = process.env.E2E_META_STUB ?? "http://127.0.0.1:4010";
export const IG = process.env.IG_ACCOUNT_ID ?? "17841400000000000";
const SECRET = process.env.META_APP_SECRET ?? "test_app_secret";
const CRON = process.env.CRON_SECRET ?? "cron_secret_for_tests";
const ADMIN = process.env.ADMIN_PASSWORD ?? "admin_pw";

export const db = new Client({
  connectionString: process.env.DATABASE_URL ?? "postgresql://postgres@127.0.0.1:54329/instaauto",
});

let failures = 0;
let passes = 0;
export function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passes += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}`, detail ?? "");
  }
}
export function report(): number {
  console.log(`\n${passes} passed, ${failures} failed`);
  return failures;
}

export const adminHeaders = {
  Authorization: `Basic ${Buffer.from(`admin:${ADMIN}`).toString("base64")}`,
  "Content-Type": "application/json",
};

export async function admin(path: string, init: RequestInit = {}) {
  const res = await fetch(`${APP}${path}`, {
    ...init,
    headers: { ...adminHeaders, ...(init.headers ?? {}) },
    redirect: "manual",
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers };
}

export async function cron(path: string) {
  const res = await fetch(`${APP}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${CRON}` },
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

export async function webhook(payload: unknown) {
  const raw = JSON.stringify(payload);
  const sig = `sha256=${crypto.createHmac("sha256", SECRET).update(raw).digest("hex")}`;
  const res = await fetch(`${APP}/api/webhooks/instagram`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Hub-Signature-256": sig },
    body: raw,
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

export function commentEvent(commentId: string, text: string, from: { id: string; username: string }, mediaId = "media_1") {
  return {
    object: "instagram",
    entry: [{ id: IG, time: Date.now(), changes: [{ field: "comments", value: { id: commentId, text, from, media: { id: mediaId } } }] }],
  };
}

export function messageEvent(mid: string, sender: string, text: string, quickReplyPayload?: string) {
  return {
    object: "instagram",
    entry: [{
      id: IG,
      time: Date.now(),
      messaging: [{
        sender: { id: sender },
        recipient: { id: IG },
        timestamp: Date.now(),
        message: { mid, text, ...(quickReplyPayload ? { quick_reply: { payload: quickReplyPayload } } : {}) },
      }],
    }],
  };
}

export async function stub(path: string, body?: unknown) {
  const res = await fetch(`${STUB}${path}`, {
    method: body === undefined && path === "/__sent" ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return (await res.json()) as any;
}

export async function sentMessages(): Promise<any[]> {
  return (await stub("/__sent")).sent;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Drain the queue a few times (the worker sends at most 10 per call). */
export async function drain(times = 1) {
  let last: any = null;
  for (let i = 0; i < times; i += 1) {
    last = (await cron("/api/worker/drain")).json;
    // Sending can finish after the response; wait until nothing is mid-send.
    // Two quiet looks in a row: another sender may be just about to save that it took a job.
    for (let w = 0, quiet = 0; w < 75; w += 1) {
      const busy = await db.query(`SELECT 1 FROM outbound_jobs WHERE status = 'PROCESSING' LIMIT 1`);
      quiet = busy.rowCount === 0 ? quiet + 1 : 0;
      if (quiet === 2) break;
      await sleep(200);
    }
  }
  return last;
}

export async function resetDb() {
  await db.query(`TRUNCATE funnel_events, orders, website_orders, tracked_links, comments, tracked_media, outbound_jobs,
    conversations, webhook_events, automation_rules, products, tenant_settings RESTART IDENTITY CASCADE`);
  await stub("/__reset", {});
}
