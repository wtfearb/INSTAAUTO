import crypto from "node:crypto";
import type { PoolClient } from "pg";
import { query, withTransaction } from "@/db/client";
import { env, publicBaseUrl, supportWhatsapp } from "@/lib/config";
import { hmacHex, timingSafeEqualStr } from "@/lib/crypto";
import { logFunnelEvent } from "@/lib/funnel";
import { sendMail } from "@/lib/mailer";

/** The client site (PRD section "The client site: steps, price and progress", G1 to G6). */

export * from "@/lib/client-steps";
import type { ClientStatus, StepStatus } from "@/lib/client-steps";


export interface ClientRow {
  id: string;
  business_name: string;
  contact_name: string;
  email: string;
  phone: string | null;
  instagram_handle: string;
  sells: string;
  busiest_post_comments: number | null;
  destination: string | null;
  plan: "INSTAGRAM";
  price_note: string | null;
  monthly_price_paise: number | null;
  next_bill_on: string | null;
  status: ClientStatus;
  tenant_id: string | null;
  source_link_token: string | null;
  created_at: string;
  updated_at: string;
}

export interface StepRow {
  client_id: string;
  step: number;
  status: StepStatus;
  note: string | null;
  due_on: string | null;
  updated_at: string;
}

const CODE_TTL_MS = 10 * 60 * 1000;
const CODE_MAX_ATTEMPTS = 5;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_COOKIE = "ia_client";

function authSecret(): string {
  const s = env("CLIENT_AUTH_SECRET");
  if (s && s.length >= 32) return s;
  if (process.env.NODE_ENV === "production") {
    throw new Error("CLIENT_AUTH_SECRET must be set (32 characters or more)");
  }
  return "dev-only-client-auth-secret-not-for-production";
}

function sha256(s: string): string {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}

/**
 * Fixed-window rate limit. Returns true when the call is allowed. Used on the public forms so
 * nobody can flood a client's inbox with codes or fill the database with requests.
 */
export async function allow(key: string, max: number, windowSeconds: number): Promise<boolean> {
  const res = await query<{ hits: number }>(
    `INSERT INTO rate_limits (key, window_started_at, hits) VALUES ($1, NOW(), 1)
     ON CONFLICT (key) DO UPDATE SET
       hits = CASE WHEN rate_limits.window_started_at < NOW() - make_interval(secs => $2::int)
                   THEN 1 ELSE rate_limits.hits + 1 END,
       window_started_at = CASE WHEN rate_limits.window_started_at < NOW() - make_interval(secs => $2::int)
                   THEN NOW() ELSE rate_limits.window_started_at END
     RETURNING hits`,
    [key, windowSeconds]
  );
  return (res.rows[0]?.hits ?? 0) <= max;
}

export interface StartRequest {
  businessName: string;
  contactName: string;
  email: string;
  phone: string | null;
  instagramHandle: string;
  sells: string;
  busiestPostComments: number | null;
  destination: string | null;
  /** Token of the DM link that brought them, from the link cookie; checked against tracked_links. */
  sourceLinkToken?: string | null;
}

/**
 * Saves a start request and its seven steps. A second request from the same email changes
 * nothing and looks the same to the sender, so the form never reveals who is a client.
 */
export async function createStartRequest(r: StartRequest): Promise<{ created: boolean }> {
  const createdId = await withTransaction(async (db: PoolClient): Promise<string | null> => {
    const ins = await db.query<{ id: string }>(
      `INSERT INTO clients (business_name, contact_name, email, phone, instagram_handle, sells,
         busiest_post_comments, destination, price_note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (email) DO NOTHING
       RETURNING id`,
      [
        r.businessName,
        r.contactName,
        r.email,
        r.phone,
        r.instagramHandle,
        r.sells,
        r.busiestPostComments,
        r.destination,
        "Price agreed on our first call",
      ]
    );
    const id = ins.rows[0]?.id;
    if (!id) return null;
    if (r.sourceLinkToken) {
      const link = await db.query<{ tenant_id: string; rule_id: string | null; token: string }>(
        `SELECT tenant_id, rule_id, token FROM tracked_links WHERE token = $1`,
        [r.sourceLinkToken]
      );
      const l = link.rows[0];
      if (l) {
        await db.query(`UPDATE clients SET source_link_token = $2 WHERE id = $1`, [id, l.token]);
        await logFunnelEvent({ tenantId: l.tenant_id, kind: "LEAD", ruleId: l.rule_id, linkToken: l.token }, db);
      }
    }
    await db.query(
      `INSERT INTO client_setup_steps (client_id, step, status)
       SELECT $1, s, CASE WHEN s = 1 THEN 'WAITING_ON_US' ELSE 'NOT_STARTED' END
       FROM generate_series(1, 7) AS s`,
      [id]
    );
    return id;
  });
  const created = createdId !== null;

  if (createdId) {
    await notifyStartRequest(createdId, r);
  }
  return { created };
}

