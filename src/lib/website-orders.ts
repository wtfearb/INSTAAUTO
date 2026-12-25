import type { PoolClient } from "pg";
import { query, withTransaction } from "@/db/client";
import type { AutomationRuleRow, OutboundJobPayload, OutboundJobRow } from "@/db/types";
import { env } from "@/lib/config";
import { FLOW_LIMITS } from "@/lib/flow";
import { linkUrl } from "@/lib/funnel";

/**
 * The two DMs after a visitor opened the client's own website: a thank-you once the website reports
 * their order, or one reminder when it doesn't. Both need an open chat: Instagram only allows a DM
 * within 24 hours of the person writing or tapping a button (a comment or a link doesn't count).
 */

/** The website uses this to report orders. Without it we can't know who ordered, so nobody is reminded. */
export const orderSecret = () => env("ORDER_API_SECRET");
const REMINDER_BUTTON = "Complete my order";

/** The website address with the visitor's code, or null for WhatsApp, which can't report an order. */
export function withVisitorCode(url: string, token: string): string | null {
  const u = new URL(url);
  if (/(^|\.)(wa\.me|whatsapp\.com)$/.test(u.hostname)) return null;
  u.searchParams.set("ia", token);
  return u.toString();
}

/** Fills every blank in one go, so a value that looks like a blank stays as it is. */
function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (all, key: string) => values[key] ?? all).trim();
}
const names = (username: string | null) => ({ name: username ? `@${username}` : "there", username: username ?? "" });

/** Item names shortened to what still fits in one Instagram message. */
function thankYou(template: string, values: Record<string, string>, items: string): string {
  const size = (s: string) => Buffer.byteLength(s, "utf8");
  const room = FLOW_LIMITS.textMaxBytes - size(fill(template, { ...values, items: "" }));
  const each = Math.floor(room / Math.max(template.split("{items}").length - 1, 1));
  let shown = items;
  if (size(shown) > each) {
    const letters = Array.from(items);
    while (letters.length > 0 && size(`${letters.join("")}…`) > each) letters.pop();
    shown = `${letters.join("").trimEnd()}…`;
  }
  return fill(template, { ...values, items: shown });
}

interface Chat { ig_username: string | null; minutes_left: number }
/** Locks the chat, so an order and a click at the same moment are handled one after the other. */
async function lockChat(client: PoolClient, tenantId: string, igsid: string): Promise<Chat | undefined> {
  return (
    await client.query<Chat>(
      `SELECT ig_username, COALESCE(EXTRACT(EPOCH FROM window_expires_at - NOW()) / 60, 0)::float8 AS minutes_left
       FROM conversations WHERE tenant_id = $1 AND igsid = $2 FOR UPDATE`,
      [tenantId, igsid]
    )
  ).rows[0];
}

async function queueDm(
  client: PoolClient, tenantId: string, igsid: string, payload: OutboundJobPayload, minutes: number
): Promise<void> {
  await client.query(
    `INSERT INTO outbound_jobs (tenant_id, job_type, recipient_ref, payload, status, scheduled_for)
     VALUES ($1, 'DM_REPLY', $2, $3::jsonb, 'PENDING', NOW() + make_interval(mins => $4))`,
    [tenantId, igsid, JSON.stringify({ ...payload, igsid }), minutes]
  );
}

export type OrderResult = "queued" | "duplicate" | "no_open_chat" | "recorded";

/** Saves an order from the website, cancels the reminder and queues the thank-you. Null: unknown link. */
export async function recordWebsiteOrder(o: { token: string; orderNo: string; items: string | null }): Promise<OrderResult | null> {
  return withTransaction(async (client) => {
    const link = (
      await client.query<{ tenant_id: string; igsid: string | null; username: string | null; rule_id: string | null; order_text: string | null }>(
        `SELECT l.tenant_id, l.igsid, l.username, l.rule_id, r.order_text
         FROM tracked_links l LEFT JOIN automation_rules r ON r.id = l.rule_id WHERE l.token = $1`,
        [o.token]
      )
    ).rows[0];
    if (!link) return null;
    const chat = link.igsid ? await lockChat(client, link.tenant_id, link.igsid) : undefined;
    const added = await client.query(
      `INSERT INTO website_orders (tenant_id, link_token, igsid, order_no) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, link_token, order_no) DO NOTHING RETURNING id`,
      [link.tenant_id, o.token, link.igsid, o.orderNo]
    );
    if (added.rows.length === 0) return "duplicate";
    if (!link.igsid) return "no_open_chat";
    await client.query(
      `DELETE FROM outbound_jobs WHERE tenant_id = $1 AND recipient_ref = $2 AND status = 'PENDING' AND payload->>'kind' = 'REMINDER'`,
      [link.tenant_id, link.igsid]
    );
    if (!link.order_text) return "recorded";
    if (!chat || chat.minutes_left <= 0) return "no_open_chat";
    const values = { ...names(chat.ig_username ?? link.username), order: o.orderNo, link: linkUrl(o.token) };
    await queueDm(client, link.tenant_id, link.igsid, {
      text: thankYou(link.order_text, values, o.items ?? "Your order"),
      rule_id: link.rule_id ?? undefined,
      link_token: o.token,
      kind: "ORDER_THANKS",
    }, 0);
    return "queued";
  });
}

