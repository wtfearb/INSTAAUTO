/** The hourly limit, holds when Instagram pushes back, and what the owner is told. */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { campaign, comment, db, dm, jobs, meta, NEXT_NEXT, pass, rows, send, sendAll, setting, tenant, useTestApp } from "./setup";

useTestApp();
const dmsTo = () => meta.dms().map((d) => d.body.recipient.comment_id ?? d.body.recipient.id);
const statuses = async () => (await jobs()).map((j) => j.status);

describe("hourly limit", () => {
  it("starts at 90 an hour", async () => {
    await db.query(`INSERT INTO tenant_settings (tenant_id) VALUES ($1)`, [tenant.id]);
    assert.equal((await rows(`SELECT pace_per_hour FROM tenant_settings`))[0].pace_per_hour, 90);
  });
  it("a reply after a tap doesn't wait behind the comment limit", async () => {
    const r = await campaign({ flow: NEXT_NEXT });
    await setting("pace_per_hour = 1");
    await comment("c1", "p1");
    await comment("c2", "p2");
    await sendAll();
    assert.deepEqual(dmsTo(), ["c1"]);
    await dm("m1", "p1", "Next", `F:${r.id}:s2`);
    await sendAll();
    assert.deepEqual(dmsTo(), ["c1", "p1"]);
  });
  it("replies after taps don't use up the comment limit", async () => {
    const r = await campaign({ flow: NEXT_NEXT });
    await setting("pace_per_hour = 2");
    await comment("c1", "p1");
    await sendAll();
    await dm("m1", "p1", "Next", `F:${r.id}:s2`);
    await comment("c2", "p2");
    await sendAll();
    assert.deepEqual(dmsTo().sort(), ["c1", "c2", "p1"]);
  });
  it("waiting DMs go out oldest first, before newer comments", async () => {
    await campaign({ public_reply_variants: ["Sent!"] });
    await setting("pace_per_hour = 2");
    for (const n of [1, 2, 3, 4, 5]) await comment(`c${n}`, `p${n}`);
    await sendAll();
    await pass(59);
    await sendAll();
    assert.deepEqual(dmsTo(), ["c1", "c2"]);
    await pass(1.5); // a place is free now, and a new comment arrives
    await comment("new", "p9");
    await sendAll();
    assert.deepEqual(dmsTo(), ["c1", "c2", "c3", "c4"]);
    await pass(61);
    await sendAll();
    assert.deepEqual(dmsTo(), ["c1", "c2", "c3", "c4", "c5", "new"]);
  });
  it("a campaign's own limit holds back only that campaign", async () => {
    await campaign({ media_id: "post1", max_per_hour: 1 });
    await campaign({ media_id: "post2" });
    await comment("a1", "p1");
    await comment("a2", "p2");
    await comment("b1", "p3", "link", { mediaId: "post2" });
    await sendAll();
    assert.deepEqual(dmsTo().sort(), ["a1", "b1"]);
  });
});

const refuse = (code: number, error_subcode?: number, status = 400) => ({ status, body: { error: { message: "refused", code, error_subcode } } });
const hold = async () => (await rows(`SELECT hold_count, hold_kind, ROUND(EXTRACT(EPOCH FROM hold_until - NOW()) / 60)::int AS minutes FROM tenant_settings`))[0];
const ARCHIVED = [100, 2534001] as const;