/**
 * Emails after a start request: an alert to you (OWNER_EMAIL) and a confirmation with the next step
 * to the person who asked. A failed email is logged and never undoes or hides the saved request.
 */
async function notifyStartRequest(clientId: string, r: StartRequest): Promise<void> {
  const owner = env("OWNER_EMAIL");
  const base = publicBaseUrl();
  const wa = supportWhatsapp();
  const source = (
    await query<{ username: string | null; rule_name: string | null }>(
      `SELECT l.username, COALESCE(NULLIF(ru.name, ''), ru.trigger_keyword) AS rule_name
       FROM clients c JOIN tracked_links l ON l.token = c.source_link_token
       LEFT JOIN automation_rules ru ON ru.id = l.rule_id
       WHERE c.id = $1`,
      [clientId]
    )
  ).rows[0];

  if (owner) {
    await sendMail({
      to: owner,
      replyTo: r.email,
      idempotencyKey: `start-owner/${clientId}`,
      subject: `New INSTAAUTO request: ${r.businessName} (@${r.instagramHandle})`,
      text: [
        `${r.contactName} from ${r.businessName} (@${r.instagramHandle}) asked to get started.`,
        "",
        `Sells: ${r.sells}`,
        `Busiest post: ${r.busiestPostComments ?? "not given"} comments`,
        `Buyers should go to: ${r.destination ?? "not given"}`,
        `Email: ${r.email}${r.phone ? `, phone or WhatsApp ${r.phone}` : ""}`,
        `Came from: ${source ? `an Instagram DM${source.username ? ` to @${source.username}` : ""}${source.rule_name ? `, campaign ${source.rule_name}` : ""}` : "the website directly"}`,
        "",
        "Reply to this email to answer them. Open Clients in the admin to move their setup steps along:",
        `${base}/admin#clients`,
      ].join("\n"),
    }).catch((err) => console.error("owner alert mail failed:", err));
  } else {
    console.error("OWNER_EMAIL is not set, so nobody was told about a new start request");
  }

  await sendMail({
    to: r.email,
    ...(owner ? { replyTo: owner } : {}),
    idempotencyKey: `start-confirm/${clientId}`,
    subject: "We got your INSTAAUTO request",
    text: [
      `Hi ${r.contactName},`,
      "",
      `Thanks for asking about INSTAAUTO for ${r.businessName}. We'll reply within one working day to set up a short call.`,
      "",
      "What happens next:",
      "1. We agree your plan and price on the call.",
      "2. You switch your Instagram to a professional account, if it isn't one already.",
      "3. We connect it together and test it on one of your posts before any buyer sees it.",
      "",
      `You can follow every step here: ${base}/account/sign-in (sign in with a code sent to this email).`,
      ...(wa ? ["", `Questions? WhatsApp us: https://wa.me/${wa}`] : []),
      "",
      "If you didn't ask for this, you can ignore this email.",
    ].join("\n"),
  }).catch((err) => console.error("request confirmation mail failed:", err));
}

/** Sends a 6-digit sign-in code if the email belongs to an open client. Says nothing either way. */
export async function issueLoginCode(emailAddr: string): Promise<void> {
  const c = await query<{ id: string; contact_name: string }>(
    `SELECT id, contact_name FROM clients WHERE email = $1 AND status <> 'CLOSED'`,
    [emailAddr]
  );
  const client = c.rows[0];
  if (!client) return;
  if (!(await allow(`code:${client.id}`, 3, 15 * 60))) return;

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  await query(
    `INSERT INTO client_login_codes (client_id, code_hash, expires_at)
     VALUES ($1, $2, NOW() + ($3::bigint * interval '1 millisecond'))`,
    [client.id, hmacHex(authSecret(), `${client.id}:${code}`), String(CODE_TTL_MS)]
  );
  // The code stays out of the subject line, which phones show on the lock screen.
  await sendMail({
    to: emailAddr,
    subject: "Your INSTAAUTO sign-in code",
    text: [
      `Hi ${client.contact_name},`,
      "",
      `Your sign-in code is ${code}. It works once, for 10 minutes.`,
      "",
      "If you didn't ask for it, you can ignore this email. Nobody can sign in without the code.",
    ].join("\n"),
  }).catch((err) => {
    // Same answer either way, so a mail failure can't reveal which emails are clients.
    console.error("sign-in code mail failed:", err);
  });
}

