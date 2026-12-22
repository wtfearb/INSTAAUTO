import type { AutomationRuleRow } from "@/db/types";
import { asksForIt, hasWords, wordsOf } from "@/lib/comment-words";

export interface RuleMatchInput {
  text: string;
  mediaId?: string | null;
  /** Comments only: also look for ready-made phrases, in campaigns that have them switched on. */
  allowPhrases?: boolean;
}

export interface RuleMatchResult {
  rule: AutomationRuleRow;
  publicReplyText: string | null;
}

/** Switched on, and for this post (or for all posts). */
function ruleCoversPost(rule: Pick<AutomationRuleRow, "is_active" | "media_id">, mediaId: string | null | undefined): boolean {
  const ruleMedia = rule.media_id?.trim() ?? "";
  return rule.is_active && (ruleMedia === "" || ruleMedia === "*" || mediaId?.trim() === ruleMedia);
}

/** A keyword as whole words. One made only of signs or emoji has no words, so it's looked up as typed. */
function hasKeyword(text: string, keyword: string, where: "anywhere" | "start" | "all"): boolean {
  const words = wordsOf(keyword);
  if (words.length > 0) return hasWords(wordsOf(text), words, where);
  if (where === "all") return text === keyword;
  return where === "start" ? text.startsWith(keyword) : text.includes(keyword);
}

export function doesRuleMatch(
  rule: Pick<
    AutomationRuleRow,
    "is_active" | "media_id" | "trigger_keyword" | "match_type"
  >,
  input: RuleMatchInput
): boolean {
  const text = input.text.trim();
  if (!text || !ruleCoversPost(rule, input.mediaId)) {
    return false;
  }

  const wholeKeyword = rule.trigger_keyword.trim();
  // "link, price" means either word. The whole text still counts, for a phrase with a comma in it.
  const keywords = [wholeKeyword, ...wholeKeyword.split(",").map((k) => k.trim())].filter((k) => /[^\s,]/.test(k));

  switch (rule.match_type) {
    case "ANY":
      return true;
    case "EXACT":
      return keywords.some((k) => hasKeyword(text, k, "all"));
    case "STARTS_WITH":
      return keywords.some((k) => hasKeyword(text, k, "start"));
    case "CONTAINS":
      return keywords.some((k) => hasKeyword(text, k, "anywhere"));
    case "REGEX": {
      if (!wholeKeyword) {
        return false;
      }
      try {
        return new RegExp(rule.trigger_keyword, "i").test(text);
      } catch {
        return false;
      }
    }
    default:
      return false;
  }
}

export function pickPublicReplyVariant(
  variants: unknown
): string | null {
  if (!Array.isArray(variants)) {
    return null;
  }
  const clean = variants
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim());
  if (clean.length === 0) {
    return null;
  }
  const idx = Math.floor(Math.random() * clean.length);
  return clean[idx] ?? null;
}

export function evaluateRules(
  rules: AutomationRuleRow[],
  input: RuleMatchInput
): RuleMatchResult | null {
  const sorted = [...rules].sort((a, b) => {
    const aSpecific = a.media_id && a.media_id.trim() !== "" && a.media_id.trim() !== "*" ? 1 : 0;
    const bSpecific = b.media_id && b.media_id.trim() !== "" && b.media_id.trim() !== "*" ? 1 : 0;
    if (aSpecific !== bSpecific) {
      return bSpecific - aSpecific;
    }
    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
  });

  // A keyword always goes before a ready-made phrase, whichever campaign it belongs to.
  const rule =
    sorted.find((r) => doesRuleMatch(r, input)) ??
    (input.allowPhrases && asksForIt(input.text)
      ? sorted.find((r) => r.match_phrases && ruleCoversPost(r, input.mediaId))
      : undefined);
  return rule ? { rule, publicReplyText: pickPublicReplyVariant(rule.public_reply_variants) } : null;
}