describe("when Instagram says 'too fast'", () => {
  for (const code of [4, 17, 32, 368, 613, 80002]) {
    it(`code ${code}: one try, everything waits 15 minutes, nothing fails`, async () => {
      const r = await campaign({ flow: NEXT_NEXT });
      for (const n of [1, 2, 3]) await comment(`c${n}`, `p${n}`);
      await dm("m1", "p9", "Next", `F:${r.id}:s2`);
      let calls = 0;
      meta.answer = () => ((calls += 1), refuse(code));
      await sendAll();
      assert.equal(calls, 1);
      assert.deepEqual([...new Set(await statuses())], ["PENDING"]);
      assert.deepEqual(await hold(), { hold_count: 1, hold_kind: "ALL", minutes: 15 });
      meta.answer = null;
      await pass(16);
      await sendAll();
      assert.deepEqual([...new Set(await statuses())], ["SENT"]);
      assert.equal((await hold()).hold_count, 0);
    });
  }
  it("after a hold one message goes first; if it's refused the hold gets longer", async () => {
    await campaign();
    for (const n of [1, 2, 3, 4]) await comment(`c${n}`, `p${n}`);
    let calls = 0;
    meta.answer = () => ((calls += 1), refuse(613));
    await sendAll();
    for (const minutes of [30, 60, 60]) {
      await pass(61);
      calls = 0;
      await Promise.all([send(), send(), send()]);
      assert.equal(calls, 1);
      assert.equal((await hold()).minutes, minutes);
    }
    assert.deepEqual([...new Set(await statuses())], ["PENDING"]);
  });
  for (const [what, code, sub] of [["deleted their comment", 100, 33], ["archived the chat", ...ARCHIVED]] as const) {
    it(`the hold ends even if the first message is for someone who ${what}`, async () => {
      await campaign();
      for (const n of [1, 2, 3]) await comment(`c${n}`, `p${n}`);
      meta.answer = () => refuse(613);
      await sendAll();
      await pass(16);
      meta.answer = (c) => (c.body?.recipient?.comment_id === "c1" ? refuse(code, sub) : undefined);
      await sendAll();
      assert.deepEqual(dmsTo(), ["c2", "c3"]);
      assert.equal((await hold()).hold_count, 0);
    });
  }
  it("two senders refused at the same moment count as one hold", async () => {
    await campaign();
    for (const n of [1, 2]) await comment(`c${n}`, `p${n}`);
    meta.answer = () => ({ ...refuse(4), delayMs: 100 });
    await Promise.all([send(1), send(1)]);
    assert.deepEqual(await hold(), { hold_count: 1, hold_kind: "ALL", minutes: 15 });
  });
});

describe("when Instagram blocks DMs to commenters", () => {
  it("three people refused in a row: the rest wait and everyone gets it later", async () => {
    await campaign({ public_reply_variants: ["Sent you a DM!"] });
    for (let i = 0; i < 9; i += 1) await comment(`c${i}`, `p${i}`);
    let calls = 0;
    meta.answer = (c) => (c.path.endsWith("/messages") ? ((calls += 1), refuse(...ARCHIVED)) : undefined);
    await sendAll();
    assert.equal(calls, 3);
    assert.deepEqual([...new Set(await statuses())], ["PENDING"]);
    assert.deepEqual(await hold(), { hold_count: 1, hold_kind: "COMMENT_DMS", minutes: 30 });
    meta.answer = null;
    await pass(31);
    await sendAll();
    await pass(6);
    await sendAll();
    assert.deepEqual([...new Set(await statuses())], ["SENT"]);
    assert.equal(meta.dms().length, 9);
  });
  it("replies after a tap still go out during that hold", async () => {
    const r = await campaign({ flow: NEXT_NEXT });
    for (const n of [1, 2, 3]) await comment(`c${n}`, `p${n}`);
    meta.answer = () => refuse(...ARCHIVED);
    await sendAll();
    meta.answer = null;
    await dm("m1", "p9", "Next", `F:${r.id}:s2`);
    await sendAll();
    assert.deepEqual(dmsTo(), ["p9"]);
    assert.equal((await hold()).hold_count, 1);
  });
  it("one person who archived the chat is only about them: tried once more, then failed", async () => {
    await campaign();
    for (const n of [1, 2, 3, 4]) await comment(`c${n}`, `p${n}`);
    let calls = 0;
    meta.answer = (c) => (c.body?.recipient?.comment_id === "c2" ? ((calls += 1), refuse(...ARCHIVED)) : undefined);
    await sendAll();
    await pass(11);
    await sendAll();
    assert.equal(calls, 2);
    assert.deepEqual((await jobs()).map((j) => j.status).sort(), ["FAILED", "SENT", "SENT", "SENT"]);
    assert.equal((await rows(`SELECT hold_count FROM tenant_settings`))[0].hold_count, 0);
  });
  it("one bad chat can't keep the hold going: someone else is tried first next time", async () => {
    await campaign();
    for (const n of [1, 2, 3, 4, 5, 6]) await comment(`c${n}`, `p${n}`);
    meta.answer = () => refuse(...ARCHIVED);
    await sendAll();
    await pass(31);
    const tried: string[] = [];
    meta.answer = (c) => (tried.push(c.body?.recipient?.comment_id), refuse(...ARCHIVED));
    await sendAll();
    await pass(61);
    await sendAll();
    assert.equal(tried.length, 2);
    assert.notEqual(tried[0], tried[1]);
  });
});

