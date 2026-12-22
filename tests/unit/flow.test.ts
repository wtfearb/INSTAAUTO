import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildStepMessages, parseFlow, parseStepPayload, stepForTapText, stepPayload } from "@/lib/flow";
import { InputError } from "@/lib/validate";

const RULE = "6f1c1d8e-7a7b-4f0e-9a51-2f3b8f1b2c3d";
const one = (block: Record<string, unknown>) => ({ version: 1, start: "a", steps: [{ id: "a", blocks: [block] }] });
const two = (block: Record<string, unknown>) => ({
  version: 1, start: "a",
  steps: [{ id: "a", blocks: [{ type: "text", text: "hi", buttons: [{ type: "step", title: "Go", next: "b" }] }] }, { id: "b", blocks: [block] }],
});
const refused = (raw: unknown, words: RegExp) => assert.throws(() => parseFlow(raw), (e: unknown) => e instanceof InputError && words.test(e.message));
const link = [{ type: "link", title: "Open" }];

describe("saving a conversation", () => {
  it("keeps text at Instagram's limit and refuses one character more", () => {
    parseFlow(one({ type: "text", text: "a".repeat(640), buttons: link }));
    refused(one({ type: "text", text: "a".repeat(641), buttons: link }), /640/);
  });
  it("counts the person's name, which is filled in later", () => {
    // Instagram names go up to 30 letters, so "{name}" can become 31 characters.
    refused(one({ type: "text", text: `${"a".repeat(630)} {name}`, buttons: link }), /name/i);
    refused(one({ type: "cards", cards: [{ title: `${"a".repeat(70)} {name}` }] }), /name/i);
    refused(one({ type: "cards", cards: [{ title: "ok", subtitle: `${"a".repeat(70)} {name}` }] }), /name/i);
    parseFlow(one({ type: "text", text: `${"a".repeat(600)} {name}`, buttons: link }));
  });
  it("refuses plain text over Instagram's 1000 bytes (Hindi and Telugu use 3 bytes a letter)", () => {
    refused(one({ type: "text", text: "क".repeat(400) }), /too long/i);
    parseFlow(one({ type: "text", text: "क".repeat(300) }));
    refused(two({ type: "text", text: "😍".repeat(300) }), /too long/i);
  });
  it("text with buttons is limited by characters, not bytes", () => {
    parseFlow(one({ type: "text", text: "క".repeat(600), buttons: link }));
  });
  it("refuses broken structure", () => {
    refused(one({ type: "text", text: " " }), /empty/);
    refused(one({ type: "text", text: "x", buttons: [{ type: "step", title: "Go", next: "zz" }] }), /does not exist/);
    refused(one({ type: "text", text: "x", buttons: [...link, ...link, ...link, ...link] }), /up to 3/);
    refused(one({ type: "image", url: "http://x.example/a.png" }), /https/);
    refused({ steps: [] }, /at least one step/);
    refused(null, /not valid/);
  });
});

describe("taps", () => {
  const flow = parseFlow(two({ type: "text", text: "x", quick_replies: [{ title: "Next", next: "a" }] }));
  it("payload round-trips; anything else is ignored", () => {
    assert.deepEqual(parseStepPayload(stepPayload(RULE, "b")), { ruleId: RULE, stepId: "b" });
    for (const bad of [null, "", "F:", "F:x:b", `F:${RULE}:`, `F:${RULE}:a b`, `F:${"-".repeat(36)}:b`]) assert.equal(parseStepPayload(bad), null, String(bad));
  });
  it("words only match a button of the last step", () => {
    assert.equal(stepForTapText(flow, "a", " go "), "b");
    assert.equal(stepForTapText(flow, "b", "Go"), null);
    assert.equal(stepForTapText(flow, null, "Go"), "b");
    assert.equal(stepForTapText(flow, "gone", "Go"), null);
  });
});

describe("building messages", () => {
  it("one campaign link per step, pauses add up, no link means no button", async () => {
    const flow = parseFlow(two({ type: "text", text: "Hi {name} {link}", buttons: link }));
    flow.steps[1]!.blocks.push({ type: "pause", seconds: 2 }, { type: "text", text: "Bye" });
    let made = 0;
    const out = await buildStepMessages(flow, "b", { ruleId: RULE, username: "asha", makeLink: async () => `L${(made += 1)}` });
    assert.equal(made, 1);
    assert.deepEqual(out.map((m) => m.delaySeconds), [0, 2]);
    const none = await buildStepMessages(flow, "b", { ruleId: RULE, username: null, makeLink: async () => null });
    assert.deepEqual(none[0]!.message, { text: "Hi there" });
  });
});
