/** What goes out: order, pace, retries, and what the owner is told. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as worker from "@/lib/worker";
import { campaign, comment, commentRow, db, dm, jobs, meta, rows, send, tenant, useTestApp } from "./setup";

useTestApp();
const run = (deadline: number) => worker.sendDueMessages(deadline);
const setting = (sql: string) => db.query(`INSERT INTO tenant_settings (tenant_id) VALUES ('${tenant.id}') ON CONFLICT DO NOTHING`).then(() => db.query(`UPDATE tenant_settings SET ${sql}`));
const makeDue = () => db.query(`UPDATE outbound_jobs SET scheduled_for = NOW() WHERE status = 'PENDING'`);
const job = async (type: string) => (await jobs()).find((j) => j.job_type === type);

describe("sending a comment's DM", () => {
  it("DM first, then the public reply, and the comment is marked sent", async () => {
    await campaign({ public_reply_variants: ["Sent you a DM!"] });
    await comment("c1", "p1");
    await send();
    assert.deepEqual(meta.sent.map((s) => s.path.split("/").pop()), ["messages", "replies"]);
    assert.equal((await commentRow("c1")).status, "SENT");
  });
  it("doesn't say 'Sent you a DM' when the DM failed", async () => {
    await campaign({ public_reply_variants: ["Sent you a DM!"] });
    await comment("c1", "p1");
    meta.answer = (c) => (c.path.endsWith("/messages") ? { status: 400, body: { error: { message: "cannot message", code: 10903 } } } : undefined);
    await send();
    assert.equal(meta.publicReplies().length, 0);
    assert.equal((await job("PUBLIC_COMMENT_REPLY")).status, "FAILED");
  });
  it("the public reply waits while the DM is being retried", async () => {
    await campaign({ public_reply_variants: ["Sent you a DM!"] });
    await comment("c1", "p1");
    let n = 0;
    meta.answer = (c) => (c.path.endsWith("/messages") && (n += 1) === 1 ? { status: 400, body: { error: { message: "slow down", code: 4 } } } : undefined);
    await send();
    assert.equal(meta.publicReplies().length, 0);
    await makeDue();
    await send();
    assert.equal(meta.publicReplies().length, 1);
  });
});

describe("when Meta's answer is unclear", () => {
  it("a DM reply cut off halfway is never sent twice", async () => {
    await campaign();
    await dm("m1", "p1", "link");
    meta.answer = () => ({ cutOff: true });
    await send();
    assert.equal((await job("DM_REPLY")).status, "NEEDS_REVIEW");
  });
  it("a first DM that did arrive is shown as sent after the retry", async () => {
    await campaign();
    await comment("c1", "p1");
    let n = 0;
    meta.answer = () => ((n += 1) === 1 ? { cutOff: true } : { status: 400, body: { error: { message: "Activity already replied to", code: 10900 } } });
    await send();
    await makeDue();
    await send();
    assert.equal((await job("PRIVATE_REPLY")).status, "SENT");
    assert.equal((await commentRow("c1")).status, "SENT");
  });
  it("'already replied' on the first try means someone else replied, so it's a failure", async () => {
    await campaign();
    await comment("c1", "p1");
    meta.answer = () => ({ status: 400, body: { error: { message: "Activity already replied to", code: 10900 } } });
    await send();
    assert.equal((await job("PRIVATE_REPLY")).status, "FAILED");
  });
  it("an ended Instagram connection stops sending", async () => {
    await campaign();
    await comment("c1", "p1");
    meta.answer = () => ({ status: 400, body: { error: { message: "expired", code: 190 } } });
    await send();
    assert.equal((await rows(`SELECT token_status FROM tenants`))[0].token_status, "EXPIRED");
  });
});

describe("pace", () => {
  it("many senders at once stay inside the minute limit together", async () => {
    await campaign();
    await setting("pace_per_min = 10");
    for (let i = 0; i < 30; i += 1) await comment(`c${i}`, `p${i}`);
    meta.answer = () => ({ delayMs: 30 });
    await Promise.all(Array.from({ length: 5 }, () => send()));
    assert.ok(meta.dms().length <= 10, `sent ${meta.dms().length}`);
    assert.ok(meta.dms().length >= 5, `sent only ${meta.dms().length}`);
  });
  it("pause holds everything back", async () => {
    await campaign();
    await comment("c1", "p1");
    await setting("paused = TRUE");
    await send();
    assert.equal(meta.sent.length, 0);
    assert.equal((await job("PRIVATE_REPLY")).status, "PENDING");
  });
});

describe("one sending run", () => {
  it("sends the message after a short pause in the same run", async () => {
    const r = await campaign({
      flow: { version: 1, start: "a", steps: [
        { id: "a", blocks: [{ type: "text", text: "Hi", buttons: [{ type: "step", title: "Prices", next: "b" }] }] },
        { id: "b", blocks: [{ type: "text", text: "First" }, { type: "pause", seconds: 1 }, { type: "text", text: "Second" }] },
      ] },
    });
    await dm("m1", "p1", "Prices", `F:${r.id}:b`);
    await run(Date.now() + 5_000);
    assert.deepEqual(meta.to("p1").map((m) => m.body.message.text), ["First", "Second"]);
  });
  it("sends more than ten waiting messages", async () => {
    await campaign();
    await setting("pace_per_min = 12");
    for (let i = 0; i < 12; i += 1) await comment(`c${i}`, `p${i}`);
    await run(Date.now() + 5_000);
    assert.equal(meta.dms().length, 12);
  });
  it("stops in time when Meta is slow, and leaves the rest ready to send", async () => {
    await campaign();
    for (let i = 0; i < 6; i += 1) await comment(`c${i}`, `p${i}`);
    meta.answer = () => ({ delayMs: 200 });
    const started = Date.now();
    await run(started + 500);
    assert.ok(Date.now() - started < 1_500);
    const left = (await jobs()).filter((j) => j.status !== "SENT");
    assert.ok(left.length > 0);
    for (const j of left) assert.deepEqual([j.status, j.attempts], ["PENDING", 0]);
  });
});
