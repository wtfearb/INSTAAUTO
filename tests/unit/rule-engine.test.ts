import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AutomationRuleRow, MatchType } from "@/db/types";
import { doesRuleMatch, evaluateRules, pickPublicReplyVariant } from "@/lib/rule-engine";

const rule = (match_type: MatchType, trigger_keyword: string, extra: Partial<AutomationRuleRow> = {}) =>
  ({ id: "r", is_active: true, media_id: null, match_type, trigger_keyword, public_reply_variants: [], created_at: "2026-01-01T00:00:00Z", ...extra }) as AutomationRuleRow;
const hit = (r: AutomationRuleRow, text: string, mediaId: string | null = "m1") => doesRuleMatch(r, { text, mediaId });

describe("matching a comment", () => {
  it("contains, exact, starts with, any", () => {
    assert.ok(hit(rule("CONTAINS", "Link"), "send LINK please"));
    assert.ok(!hit(rule("CONTAINS", "link"), "price?"));
    assert.ok(hit(rule("EXACT", "link"), "  Link "));
    assert.ok(!hit(rule("EXACT", "link"), "link pls"));
    assert.ok(hit(rule("STARTS_WITH", "link"), "link pls"));
    assert.ok(!hit(rule("STARTS_WITH", "link"), "the link"));
    assert.ok(hit(rule("ANY", "*"), "😍"));
    assert.ok(!hit(rule("ANY", "*"), "   "));
  });
  it("works in Indian languages", () => {
    assert.ok(hit(rule("CONTAINS", "ధర"), "దీని ధర ఎంత?"));
    assert.ok(hit(rule("EXACT", "कीमत"), "कीमत"));
  });
  it("patterns: a broken one never matches and never crashes", () => {
    assert.ok(hit(rule("REGEX", "pric(e|ing)"), "PRICING?"));
    assert.ok(!hit(rule("REGEX", "("), "("));
  });
  it("several keywords separated by commas each count", () => {
    for (const t of ["what's the price", "LINK pls"]) assert.ok(hit(rule("CONTAINS", "link, price"), t), t);
    assert.ok(hit(rule("EXACT", "link, price"), "Price"));
    assert.ok(hit(rule("STARTS_WITH", "link,price"), "price of this?"));
    assert.ok(!hit(rule("CONTAINS", "link, price"), "lovely"));
  });
  it("a stray comma does not match everything", () => {
    assert.ok(!hit(rule("CONTAINS", "link,"), "lovely"));
    assert.ok(!hit(rule("CONTAINS", ","), "lovely"));
  });
  it("only its own post, only while switched on", () => {
    assert.ok(!hit(rule("ANY", "*", { media_id: "m2" }), "hi"));
    assert.ok(!hit(rule("ANY", "*", { media_id: "m2" }), "hi", null));
    assert.ok(!hit(rule("ANY", "*", { is_active: false }), "hi"));
  });
});

describe("choosing between campaigns", () => {
  it("a campaign for this post wins over one for all posts, then the newest", () => {
    const all = rule("ANY", "*", { id: "all", created_at: "2026-03-01T00:00:00Z" });
    const post = rule("ANY", "*", { id: "post", media_id: "m1" });
    const newer = rule("ANY", "*", { id: "newer", created_at: "2026-04-01T00:00:00Z" });
    assert.equal(evaluateRules([all, post, newer], { text: "x", mediaId: "m1" })?.rule.id, "post");
    assert.equal(evaluateRules([all, post, newer], { text: "x", mediaId: "m9" })?.rule.id, "newer");
    assert.equal(evaluateRules([], { text: "x", mediaId: "m9" }), null);
  });
  it("public reply comes from the non-empty lines", () => {
    assert.equal(pickPublicReplyVariant(["", "  Sent! "]), "Sent!");
    assert.equal(pickPublicReplyVariant([]), null);
    assert.equal(pickPublicReplyVariant(null), null);
  });
});