const mails = () => rows(`SELECT to_email, subject, body FROM email_outbox ORDER BY created_at`);
const warnings = async () => {
  const { GET } = await import("@/app/api/admin/health/route");
  return ((await (await GET()).json()) as { warnings: string[] }).warnings;
};

describe("telling the owner", () => {
  before(() => { process.env.OWNER_EMAIL = "owner@example.com"; });
  after(() => { delete process.env.OWNER_EMAIL; });
  const fillUp = async () => {
    await campaign();
    await setting("pace_per_hour = 2");
    for (const n of [1, 2, 3, 4, 5]) await comment(`c${n}`, `p${n}`);
    await sendAll();
  };

  it("one email when the hourly limit is reached: how many wait, how long, where to change it", async () => {
    await fillUp();
    await pass(3);
    await sendAll();
    const sent = await mails();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to_email, "owner@example.com");
    assert.match(sent[0].subject, /3 DMs are waiting/);
    assert.match(sent[0].body, /hourly limit of 2/);
    assert.match(sent[0].body, /in about 2 hours/);
    assert.match(sent[0].body, /https:\/\/app\.example\/admin#settings/);
    assert.match(sent[0].body, /block/);
  });
  it("the next email comes only after 6 hours", async () => {
    await fillUp();
    await setting("pace_per_hour = 1");
    await pass(350);
    for (const n of [6, 7]) await comment(`c${n}`, `p${n}`);
    await sendAll();
    assert.equal((await mails()).length, 1);
    await pass(11);
    await sendAll();
    assert.equal((await mails()).length, 2);
  });
  it("no email while everything goes out", async () => {
    await campaign();
    await comment("c1", "p1");
    await sendAll();
    assert.equal((await mails()).length, 0);
  });
  it("an email when Instagram is the one holding things back", async () => {
    await campaign();
    for (const n of [1, 2]) await comment(`c${n}`, `p${n}`);
    meta.answer = (c) => (c.method === "POST" ? refuse(613) : undefined);
    await sendAll();
    const sent = await mails();
    assert.equal(sent.length, 1);
    assert.match(sent[0].subject, /Instagram is limiting @my_shop/);
    assert.match(sent[0].body, /2 DMs are waiting/);
    assert.match(sent[0].body, /in about 15 minutes/);
  });
  it("a failed email doesn't stop the DMs, and is tried again later", async () => {
    process.env.MAIL_MODE = "ses"; // not connected, so it always fails
    try {
      await fillUp();
      assert.equal(meta.dms().length, 2);
    } finally {
      process.env.MAIL_MODE = "log";
    }
    await pass(16);
    await sendAll();
    assert.equal((await mails()).length, 1);
  });
  it("the admin page says the same, until the queue is empty", async () => {
    await fillUp();
    assert.ok((await warnings()).some((w) => /Hourly limit of 2 reached: 3 DMs are waiting.*about 2 hours.*Settings/.test(w)));
    meta.answer = (c) => (c.method === "POST" ? refuse(4) : undefined);
    await pass(61);
    await sendAll();
    assert.ok((await warnings()).some((w) => /Instagram is limiting this account: 3 DMs are waiting.*about 15 minutes/.test(w)));
    meta.answer = null;
    for (let i = 0; i < 4; i += 1) { await pass(61); await sendAll(); }
    assert.ok(!(await warnings()).some((w) => /waiting/.test(w)));
  });
});
