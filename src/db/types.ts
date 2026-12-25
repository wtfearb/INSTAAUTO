export type TokenStatus = "ACTIVE" | "EXPIRED" | "REVOKED";
export type MatchType = "EXACT" | "CONTAINS" | "STARTS_WITH" | "REGEX" | "ANY";
export type FsmState = "IDLE" | "AWAITING_REPLY" | "LEAD_CAPTURED" | "WINDOW_CLOSED";
export type JobType = "PRIVATE_REPLY" | "DM_REPLY" | "PUBLIC_COMMENT_REPLY";
export type JobStatus =
  | "PENDING"
  | "PROCESSING"
  | "SENT"
  | "FAILED"
  | "DEAD_LETTER"
  | "NEEDS_REVIEW";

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
  name: string;
  followup_text: string | null;
  product_id: string | null;
  destination_url: string | null;
  /** Conversation steps (0006). Null: the classic first DM + optional follow-up. */
  flow: import("@/lib/flow").Flow | null;
  auto_send: boolean;
  once_per_user: boolean;
  /** Also answer ready-made phrases like "i want it" (0007). */
  match_phrases: boolean;
  /** DM after an order on the client's website, and the reminder when there is none (0008). Null: off. */
  order_text: string | null;
  reminder_text: string | null;
  reminder_minutes: number;
  max_per_hour: number | null;
  starts_at: string | null;
  ends_at: string | null;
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
  last_rule_id: string | null;
  last_link_token: string | null;
  /** The flow step this person last received (0006). */
  last_step_id: string | null;
  window_expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface OutboundJobPayload {
  text: string;
  quick_reply_label?: string | null;
  quick_reply_payload?: string | null;
  /** A ready Meta message object (flows); when set it is sent instead of text + quick reply. */
  message?: Record<string, unknown> | null;
  step_id?: string | null;
  comment_id?: string;
  igsid?: string;
  rule_id?: string;
  media_id?: string | null;
  link_token?: string | null;
  kind?: "FIRST_DM" | "FOLLOWUP" | "RULE_DM" | "FLOW_STEP" | "ORDER_THANKS" | "REMINDER";
  /** Messages of one flow step share a group and go out in seq order. */
  group?: string;
  seq?: number;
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

// ---------------------------------------------------------------------------
// Production funnel (migration 0002)
// ---------------------------------------------------------------------------

export type CommentStatus =
  | "NEW"
  | "AWAITING_APPROVAL"
  | "QUEUED"
  | "SENT"
  | "SKIPPED"
  | "FAILED";

export interface TenantSettingsRow {
  tenant_id: string;
  paused: boolean;
  pace_per_min: number;
  pace_per_hour: number;
  public_reply_enabled: boolean;
  /** Set when Instagram pushed back (0007). hold_count 0 means no hold. */
  hold_until: string | null;
  hold_count: number;
  hold_kind: "ALL" | "COMMENT_DMS";
  limit_alert_at: string | null;
  store_name: string;
  store_tagline: string;
  logo_url: string | null;
  accent_color: string;
  support_email: string | null;
  whatsapp_number: string | null;
  updated_at: string;
}

export interface TrackedMediaRow {
  id: string;
  tenant_id: string;
  media_id: string;
  caption: string | null;
  permalink: string | null;
  thumbnail_url: string | null;
  media_type: string | null;
  posted_at: string | null;
  is_selected: boolean;
  last_comments_count: number | null;
  last_polled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CommentRow {
  id: string;
  tenant_id: string;
  comment_id: string;
  media_id: string | null;
  igsid: string | null;
  username: string | null;
  text: string;
  commented_at: string | null;
  source: "WEBHOOK" | "POLL";
  status: CommentStatus;
  rule_id: string | null;
  reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProductRow {
  id: string;
  tenant_id: string;
  slug: string;
  title: string;
  subtitle: string;
  description: string;
  image_url: string | null;
  price_paise: number;
  compare_at_paise: number | null;
  currency: string;
  delivery_type: "DIGITAL" | "WHATSAPP" | "MANUAL";
  delivery_url: string | null;
  delivery_note: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface TrackedLinkRow {
  id: string;
  tenant_id: string;
  token: string;
  product_id: string | null;
  rule_id: string | null;
  comment_id: string | null;
  igsid: string | null;
  username: string | null;
  click_count: number;
  first_clicked_at: string | null;
  last_clicked_at: string | null;
  created_at: string;
}

export type OrderStatus = "CREATED" | "PAID" | "FAILED" | "REFUNDED";

export interface OrderRow {
  id: string;
  tenant_id: string;
  public_id: string;
  access_key: string;
  product_id: string | null;
  product_title: string;
  link_token: string | null;
  buyer_name: string;
  buyer_email: string;
  buyer_phone: string;
  amount_paise: number;
  currency: string;
  gateway: "razorpay" | "cashfree" | "stub";
  gateway_order_id: string | null;
  gateway_payment_id: string | null;
  status: OrderStatus;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
}

export type FunnelEventKind =
  | "COMMENT"
  | "DM_SENT"
  | "FOLLOWUP_SENT"
  | "LINK_CLICK"
  | "LEAD"
  | "CHECKOUT_STARTED"
  | "PAID"
  | "PAYMENT_FAILED";
