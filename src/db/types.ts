export type TokenStatus = "ACTIVE" | "EXPIRED" | "REVOKED";
export type MatchType = "EXACT" | "CONTAINS" | "STARTS_WITH" | "REGEX" | "ANY";
export type FsmState = "IDLE" | "AWAITING_REPLY" | "LEAD_CAPTURED" | "WINDOW_CLOSED";
export type JobType = "PRIVATE_REPLY" | "DM_REPLY" | "PUBLIC_COMMENT_REPLY";
export type JobStatus = "PENDING" | "PROCESSING" | "SENT" | "FAILED" | "DEAD_LETTER";

export interface TenantRow {
  id: string;
  ig_account_id: string;
  ig_username: string;
  access_token_enc: string;
  token_status: TokenStatus;
  token_expires_at: string | null;
  rate_limit_per_min: number;
  created_at: string;
  updated_at: string;
}

export interface AutomationRuleRow {
  id: string;
  tenant_id: string;
  media_id: string | null;
  trigger_keyword: string;
  match_type: MatchType;
  dm_text: string;
  quick_reply_label: string | null;
  public_reply_variants: string[];
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface WebhookEventRow {
  id: string;
  tenant_id: string | null;
  event_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  processed_at: string;
  created_at: string;
}

export interface ConversationRow {
  id: string;
  tenant_id: string;
  igsid: string;
  ig_username: string | null;
  fsm_state: FsmState;
  lead_token: string | null;
  window_expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface OutboundJobPayload {
  text: string;
  quick_reply_label?: string | null;
  comment_id?: string;
  igsid?: string;
  rule_id?: string;
  media_id?: string;
}

export interface OutboundJobRow {
  id: string;
  tenant_id: string;
  event_id: string | null;
  job_type: JobType;
  recipient_ref: string;
  payload: OutboundJobPayload;
  status: JobStatus;
  attempts: number;
  last_error: string | null;
  scheduled_for: string;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}
