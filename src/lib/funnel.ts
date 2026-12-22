import type { PoolClient } from "pg";
import { query } from "@/db/client";
import type { FunnelEventKind } from "@/db/types";
import { publicBaseUrl, storeEnabled } from "@/lib/config";
import { safeDestination } from "@/lib/validate";
import { randomId } from "@/lib/crypto";

type Q = Pick<PoolClient, "query">;
const defaultDb = { query } as unknown as Q;

export async function logFunnelEvent(
  e: {
    tenantId: string;
    kind: FunnelEventKind;
    ruleId?: string | null;
    productId?: string | null;
    linkToken?: string | null;
    orderId?: string | null;
    amountPaise?: number | null;
  },
  db: Q = defaultDb
): Promise<void> {
  await db.query(
    `INSERT INTO funnel_events (tenant_id, kind, rule_id, product_id, link_token, order_id, amount_paise)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      e.tenantId,
      e.kind,
      e.ruleId ?? null,
      e.productId ?? null,
      e.linkToken ?? null,
      e.orderId ?? null,
      e.amountPaise ?? null,
    ]
  );
}

/** Apps that open a link by themselves to draw its preview. Named ones only, so no phone is mistaken for one. */
const PREVIEW_AGENTS =
  /facebookexternalhit|facebookcatalog|facebot|meta-external|^whatsapp\/|twitterbot|telegrambot|slackbot|discordbot|linkedinbot|googlebot|bingbot/i;

/** True when a link was opened by an app or browser fetching it early, not by a person tapping it. */
export function isLinkPreview(req: { method: string; headers: Headers }): boolean {
  if (req.method === "HEAD") return true;
  const h = req.headers;
  if (/preview|prefetch/i.test(`${h.get("sec-purpose") ?? ""} ${h.get("purpose") ?? ""} ${h.get("x-purpose") ?? ""}`)) {
    return true;
  }
  return PREVIEW_AGENTS.test(h.get("user-agent") ?? "");
}

export async function createTrackedLink(
  l: {
    tenantId: string;
    productId: string | null;
    destinationUrl?: string | null;
    ruleId: string | null;
    commentId: string | null;
    igsid: string | null;
    username: string | null;
  },
  db: Q = defaultDb
): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const token = randomId(8);
    const res = await db.query(
      `INSERT INTO tracked_links (tenant_id, token, product_id, destination_url, rule_id, comment_id, igsid, username)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (token) DO NOTHING
       RETURNING token`,
      [l.tenantId, token, l.productId, l.destinationUrl ?? null, l.ruleId, l.commentId, l.igsid, l.username]
    );
    if (res.rows.length > 0) {
      return token;
    }
  }
  throw new Error("Could not allocate a unique link token");
}

/**
 * The tracked link a campaign's DM carries, or null when the campaign links nowhere. With the
 * store on, a product wins; otherwise the seller's own website or WhatsApp (PRD D34).
 */
export async function createRuleLink(
  rule: { id: string; product_id: string | null; destination_url?: string | null },
  who: { tenantId: string; commentId: string | null; igsid: string | null; username: string | null },
  db: Q = defaultDb
): Promise<string | null> {
  const productId = storeEnabled() ? rule.product_id : null;
  const destinationUrl = productId ? null : safeDestination(rule.destination_url);
  if (!productId && !destinationUrl) return null;
  return createTrackedLink(
    {
      tenantId: who.tenantId,
      productId,
      destinationUrl,
      ruleId: rule.id,
      commentId: who.commentId,
      igsid: who.igsid,
      username: who.username,
    },
    db
  );
}

export function linkUrl(token: string): string {
  return `${publicBaseUrl()}/l/${token}`;
}

/**
 * Fills {link}, {name} and {username} in a message. If the campaign sells a product and the
 * text has no {link}, the link is added at the end so the first DM always carries it.
 */
export function renderMessage(
  template: string,
  vars: { link?: string | null; username?: string | null },
  appendLinkIfMissing: boolean
): string {
  const name = vars.username ? `@${vars.username}` : "there";
  let text = template
    .replaceAll("{name}", name)
    .replaceAll("{username}", vars.username ?? "")
    .replaceAll("{link}", vars.link ?? "");
  if (vars.link && appendLinkIfMissing && !template.includes("{link}")) {
    text = `${text.trimEnd()}\n\n${vars.link}`;
  }
  return text.trim();
}
