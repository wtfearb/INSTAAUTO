import type { AutomationRuleRow } from "@/db/types";

export interface RuleMatchInput {
  text: string;
  mediaId?: string | null;
}

export interface RuleMatchResult {
  rule: AutomationRuleRow;
  publicReplyText: string | null;
}

export function doesRuleMatch(
  rule: Pick<
    AutomationRuleRow,
    "is_active" | "media_id" | "trigger_keyword" | "match_type"
  >,
  input: RuleMatchInput
): boolean {
  if (!rule.is_active) {
    return false;
  }

  const ruleMedia = rule.media_id?.trim() ?? "";
  if (ruleMedia !== "" && ruleMedia !== "*") {
    if (!input.mediaId || input.mediaId.trim() !== ruleMedia) {
      return false;
    }
  }

  const rawText = input.text.trim();
  if (!rawText) {
    return false;
  }

  const normalizedText = rawText.toLowerCase();
  const normalizedKeyword = rule.trigger_keyword.trim().toLowerCase();

  switch (rule.match_type) {
    case "ANY":
      return true;
    case "EXACT":
      return normalizedText === normalizedKeyword;
    case "STARTS_WITH":
      return normalizedKeyword.length > 0 && normalizedText.startsWith(normalizedKeyword);
    case "CONTAINS":
      return normalizedKeyword.length > 0 && normalizedText.includes(normalizedKeyword);
    case "REGEX": {
      if (!rule.trigger_keyword.trim()) {
        return false;
      }
      try {
        const regex = new RegExp(rule.trigger_keyword, "i");
        return regex.test(rawText);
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

  for (const rule of sorted) {
    if (doesRuleMatch(rule, input)) {
      return {
        rule,
        publicReplyText: pickPublicReplyVariant(rule.public_reply_variants),
      };
    }
  }

  return null;
}
