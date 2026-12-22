/** The Comments page: Send and Skip, one or many, in every state a comment can be in. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { asRequest, campaign, comment, commentRow, db, finish, jobs, meta, pass, rows, sendAll, setting, tenant, useTestApp } from "./setup";
import { NextRequest } from "next/server";
import { GET as list, POST as act } from "@/app/api/admin/comments/route";
import { POST as actOne } from "@/app/api/admin/comments/[id]/route";
import { actOnComment } from "@/lib/comment-actions";

useTestApp();
const NOBODY = "6f1c1d8e-7a7b-4f0e-9a51-2f3b8f1b2c3d";
const post = (body: unknown) => new NextRequest("http://x/api/admin/comments", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
const bulk = async (body: unknown) => { const r = await asRequest(() => act(post(body))); return { status: r.status, ...(await r.json()) }; };
const one = async (id: string, body: unknown) => { const r = await asRequest(() => actOne(post(body), { params: Promise.resolve({ id }) })); return { status: r.status, ...(await r.json()) }; };
const get = async (q = "") => { const r = await list(new NextRequest(`http://x/api/admin/comments${q}`)); return { status: r.status, ...(await r.json()) }; };
const idOf = async (c: string) => (await commentRow(c)).id as string;
/** A comment no campaign matched, as on the live site. */
const skipped = async (c: string, person: string, over = {}) => { await comment(c, person, "nice pic", over); return idOf(c); };

describe("Send on a skipped comment", () => {
  it("sends the campaign picked for it, once, and marks the comment", async () => {
    const r = await campaign();
    const id = await skipped("c1", "p1");
    assert.equal((await bulk({ action: "approve", ids: [id], rule_id: r.id })).done, 1);
    await sendAll();
    assert.equal(meta.dms().length, 1);
    assert.deepEqual([(await commentRow("c1")).status, (await commentRow("c1")).rule_id, (await commentRow("c1")).reason], ["SENT", r.id, null]);
  });
  it("without a campaign it changes nothing and says what to do", async () => {
    const id = await skipped("c1", "p1");
    const res = await bulk({ action: "approve", ids: [id] });
    assert.equal(res.failed, 1);
    assert.match(res.results[0].error, /choose which campaign/i);
    assert.equal((await commentRow("c1")).status, "SKIPPED");
  });
  it("works for one you skipped yourself, and one already answered by you", async () => {
    const r = await campaign({ auto_send: false });
    await comment("c1", "p1");
    assert.equal((await one(await idOf("c1"), { action: "skip" })).status, "SKIPPED");
    assert.equal((await one(await idOf("c1"), { action: "approve" })).status, "QUEUED");
    await comment("c2", "p2", "link", { answeredByShop: true });
    assert.equal((await one(await idOf("c2"), { action: "approve", rule_id: r.id })).status, "QUEUED");
  });
  it("works for a second comment from someone who already has the campaign", async () => {
    await campaign();
    await comment("c1", "p1");
    await comment("c2", "p1");
    await sendAll();
    assert.equal((await one(await idOf("c2"), { action: "approve" })).status, "QUEUED");
    await sendAll();
    assert.equal(meta.dms().length, 2);
  });
  it("starts sending by itself, without waiting for the next scheduled run", async () => {
    const r = await campaign();
    await bulk({ action: "approve", ids: [await skipped("c1", "p1")], rule_id: r.id });
    await finish();
    assert.equal(meta.dms().length, 1);
  });
  it("two quick clicks send one DM", async () => {
    const r = await campaign();
    const id = await skipped("c1", "p1");
    const both = await Promise.all([actOnComment(tenant, id, "approve", r.id), actOnComment(tenant, id, "approve", r.id)]);
    assert.deepEqual(both.map((x) => x.ok).sort(), [false, true]);
    assert.equal((await jobs()).length, 1);
  });
  it("a conversation campaign sends its first step", async () => {
    const { NEXT_NEXT } = await import("./setup");
    const r = await campaign({ flow: NEXT_NEXT });
    await bulk({ action: "approve", ids: [await skipped("c1", "p1")], rule_id: r.id });
    await sendAll();
    assert.equal(meta.dms()[0]!.body.message.attachment.payload.text, "One");
  });
  it("posts the public reply only when that is on", async () => {
    const r = await campaign({ public_reply_variants: ["Sent!"] });
    await bulk({ action: "approve", ids: [await skipped("c1", "p1")], rule_id: r.id });
    await setting("public_reply_enabled = FALSE");
    await bulk({ action: "approve", ids: [await skipped("c2", "p2")], rule_id: r.id });
    await sendAll();
    assert.equal(meta.dms().length, 2);
    assert.equal(meta.publicReplies().length, 1);
  });
  it("works when Instagram gave no person id, only the comment", async () => {
    const r = await campaign();
    const id = await skipped("c1", "p1", { commenterIgsid: null, commenterUsername: null });
    assert.equal((await bulk({ action: "approve", ids: [id], rule_id: r.id })).done, 1);
    await sendAll();
    assert.equal(meta.dms().length, 1);
  });
  it("is refused in plain words when it can't work", async () => {
    const r = await campaign();
    const id = await skipped("c1", "p1");
    assert.match((await one(id, { action: "approve", rule_id: NOBODY })).error, /campaign not found/i);
    await db.query(`UPDATE comments SET commented_at = NOW() - INTERVAL '8 days'`);
    assert.match((await one(id, { action: "approve", rule_id: r.id })).error, /7 days/);
    assert.match((await one(NOBODY, { action: "approve" })).error, /not found/i);
    assert.equal((await jobs()).length, 0);
  });
  it("is refused for a comment that is queued, sent or failed", async () => {
    await campaign();
    await comment("c1", "p1");
    for (const status of ["QUEUED", "SENT", "FAILED"]) {
      await db.query(`UPDATE comments SET status = $1`, [status]);
      const res = await one(await idOf("c1"), { action: "approve" });
      assert.match(res.error, new RegExp(`already ${status}`, "i"));
    }
    assert.equal((await jobs()).length, 1);
  });
  it("says so when Instagram is disconnected, instead of queueing a DM that will fail", async () => {
    const r = await campaign();
    const id = await skipped("c1", "p1");
    await db.query(`UPDATE tenants SET token_status = 'EXPIRED'`);
    for (const res of [await bulk({ action: "approve", ids: [id], rule_id: r.id }), await one(id, { action: "approve", rule_id: r.id })]) {
      assert.equal(res.status, 409);
      assert.match(res.error, /disconnected.*settings/i);
    }
    assert.equal((await commentRow("c1")).status, "SKIPPED");
  });
});

