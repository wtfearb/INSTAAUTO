/** The admin and public APIs, called directly. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import { POST as createRule } from "@/app/api/rules/route";
import { DELETE as deleteRule, PATCH as editRule } from "@/app/api/rules/[id]/route";
import { POST as retryJob } from "@/app/api/jobs/[id]/retry/route";
import { POST as start } from "@/app/api/client/start/route";
import { issueLoginCode, verifyLoginCode, clientForSession } from "@/lib/clients";
import { campaign, comment, jobs, rows, useTestApp } from "./setup";

useTestApp();
const req = (method: string, body?: unknown) =>
  new NextRequest("http://x/api", { method, headers: { "x-forwarded-for": "9.9.9.9" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const edit = async (id: string, body: unknown) => {
  const res = await editRule(req("PATCH", body), at(id));
  return { status: res.status, json: await res.json() };
};
const BASE = { name: "A", match_type: "CONTAINS", trigger_keyword: "link", dm_text: "Hi" };

describe("saving a campaign", () => {
  it("new campaigns are checked", async () => {
    const make = async (b: object) => (await createRule(req("POST", { ...BASE, ...b }))).status;
    assert.equal(await make({}), 201);
    assert.equal(await make({ trigger_keyword: "" }), 400);
    assert.equal(await make({ match_type: "REGEX", trigger_keyword: "(" }), 400);
    assert.equal(await make({ followup_text: "More" }), 400);
    assert.equal(await make({ dm_text: "क".repeat(400) }), 400);
    assert.equal(await make({ quick_reply_label: "Go", followup_text: "क".repeat(400) }), 400);
  });
  it("edits get the same checks, in plain words", async () => {
    const r = await campaign();
    for (const [body, words] of [
      [{ match_type: "CONTAINS", trigger_keyword: "" }, /keyword/i],
      [{ trigger_keyword: null }, /keyword/i],
      [{ match_type: "REGEX", trigger_keyword: "(" }, /pattern/i],
      [{ match_type: "REGEX", trigger_keyword: null }, /keyword/i],
      [{ followup_text: "More", quick_reply_label: null }, /button label/i],
      [{ is_active: null }, /true or false/i],
      [{ dm_text: "क".repeat(400) }, /too long/i],
    ] as const) {
      const res = await edit(r.id, body);
      assert.equal(res.status, 400, `${JSON.stringify(body).slice(0, 60)} gave ${res.status} ${res.json.error}`);
      assert.match(res.json.error, words);
    }
  });
  it("the phrase switch is on for a new campaign, and can be turned off", async () => {
    const made = (await (await createRule(req("POST", BASE))).json()) as { rule: { id: string; match_phrases: boolean } };
    assert.equal(made.rule.match_phrases, true);
    assert.equal((await edit(made.rule.id, { match_phrases: false })).json.rule.match_phrases, false);
    assert.equal((await edit(made.rule.id, { match_phrases: null })).status, 400);
  });
  it("counts the link that is added by itself when the text has no {link}", async () => {
    const text = "క".repeat(320); // 960 bytes: fits alone, not with a link after it
    const make = async (b: object) => (await createRule(req("POST", { ...BASE, dm_text: text, ...b }))).status;
    assert.equal(await make({}), 201);
    assert.equal(await make({ destination_url: "https://shop.example/" }), 400);
    const r = await campaign({ dm_text: text });
    assert.equal((await edit(r.id, { destination_url: "https://shop.example/" })).status, 400);
    assert.equal((await edit(r.id, { is_active: false })).status, 200);
  });
  it("good edits still work", async () => {
    const r = await campaign();
    assert.equal((await edit(r.id, { is_active: false })).json.rule.is_active, false);
    assert.equal((await edit(r.id, { match_type: "ANY", trigger_keyword: "*" })).status, 200);
    assert.equal((await edit(r.id, { quick_reply_label: "Go", followup_text: "More" })).status, 200);
    assert.equal((await edit(r.id, { quick_reply_label: null, followup_text: null })).status, 200);
  });
  it("a broken address is 'not found' or 'not valid', never a crash", async () => {
    assert.equal((await edit("nope", { name: "x" })).status, 400);
    assert.equal((await deleteRule(req("DELETE"), at("nope"))).status, 400);
    assert.equal((await retryJob(req("POST"), at("nope"))).status, 400);
    assert.equal((await deleteRule(req("DELETE"), at("6f1c1d8e-7a7b-4f0e-9a51-2f3b8f1b2c3d"))).status, 404);
  });
  it("only a failed message can be retried", async () => {
    await campaign();
    await comment("c1", "p1");
    const j = (await jobs())[0];
    assert.equal((await retryJob(req("POST"), at(j.id))).status, 409);
  });
});

describe("start form", () => {
  const form = { business_name: "Hampers", contact_name: "Asha", email: "asha@example.com", instagram_handle: "@hampers", sells: "gifts" };
  it("typing mistakes don't lock a person out", async () => {
    for (let i = 0; i < 8; i += 1) assert.equal((await start(req("POST", { ...form, phone: "x" }))).status, 400);
    assert.equal((await start(req("POST", form))).status, 200);
  });
  it("real requests are still limited", async () => {
    const seen: number[] = [];
    for (let i = 0; i < 6; i += 1) seen.push((await start(req("POST", { ...form, email: `a${i}@example.com` }))).status);
    assert.deepEqual(seen, [200, 200, 200, 200, 200, 429]);
  });
  it("sign-in code works once and only for its owner", async () => {
    await start(req("POST", form));
    await issueLoginCode("asha@example.com");
    const mail = (await rows(`SELECT body FROM email_outbox WHERE subject LIKE '%sign-in code%'`))[0].body;
    const code = /code is (\d{6})/.exec(mail)![1]!;
    assert.equal(await verifyLoginCode("other@example.com", code), null);
    assert.equal(await verifyLoginCode("asha@example.com", code === "000000" ? "111111" : "000000"), null);
    const session = await verifyLoginCode("asha@example.com", code);
    assert.equal((await clientForSession(session))?.business_name, "Hampers");
    assert.equal(await verifyLoginCode("asha@example.com", code), null);
  });
});
