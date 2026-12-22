import { graphBase, metaFetchTimeoutMs, usesInstagramLogin } from "@/lib/config";

export interface MetaGraphErrorBody {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
    fbtrace_id?: string;
  };
}

export class MetaApiError extends Error {
  readonly code: number | undefined;
  readonly subcode: number | undefined;
  readonly httpStatus: number;

  constructor(
    message: string,
    httpStatus: number,
    code?: number,
    subcode?: number
  ) {
    super(message);
    this.name = "MetaApiError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.subcode = subcode;
  }
}

/** Network failure or timeout: the request may or may not have reached Meta. */
export class MetaNetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MetaNetworkError";
  }
}

async function graphRequest<T>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers ?? {}),
      },
      cache: "no-store",
      // Phase 0 fix: a hung Meta call used to hold the worker until Vercel killed it,
      // which left jobs stuck in PROCESSING.
      signal: AbortSignal.timeout(metaFetchTimeoutMs()),
    });
    // Inside the try: if the answer stops halfway, Meta may already have accepted the message.
    text = await res.text();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new MetaNetworkError(`Meta request failed before a full response: ${msg}`);
  }

  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }

  if (!res.ok) {
    const errBody = parsed as MetaGraphErrorBody | null;
    const metaErr = errBody?.error;
    throw new MetaApiError(
      metaErr?.message ?? `Meta API HTTP ${res.status}: ${text.slice(0, 300)}`,
      res.status,
      metaErr?.code,
      metaErr?.error_subcode
    );
  }

  return parsed as T;
}

export interface SendMessagePayload {
  text: string;
  quickReplyLabel?: string | null;
  /** Echoed back by Meta when the person taps the quick reply; used to send the follow-up. */
  quickReplyPayload?: string | null;
  /** A ready message object from a conversation flow (buttons, cards, picture). Wins over text. */
  message?: Record<string, unknown> | null;
}

/** Instagram's limit for a quick reply's label; longer labels are cut when sent. */
export const QUICK_REPLY_TITLE_MAX = 20;

function buildMessageObject(payload: SendMessagePayload) {
  if (payload.message && typeof payload.message === "object") {
    return payload.message;
  }
  const label = payload.quickReplyLabel?.trim();
  if (label) {
    return {
      text: payload.text,
      quick_replies: [
        {
          content_type: "text",
          title: label.slice(0, QUICK_REPLY_TITLE_MAX),
          payload: (payload.quickReplyPayload ?? "QUICK_REPLY_ACTION").slice(0, 1000),
        },
      ],
    };
  }
  return { text: payload.text };
}

export async function sendPrivateReply(
  igAccountId: string,
  accessToken: string,
  commentId: string,
  payload: SendMessagePayload
): Promise<{ recipient_id?: string; message_id?: string }> {
  const url = `${graphBase()}/${encodeURIComponent(igAccountId)}/messages`;
  return graphRequest(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      recipient: { comment_id: commentId },
      message: buildMessageObject(payload),
    }),
  });
}

export async function sendDirectMessage(
  igAccountId: string,
  accessToken: string,
  igsid: string,
  payload: SendMessagePayload
): Promise<{ recipient_id?: string; message_id?: string }> {
  const url = `${graphBase()}/${encodeURIComponent(igAccountId)}/messages`;
  return graphRequest(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      recipient: { id: igsid },
      message: buildMessageObject(payload),
    }),
  });
}

export async function sendPublicCommentReply(
  accessToken: string,
  commentId: string,
  message: string
): Promise<{ id?: string }> {
  const url = `${graphBase()}/${encodeURIComponent(commentId)}/replies`;
  return graphRequest(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ message }),
  });
}

export interface PolledComment {
  id: string;
  text?: string;
  timestamp?: string;
  username?: string;
  from?: {
    id?: string;
    username?: string;
  };
  replies?: { data?: { from?: { id?: string } }[] };
}

export interface MediaSummary {
  id: string;
  caption?: string;
  media_type?: string;
  media_product_type?: string;
  permalink?: string;
  thumbnail_url?: string;
  media_url?: string;
  timestamp?: string;
  comments_count?: number;
}