describe("what Send tells you when the DM has to wait", () => {
  const sendOne = async (c: string) => { const r = await campaign(); return bulk({ action: "approve", ids: [await skipped(c, `p${c}`)], rule_id: r.id }); };
  it("nothing when it goes out now", async () => assert.equal((await sendOne("c1")).waiting, null));
  it("sending is paused", async () => {
    await setting("paused = TRUE");
    assert.match((await sendOne("c1")).waiting, /paused/i);
  });
  it("Instagram is holding the account back", async () => {
    await setting("hold_count = 1, hold_until = NOW() + INTERVAL '10 minutes'");
    assert.match((await sendOne("c1")).waiting, /Instagram is limiting/);
  });
});

describe("Send and Skip on several comments", () => {
  it("does what it can and lists the rest", async () => {
    const r = await campaign();
    const a = await skipped("c1", "p1");
    await comment("c2", "p2");
    const res = await bulk({ action: "approve", ids: [a, await idOf("c2"), NOBODY], rule_id: r.id });
    assert.deepEqual([res.done, res.failed], [1, 2]);
    assert.deepEqual(res.results.map((x: { id: string; ok: boolean }) => x.ok), [true, false, false]);
  });
  it("the same comment twice in the list sends one DM", async () => {
    const r = await campaign();
    const a = await skipped("c1", "p1");
    assert.equal((await bulk({ action: "approve", ids: [a, a], rule_id: r.id })).done, 1);
    assert.equal((await jobs()).length, 1);
  });
  it("skip works on waiting comments only, and sends nothing", async () => {
    await campaign({ auto_send: false });
    await comment("c1", "p1");
    const id = await idOf("c1");
    assert.equal((await bulk({ action: "skip", ids: [id] })).done, 1);
    assert.match((await bulk({ action: "skip", ids: [id] })).results[0].error, /already skipped/i);
    assert.equal((await jobs()).length, 0);
  });
  it("bad requests get a sentence, not a crash", async () => {
    for (const body of [{}, { action: "send", ids: [NOBODY] }, { action: "approve" }, { action: "approve", ids: [] }, { action: "approve", ids: "x" },
      { action: "approve", ids: ["nope"] }, { action: "approve", ids: [null] }, { action: "approve", ids: Array(101).fill(NOBODY) }, { action: "approve", ids: [NOBODY], rule_id: "nope" }, "not json", "null", "[]"]) {
      const res = await bulk(body);
      assert.equal(res.status, 400, `${JSON.stringify(body).slice(0, 60)} gave ${res.status}: ${res.error}`);
    }
    assert.equal((await one("nope", { action: "approve" })).status, 400);
    assert.equal((await one(NOBODY, { action: "dance" })).status, 400);
  });
  it("never touches another account's comment", async () => {
    const other = (await rows(`INSERT INTO tenants (ig_account_id, ig_username, access_token_enc, token_status) VALUES ('999', 'other', 'x', 'ACTIVE') RETURNING id`))[0];
    const theirs = (await rows(`INSERT INTO comments (tenant_id, comment_id, text, status, source) VALUES ($1, 'x1', 'link', 'AWAITING_APPROVAL', 'WEBHOOK') RETURNING id`, [other.id]))[0];
    assert.match((await one(theirs.id, { action: "skip" })).error, /not found/i);
    assert.equal((await get()).comments.length, 0);
  });
});

describe("the list", () => {
  it("filters by status and post, with counts for every status", async () => {
    await campaign({ auto_send: false, name: "Prices" });
    await comment("c1", "p1");
    await comment("c2", "p2", "wow", { mediaId: "post2" });
    assert.deepEqual((await get()).counts, { AWAITING_APPROVAL: 1, SKIPPED: 1 });
    assert.deepEqual((await get("?status=SKIPPED")).comments.map((c: { comment_id: string }) => c.comment_id), ["c2"]);
    assert.deepEqual((await get("?media_id=post1")).comments.map((c: { rule_name: string }) => c.rule_name), ["Prices"]);
    assert.equal((await get("?limit=1")).comments.length, 1);
    await pass(1);
    assert.equal((await get(`?before=${new Date(Date.now() - 3_600_000).toISOString()}`)).comments.length, 0);
  });
  it("shows the keyword when the campaign has no name", async () => {
    await campaign({ name: "", auto_send: false });
    await comment("c1", "p1");
    assert.equal((await get()).comments[0].rule_name, "link");
  });
  it("refuses filters it doesn't know", async () => {
    for (const q of ["?status=X", "?media_id=a%20b", "?limit=0", "?limit=201", "?limit=abc", "?before=soon"]) assert.equal((await get(q)).status, 400, q);
  });
});
