/** Which campaign the Comments page offers for a comment. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { campaignFor } from "@/lib/campaign-choice";

const rule = (id: string, over: object = {}) => ({ id, media_id: null, is_active: true, starts_at: null, ends_at: null, ...over });
const comment = (over: object = {}) => ({ rule_id: null, media_id: "post1", ...over });
const hour = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

describe("campaignFor", () => {
  it("keeps the campaign the comment matched, even one that is off now", () => {
    assert.equal(campaignFor(comment({ rule_id: "b" }), [rule("a"), rule("b", { is_active: false })]), "b");
  });
  it("offers the only campaign that covers the post", () => {
    assert.equal(campaignFor(comment(), [rule("a", { media_id: "post2" }), rule("b", { media_id: "post1" })]), "b");
    assert.equal(campaignFor(comment(), [rule("a")]), "a");
    assert.equal(campaignFor(comment(), [rule("a", { media_id: "*" })]), "a");
    assert.equal(campaignFor(comment(), [rule("a", { media_id: "" })]), "a");
  });
  it("leaves the choice open when several fit, or none does", () => {
    assert.equal(campaignFor(comment(), [rule("a"), rule("b", { media_id: "post1" })]), "");
    assert.equal(campaignFor(comment(), [rule("a", { media_id: "post2" })]), "");
    assert.equal(campaignFor(comment(), []), "");
  });
  it("doesn't offer one that is off, over or not started", () => {
    assert.equal(campaignFor(comment(), [rule("a", { is_active: false })]), "");
    assert.equal(campaignFor(comment(), [rule("a", { ends_at: hour(-1) })]), "");
    assert.equal(campaignFor(comment(), [rule("a", { starts_at: hour(1) })]), "");
    assert.equal(campaignFor(comment(), [rule("a", { starts_at: hour(-1), ends_at: hour(1) }), rule("b", { is_active: false })]), "a");
  });
  it("a matched campaign that was deleted counts as none", () => {
    assert.equal(campaignFor(comment({ rule_id: "gone" }), [rule("a")]), "a");
  });
});
