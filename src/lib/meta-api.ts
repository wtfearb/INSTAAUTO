const GRAPH_BASE = "https://graph.facebook.com/v26.0";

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

async function graphRequest<T>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
  const res = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers ?? {}),
    },
    cache: "no-store",
  });

  const text = await res.text();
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
}

function buildMessageObject(payload: SendMessagePayload) {
  const label = payload.quickReplyLabel?.trim();
  if (label) {
    return {
      text: payload.text,
      quick_replies: [
        {
          content_type: "text",
          title: label.slice(0, 20),
          payload: "QUICK_REPLY_ACTION",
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
  const url = `${GRAPH_BASE}/${encodeURIComponent(igAccountId)}/messages`;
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
  const url = `${GRAPH_BASE}/${encodeURIComponent(igAccountId)}/messages`;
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
  const url = `${GRAPH_BASE}/${encodeURIComponent(commentId)}/replies`;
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
}

export interface PolledMedia {
  id: string;
  caption?: string;
  comments?: {
    data?: PolledComment[];
  };
}

export async function fetchLatestMediaComments(
  igAccountId: string,
  accessToken: string,
  mediaLimit = 3
): Promise<PolledMedia[]> {
  const fields = "id,caption,comments.limit(25){id,text,timestamp,from,username}";
  const params = new URLSearchParams({
    fields,
    limit: String(mediaLimit),
    access_token: accessToken,
  });
  const url = `${GRAPH_BASE}/${encodeURIComponent(igAccountId)}/media?${params.toString()}`;
  const data = await graphRequest<{ data?: PolledMedia[] }>(url, {
    method: "GET",
  });
  return data.data ?? [];
}

export interface UnifiedLoginResult {
  igAccountId: string;
  igUsername: string;
  accessToken: string;
  expiresInSeconds: number | null;
}

export async function exchangeUnifiedLoginCode(
  code: string,
  redirectUri: string
): Promise<UnifiedLoginResult> {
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
  }>(`${GRAPH_BASE}/oauth/access_token?${tokenParams.toString()}`, {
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
    }>(`${GRAPH_BASE}/oauth/access_token?${longParams.toString()}`, {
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
    }>(`${GRAPH_BASE}/me/assigned_instagram_accounts?fields=id,username`, {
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
  }>(`${GRAPH_BASE}/me/accounts?${accountsParams.toString()}`, {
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
