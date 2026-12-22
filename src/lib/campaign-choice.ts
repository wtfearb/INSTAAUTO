import type { AutomationRuleRow, CommentRow } from "@/db/types";

export type CampaignOption = Pick<AutomationRuleRow, "id" | "media_id" | "is_active" | "starts_at" | "ends_at">;

/**
 * The campaign the Comments page offers for a comment: the one it matched, or else the only one
 * running on that post. Empty when the owner has to choose.
 */
export function campaignFor(comment: Pick<CommentRow, "rule_id" | "media_id">, rules: CampaignOption[], now = Date.now()): string {
  if (comment.rule_id && rules.some((r) => r.id === comment.rule_id)) return comment.rule_id;
  const fits = rules.filter((r) => {
    const post = r.media_id?.trim() ?? "";
    return (
      r.is_active &&
      (post === "" || post === "*" || post === comment.media_id) &&
      !(r.starts_at && new Date(r.starts_at).getTime() > now) &&
      !(r.ends_at && new Date(r.ends_at).getTime() < now)
    );
  });
  return fits.length === 1 ? fits[0]!.id : "";
}