/** Recent posts with comment counts (one cheap call; used for the post picker and the poll gate). */
export async function listRecentMedia(
  igAccountId: string,
  accessToken: string,
  limit = 25
): Promise<MediaSummary[]> {
  const params = new URLSearchParams({
    fields:
      "id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,comments_count",
    limit: String(Math.min(Math.max(limit, 1), 50)),
  });
  const url = `${graphBase()}/${encodeURIComponent(igAccountId)}/media?${params.toString()}`;
  const data = await graphRequest<{ data?: MediaSummary[] }>(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return data.data ?? [];
}

/**
 * All comments on one post, following Meta's paging cursor (Phase 0 fix: the old poller
 * read only the first 25 comments of the 3 newest posts). Stops after maxPages.
 */
export async function fetchMediaComments(
  mediaId: string,
  accessToken: string,
  maxPages = 20,
  withReplies = false
): Promise<PolledComment[]> {
  const params = new URLSearchParams({
    fields: withReplies ? "id,text,timestamp,username,from,replies{from}" : "id,text,timestamp,username,from",
    limit: "50",
  });
  let url: string | null = `${graphBase()}/${encodeURIComponent(mediaId)}/comments?${params.toString()}`;
  const out: PolledComment[] = [];
  for (let page = 0; url && page < maxPages; page += 1) {
    const data: { data?: PolledComment[]; paging?: { next?: string } } = await graphRequest(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    out.push(...(data.data ?? []));
    url = data.paging?.next ?? null;
  }
  return out;
}

/**
 * Instagram-Login tokens last 60 days and must be refreshed (>= 24h old, still valid).
 * Facebook-Login Page/BISU tokens do not use this endpoint.
 */
export interface InboxMessage {
  id: string;
  message?: string;
  created_time: string;
  from?: { id?: string; username?: string };
}

export interface InboxChat {
  id: string;
  /** The other person in the chat. */
  igsid: string;
  updatedAt: string | null;
}

/**
 * Recent DM chats, without their messages. Asking Meta for 25 chats together with their messages
 * took over 10 seconds on some accounts, so messages are read one chat at a time (listChatMessages).
 */
export async function listInboxChats(igAccountId: string, accessToken: string, limit = 25): Promise<InboxChat[]> {
  const url =
    `${graphBase()}/${encodeURIComponent(igAccountId)}/conversations` +
    `?platform=instagram&limit=${Math.min(Math.max(limit, 1), 50)}&fields=id,updated_time,participants`;
  const data = await graphRequest<{
    data?: { id?: string; updated_time?: string; participants?: { data?: { id?: string }[] } }[];
  }>(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  const out: InboxChat[] = [];
  for (const c of data.data ?? []) {
    const other = (c.participants?.data ?? []).find((x) => x.id && x.id !== igAccountId);
    if (!c.id || !other?.id) continue;
    out.push({ id: c.id, igsid: other.id, updatedAt: c.updated_time ?? null });
  }
  return out;
}

/** The newest messages of one chat. Meta only gives details for the 20 most recent. */
export async function listChatMessages(chatId: string, accessToken: string, limit = 5): Promise<InboxMessage[]> {
  const fields = `messages.limit(${Math.min(Math.max(limit, 1), 20)}){id,message,created_time,from}`;
  const data = await graphRequest<{ messages?: { data?: InboxMessage[] } }>(
    `${graphBase()}/${encodeURIComponent(chatId)}?fields=${encodeURIComponent(fields)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  return data.messages?.data ?? [];
}

export async function refreshInstagramToken(
  accessToken: string
): Promise<{ accessToken: string; expiresInSeconds: number | null }> {
  if (!usesInstagramLogin()) {
    throw new Error("Token refresh applies only to Instagram-Login tokens (META_API_HOST=instagram)");
  }
  const base = graphBase().replace(/\/v[0-9.]+$/, "");
  const params = new URLSearchParams({ grant_type: "ig_refresh_token", access_token: accessToken });
  const res = await graphRequest<{ access_token: string; expires_in?: number }>(
    `${base}/refresh_access_token?${params.toString()}`,
    { method: "GET" }
  );
  return { accessToken: res.access_token, expiresInSeconds: res.expires_in ?? null };
}

/** Which webhook fields this account is subscribed to for this app (setup health check). */
export async function getSubscribedFields(
  igAccountId: string,
  accessToken: string
): Promise<string[]> {
  const url = `${graphBase()}/${encodeURIComponent(igAccountId)}/subscribed_apps`;
  const res = await graphRequest<{ data?: Array<{ subscribed_fields?: string[] }> }>(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return res.data?.flatMap((d) => d.subscribed_fields ?? []) ?? [];
}

export interface UnifiedLoginResult {
  igAccountId: string;
  igUsername: string;
  accessToken: string;
  expiresInSeconds: number | null;
}

/** Instagram API with Instagram Login (no Facebook Page needed); tokens last 60 days. */
async function exchangeInstagramLoginCode(
  code: string,
  redirectUri: string
): Promise<UnifiedLoginResult> {
  const appId = process.env.META_APP_ID;
  const appSecret = process.env.META_APP_SECRET;
  if (!appId || !appSecret) {
    throw new Error("META_APP_ID and META_APP_SECRET must be configured");
  }
  const oauthBase = (process.env.META_IG_OAUTH_BASE?.trim() || "https://api.instagram.com").replace(/\/$/, "");
  const form = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
    code,
  });
  const shortRes = await graphRequest<{
    access_token?: string;
    user_id?: string | number;
    data?: Array<{ access_token: string; user_id: string | number }>;
  }>(`${oauthBase}/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const shortToken = shortRes.access_token ?? shortRes.data?.[0]?.access_token;
  if (!shortToken) {
    throw new Error("Instagram login returned no access token");
  }
  const base = graphBase().replace(/\/v[0-9.]+$/, "");
  const longParams = new URLSearchParams({
    grant_type: "ig_exchange_token",
    client_secret: appSecret,
    access_token: shortToken,
  });
  const longRes = await graphRequest<{ access_token: string; expires_in?: number }>(
    `${base}/access_token?${longParams.toString()}`,
    { method: "GET" }
  );
  const me = await graphRequest<{ user_id?: string; id?: string; username?: string }>(
    `${graphBase()}/me?fields=user_id,username`,
    { method: "GET", headers: { Authorization: `Bearer ${longRes.access_token}` } }
  );
  const igAccountId = String(me.user_id ?? me.id ?? "");
  if (!igAccountId) {
    throw new Error("Could not read the Instagram account id after login");
  }
  return {
    igAccountId,
    igUsername: me.username ?? "instagram_account",
    accessToken: longRes.access_token,
    expiresInSeconds: longRes.expires_in ?? null,
  };
}

export async function exchangeUnifiedLoginCode(
  code: string,
  redirectUri: string
): Promise<UnifiedLoginResult> {
  if (usesInstagramLogin()) {
    return exchangeInstagramLoginCode(code, redirectUri);
  }
  const appId = process.env.META_APP_ID;
  const appSecret = process.env.META_APP_SECRET;
  if (!appId || !appSecret) {
    throw new Error("META_APP_ID and META_APP_SECRET must be configured");
  }

  // 1. Exchange authorization code for short-lived token
  const tokenParams = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    redirect_uri: redirectUri,
    code,
  });
  const shortRes = await graphRequest<{
    access_token: string;
    expires_in?: number;
  }>(`${graphBase()}/oauth/access_token?${tokenParams.toString()}`, {
    method: "GET",
  });

  // 2. Exchange for long-lived token (60 days); BISU tokens from Unified Login
  // cannot be exchanged via fb_exchange_token and are already long-lived/system tokens.
  let token = shortRes.access_token;
  let expiresInSeconds: number | null = shortRes.expires_in ?? null;

  try {
    const longParams = new URLSearchParams({
      grant_type: "fb_exchange_token",
      client_id: appId,
      client_secret: appSecret,
      fb_exchange_token: shortRes.access_token,
    });
    const longRes = await graphRequest<{
      access_token: string;
      expires_in?: number;
    }>(`${graphBase()}/oauth/access_token?${longParams.toString()}`, {
      method: "GET",
    });
    if (longRes.access_token) {
      token = longRes.access_token;
      expiresInSeconds = longRes.expires_in ?? expiresInSeconds;
    }
  } catch {
    // Fall back cleanly to shortRes.access_token and shortRes.expires_in ?? null
  }

  // 3a. Unified Login BISU lookup: /me/assigned_instagram_accounts
  try {
    const assignedRes = await graphRequest<{
      data?: Array<{ id?: string; username?: string }>;
    }>(`${graphBase()}/me/assigned_instagram_accounts?fields=id,username`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    const acct = assignedRes.data?.[0];
    if (acct?.id) {
      return {
        igAccountId: acct.id,
        igUsername: acct.username ?? "instagram_account",
        accessToken: token,
        expiresInSeconds,
      };
    }
  } catch {
    // Fall back to /me/accounts Page -> instagram_business_account lookup
  }

  // 3b. Fallback: Discover linked Facebook Page -> Instagram Business Account
  const accountsParams = new URLSearchParams({
    fields: "id,name,access_token,instagram_business_account{id,username}",
    access_token: token,
  });
  const pagesRes = await graphRequest<{
    data?: Array<{
      id: string;
      name?: string;
      access_token?: string;
      instagram_business_account?: {
        id: string;
        username?: string;
      };
    }>;
  }>(`${graphBase()}/me/accounts?${accountsParams.toString()}`, {
    method: "GET",
  });

  const match = pagesRes.data?.find(
    (page) => page.instagram_business_account?.id
  );

  if (!match || !match.instagram_business_account) {
    throw new Error(
      "No Instagram Business Account linked to the authorized Facebook Pages"
    );
  }

  return {
    igAccountId: match.instagram_business_account.id,
    igUsername:
      match.instagram_business_account.username ??
      match.name ??
      "instagram_account",
    accessToken: match.access_token ?? token,
    expiresInSeconds,
  };
}