/** Checks a code and, if right, starts a 30-day session. Returns the session token or null. */
export async function verifyLoginCode(emailAddr: string, code: string): Promise<string | null> {
  if (!/^\d{6}$/.test(code)) return null;
  return withTransaction(async (db: PoolClient) => {
    const row = (
      await db.query<{ id: string; client_id: string; code_hash: string; attempts: number }>(
        `SELECT lc.id, lc.client_id, lc.code_hash, lc.attempts
         FROM client_login_codes lc JOIN clients c ON c.id = lc.client_id
         WHERE c.email = $1 AND c.status <> 'CLOSED' AND lc.used_at IS NULL AND lc.expires_at > NOW()
         ORDER BY lc.created_at DESC LIMIT 1
         FOR UPDATE OF lc`,
        [emailAddr]
      )
    ).rows[0];
    if (!row) return null;
    if (row.attempts >= CODE_MAX_ATTEMPTS) return null;
    await db.query(`UPDATE client_login_codes SET attempts = attempts + 1 WHERE id = $1`, [row.id]);
    if (!timingSafeEqualStr(row.code_hash, hmacHex(authSecret(), `${row.client_id}:${code}`))) return null;

    await db.query(`UPDATE client_login_codes SET used_at = NOW() WHERE id = $1`, [row.id]);
    const token = crypto.randomBytes(32).toString("base64url");
    await db.query(
      `INSERT INTO client_sessions (token_hash, client_id, expires_at)
       VALUES ($1, $2, NOW() + ($3::bigint * interval '1 millisecond'))`,
      [sha256(token), row.client_id, String(SESSION_TTL_MS)]
    );
    return token;
  });
}

export async function clientForSession(token: string | null | undefined): Promise<ClientRow | null> {
  if (!token || token.length > 100) return null;
  const res = await query<ClientRow>(
    `SELECT c.* FROM client_sessions s JOIN clients c ON c.id = s.client_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW() AND c.status <> 'CLOSED'`,
    [sha256(token)]
  );
  return res.rows[0] ?? null;
}

export async function endSession(token: string | null | undefined): Promise<void> {
  if (!token) return;
  await query(`DELETE FROM client_sessions WHERE token_hash = $1`, [sha256(token)]);
}

export async function stepsFor(clientId: string): Promise<StepRow[]> {
  const res = await query<StepRow>(
    `SELECT * FROM client_setup_steps WHERE client_id = $1 ORDER BY step`,
    [clientId]
  );
  return res.rows;
}

export type HealthLight = "green" | "amber" | "red" | "grey";

export interface ClientHealth {
  light: HealthLight;
  reason: string;
  today: { comments: number; dms: number; clicks: number };
}

/**
 * The health light on the client's home (PRD G5): green when working, amber when the
 * Instagram connection needs renewing soon or messages wait for a look, red when DMs have
 * stopped, grey before go-live.
 */
export async function clientHealth(c: ClientRow): Promise<ClientHealth> {
  const empty = { comments: 0, dms: 0, clicks: 0 };
  if (!c.tenant_id || c.status === "REQUESTED" || c.status === "ONBOARDING") {
    return { light: "grey", reason: "Not live yet. Your setup steps are below.", today: empty };
  }
  const t = (
    await query<{ token_status: string; token_expires_at: string | null }>(
      `SELECT token_status, token_expires_at FROM tenants WHERE id = $1`,
      [c.tenant_id]
    )
  ).rows[0];
  const counts = (
    await query<{ comments: number; dms: number; clicks: number; failed: number; review: number }>(
      `SELECT
         (SELECT COUNT(*)::int FROM comments WHERE tenant_id = $1 AND created_at >= (date_trunc('day', NOW() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')) AS comments,
         (SELECT COUNT(*)::int FROM outbound_jobs WHERE tenant_id = $1 AND status = 'SENT'
            AND updated_at >= (date_trunc('day', NOW() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')) AS dms,
         (SELECT COALESCE(SUM(click_count), 0)::int FROM tracked_links WHERE tenant_id = $1
            AND last_clicked_at >= (date_trunc('day', NOW() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')) AS clicks,
         (SELECT COUNT(*)::int FROM outbound_jobs WHERE tenant_id = $1 AND status IN ('FAILED', 'DEAD_LETTER')
            AND updated_at >= NOW() - INTERVAL '6 hours') AS failed,
         (SELECT COUNT(*)::int FROM outbound_jobs WHERE tenant_id = $1 AND status = 'NEEDS_REVIEW') AS review`,
      [c.tenant_id]
    )
  ).rows[0]!;
  const today = { comments: counts.comments, dms: counts.dms, clicks: counts.clicks };

  if (c.status === "PAUSED") return { light: "amber", reason: "Paused. No DMs go out until it is turned back on.", today };
  if (!t || t.token_status !== "ACTIVE") {
    return { light: "red", reason: "DMs have stopped: Instagram is disconnected. We have been told and will contact you.", today };
  }
  if (counts.failed >= 5) {
    return { light: "red", reason: "Several DMs failed in the last 6 hours. We are looking into it.", today };
  }
  const daysLeft = t.token_expires_at ? (new Date(t.token_expires_at).getTime() - Date.now()) / 86_400_000 : null;
  if (daysLeft !== null && daysLeft < 10) {
    return { light: "amber", reason: "The Instagram connection renews soon. Nothing for you to do unless we ask.", today };
  }
  if (counts.review > 0) {
    return { light: "amber", reason: "A few messages are waiting for a check by us.", today };
  }
  return { light: "green", reason: "Working. DMs are going out.", today };
}
