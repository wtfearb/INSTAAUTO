import { query } from "@/db/client";
import type { AutomationRuleRow, MatchType } from "@/db/types";
import { fitsLetters, fitsPlainText, FLOW_LIMITS } from "@/lib/flow";
import { InputError, int, str } from "@/lib/validate";

/** Checks shared by creating and editing a campaign, so an edit can't save what a new one refuses. */
const MATCH_TYPES: readonly string[] = ["EXACT", "CONTAINS", "STARTS_WITH", "REGEX", "ANY"];

export function parseMatchType(v: unknown): MatchType {
  const m = str(v, "match_type", { required: true })!;
  if (!MATCH_TYPES.includes(m)) throw new InputError("match_type is not valid");
  return m as MatchType;
}

/** The keyword to store: "*" when any comment counts. */
export function checkKeyword(matchType: MatchType, keyword: string | null): string {
  if (matchType === "ANY") return keyword ?? "*";
  if (!keyword?.replace(/[\s,]/g, "")) throw new InputError("Add a keyword, or choose 'any comment'");
  if (matchType === "REGEX") {
    try {
      new RegExp(keyword, "i");
    } catch {
      throw new InputError("The pattern is not a valid regular expression");
    }
  }
  return keyword;
}

export function checkDates(r: Pick<AutomationRuleRow, "starts_at" | "ends_at">): void {
  if (r.starts_at && r.ends_at && new Date(r.ends_at) <= new Date(r.starts_at)) {
    throw new InputError("The end must be after the start");
  }
}

/** The plain first DM and its follow-up (campaigns without conversation steps). */
export function checkPlainDm(
  r: Pick<AutomationRuleRow, "followup_text" | "quick_reply_label" | "destination_url" | "product_id"> & { dm_text: string | null }
): void {
  if (r.followup_text && !r.quick_reply_label) {
    throw new InputError("Add a button label (up to 20 characters) for the follow-up");
  }
  // renderMessage adds the campaign's link at the end when the text has no {link}.
  const withLink = (t: string | null) =>
    t && (r.destination_url || r.product_id) && !t.includes("{link}") ? `${t}\n\n{link}` : t;
  fitsPlainText(withLink(r.dm_text), "The first DM");
  fitsPlainText(withLink(r.followup_text), "The follow-up");
}

/** Leaves room for the item names and the order number, which are only known when someone orders. */
export function parseOrderText(v: unknown): string | null {
  const t = str(v, "The thank-you", { max: 900 });
  fitsPlainText(t?.replaceAll("{items}", "x".repeat(100)).replaceAll("{order}", "x".repeat(60)), "The thank-you");
  return t;
}
/** The reminder has a button, and Instagram allows fewer letters above a button. */
export function parseReminderText(v: unknown): string | null {
  const t = str(v, "The reminder", { max: 900 });
  if (t) fitsLetters(t, "The reminder", FLOW_LIMITS.textMax);
  return t;
}
export const parseReminderMinutes = (v: unknown): number => int(v, "The reminder's wait", 1, 1380) ?? 60;

export async function checkProduct(productId: string | null, tenantId: string): Promise<void> {
  if (!productId) return;
  const p = await query(`SELECT 1 FROM products WHERE id = $1 AND tenant_id = $2`, [productId, tenantId]);
  if (p.rows.length === 0) throw new InputError("That product does not exist");
}