/**
 * Plans the reminder when a visitor opens the website, or starts the wait again when they come back.
 * One reminder per visit; a new comment on the campaign starts a new visit.
 */
export async function planReminder(tenantId: string, token: string): Promise<void> {
  if (!orderSecret()) return;
  await withTransaction(async (client) => {
    const link = (
      await client.query<Pick<AutomationRuleRow, "id" | "reminder_text" | "reminder_minutes"> & { igsid: string; username: string | null }>(
        `SELECT r.id, r.reminder_text, r.reminder_minutes, l.igsid, l.username
         FROM tracked_links l JOIN automation_rules r ON r.id = l.rule_id
         WHERE l.tenant_id = $1 AND l.token = $2 AND l.igsid IS NOT NULL AND r.is_active AND r.reminder_text IS NOT NULL`,
        [tenantId, token]
      )
    ).rows[0];
    if (!link) return;
    const chat = await lockChat(client, tenantId, link.igsid);
    if (!chat || chat.minutes_left <= link.reminder_minutes) return;

    const visit = (
      await client.query<{ ordered: boolean; reminded: boolean }>(
        `WITH visit AS (
           SELECT COALESCE(MAX(created_at), '-infinity') AS start FROM outbound_jobs
           WHERE tenant_id = $1 AND payload->>'igsid' = $2 AND payload->>'rule_id' = $3
             AND (job_type = 'PRIVATE_REPLY' OR payload->>'kind' = 'RULE_DM'))
         SELECT EXISTS (SELECT 1 FROM website_orders o WHERE o.tenant_id = $1 AND o.igsid = $2 AND o.created_at >= visit.start) AS ordered,
                EXISTS (SELECT 1 FROM outbound_jobs j WHERE j.tenant_id = $1 AND j.recipient_ref = $2 AND j.status <> 'PENDING'
                          AND j.payload->>'kind' = 'REMINDER' AND j.payload->>'rule_id' = $3 AND j.created_at >= visit.start) AS reminded
         FROM visit`,
        [tenantId, link.igsid, link.id]
      )
    ).rows[0]!;
    await client.query(
      `DELETE FROM outbound_jobs WHERE tenant_id = $1 AND recipient_ref = $2 AND status = 'PENDING'
         AND payload->>'kind' = 'REMINDER' AND payload->>'rule_id' = $3`,
      [tenantId, link.igsid, link.id]
    );
    if (visit.ordered || visit.reminded) return;
    const text = fill(link.reminder_text!, { ...names(chat.ig_username ?? link.username), link: linkUrl(token) });
    await queueDm(client, tenantId, link.igsid, {
      text,
      message: {
        attachment: {
          type: "template",
          payload: { template_type: "button", text, buttons: [{ type: "web_url", title: REMINDER_BUTTON, url: linkUrl(token) }] },
        },
      },
      rule_id: link.id,
      link_token: token,
      kind: "REMINDER",
    }, link.reminder_minutes);
  });
}

/** Just before sending: false when they ordered, the campaign stopped reminding, or the chat closed. */
export async function reminderStillNeeded(job: OutboundJobRow): Promise<boolean> {
  const res = await query(
    `SELECT 1 FROM automation_rules r JOIN conversations c ON c.tenant_id = r.tenant_id AND c.igsid = $2
     WHERE r.id::text = $3 AND r.tenant_id = $1 AND r.is_active AND r.reminder_text IS NOT NULL AND c.window_expires_at > NOW()
       AND NOT EXISTS (SELECT 1 FROM website_orders o WHERE o.tenant_id = $1 AND o.igsid = $2 AND o.created_at >= $4)`,
    [job.tenant_id, job.recipient_ref, job.payload.rule_id ?? "", job.created_at]
  );
  return res.rows.length > 0;
}
