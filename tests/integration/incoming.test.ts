/** What comes in: comments, DMs, button taps, and the minute-by-minute checks. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pollInbox } from "@/lib/inbox-poller";
import { pollTenant } from "@/lib/poller";
import { campaign, comment, commentRow, db, dm, IG, jobs, meta, NEXT_NEXT, rows, send, sendAll, tenant, useTestApp } from "./setup";

useTestApp();
const tap = (rule: { id: string }, step: string) => `F:${rule.id}:${step}`;
/** The inbox as Meta shows it: same tap, different message id, time in whole seconds, no payload. */
function inbox(person: string, messages: { id: string; text: string; at: number }[]) {
  const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "+0000");
  meta.answer = (c) => {
    if (c.path.includes("/conversations")) {
      return { body: { data: [{ id: "chat", updated_time: iso(Date.now()), participants: { data: [{ id: IG }, { id: person }] } }] } };
    }
    if (c.path.startsWith("/chat")) {
      return { body: { messages: { data: messages.map((m) => ({ id: m.id, message: m.text, created_time: iso(m.at), from: { id: person } })) } } };
    }
  };
}

describe("comments", () => {
  it("same comment twice sends one DM", async () => {
    await campaign();
    const both = await Promise.all([comment("c1", "p1"), comment("c1", "p1")]);
    assert.deepEqual(both.map((b) => b.status).sort(), ["duplicate", "enqueued"]);
    assert.equal((await jobs()).length, 1);
  });
  it("never answers the shop's own comments", async () => {
    await campaign({ match_type: "ANY" });
    assert.equal((await comment("c1", IG)).status, "ignored_self");
    assert.equal((await comment("c2", "other", "x", { commenterUsername: "My_Shop" })).status, "ignored_self");
    assert.equal((await comment("c3", "p", "x", { igAccountId: "someone_else" })).status, "ignored_unknown_tenant");
  });
  it("respects start and end times and the 7-day limit", async () => {
    await campaign({ starts_at: new Date(Date.now() + 60_000) });
    await campaign({ ends_at: new Date(Date.now() - 60_000) });
    assert.equal((await comment("c1", "p1")).status, "no_rule_matched");
    await campaign();
    assert.equal((await comment("c2", "p1", "link", { commentedAt: new Date(Date.now() - 8 * 86_400_000).toISOString() })).status, "skipped");
  });
  it("one DM per person, even for two comments at the same moment", async () => {
    await campaign();
    const all = await Promise.all(["a", "b", "c", "d"].map((c) => comment(c, "p1")));
    assert.equal(all.filter((o) => o.status === "enqueued").length, 1);
    assert.equal((await comment("e", "p2")).status, "enqueued");
  });
  it("one DM per person also holds while a comment waits for approval", async () => {
    await campaign({ auto_send: false });
    assert.equal((await comment("c1", "p1")).status, "awaiting_approval");
    assert.equal((await comment("c2", "p1")).status, "skipped");
  });
  it("a person can get every DM when the campaign allows it", async () => {
    await campaign({ once_per_user: false });
    assert.equal((await comment("c1", "p1")).status, "enqueued");
    assert.equal((await comment("c2", "p1")).status, "enqueued");
  });
});

describe("what people write", () => {
  it("a wrong spelling, then a new comment with the right one: one DM", async () => {
    await campaign();
    assert.equal((await comment("c1", "p1", "lenk")).status, "no_rule_matched");
    assert.equal((await comment("c2", "p1", "link")).status, "enqueued");
    assert.equal((await comment("c3", "p2", "lnik")).status, "enqueued");
    assert.equal((await comment("c4", "p2", "link")).status, "skipped");
  });
  it("'i want it' gets the DM only when the campaign's phrase switch is on, and only for comments", async () => {
    const r = await campaign();
    assert.equal((await comment("c1", "p1", "i want it 😍")).status, "no_rule_matched");
    await db.query(`UPDATE automation_rules SET match_phrases = TRUE WHERE id = $1`, [r.id]);
    assert.equal((await comment("c2", "p1", "kaha milega?")).status, "enqueued");
    assert.equal((await comment("c3", "p2", "nice post")).status, "no_rule_matched");
    assert.equal((await dm("m1", "p3", "i want it")).status, "no_rule_matched");
  });
});

describe("comments the shop already answered by hand", () => {
  /** One post whose comments Meta lists as given; `refuseReplies` is an account that can't list replies. */
  const post = (comments: object[], refuseReplies = false) => {
    meta.answer = (c) => {
      if (c.path.includes("/post1/comments")) {
        if (refuseReplies && decodeURIComponent(c.path).includes("replies")) {
          return { status: 400, body: { error: { message: "Please reduce the amount of data", code: 1 } } };
        }
        return { body: { data: comments } };
      }
      if (c.path.includes("/media")) return { body: { data: [{ id: "post1", comments_count: comments.length }] } };
    };
  };
  const written = (id: string, person: string, repliers: string[] = []) => ({
    id, text: "link", timestamp: new Date().toISOString(), from: { id: person, username: person },
    ...(repliers.length ? { replies: { data: repliers.map((r) => ({ id: `${id}-${r}`, from: { id: r } })) } } : {}),
  });

  it("get no DM; a reply from someone else doesn't count", async () => {
    await campaign({ media_id: "post1" });
    post([written("c1", "p1", ["p7", IG]), written("c2", "p2", ["p7"]), written("c3", "p3")]);
    await pollTenant(tenant);
    assert.deepEqual((await jobs()).map((j) => j.recipient_ref).sort(), ["c2", "c3"]);
    const c1 = await commentRow("c1");
    assert.deepEqual([c1.status, c1.reason], ["SKIPPED", "Already answered by you"]);
  });
  it("don't stop the person's next comment from getting the DM", async () => {
    await campaign({ media_id: "post1" });
    post([written("c1", "p1", [IG])]);
    await pollTenant(tenant);
    assert.equal((await comment("c2", "p1")).status, "enqueued");
  });
  it("if Meta won't list the replies, comments are still read", async () => {
    await campaign({ media_id: "post1" });
    post([written("c1", "p1")], true);
    assert.equal((await pollTenant(tenant)).enqueued, 1);
  });
});

describe("a new comment after a deleted one", () => {
  const gone = () => ({ status: 400, body: { error: { message: "Object does not exist", code: 100, error_subcode: 33 } } });
  it("the newest comment gets the DM, once", async () => {
    await campaign({ public_reply_variants: ["Sent!"] });
    await comment("c1", "p1");
    await comment("c2", "p1");
    await comment("c3", "p1");
    meta.answer = (c) => (c.body?.recipient?.comment_id === "c1" ? gone() : undefined);
    await sendAll();
    assert.deepEqual(meta.dms().map((d) => d.body.recipient.comment_id), ["c3"]);
    assert.equal(meta.publicReplies().length, 1);
    assert.deepEqual([(await commentRow("c1")).status, (await commentRow("c2")).status, (await commentRow("c3")).status], ["FAILED", "SKIPPED", "SENT"]);
  });
  it("only a clear refusal of that comment counts, not one that had arrived or a closed account", async () => {
    await campaign();
    for (const code of [10900, 190]) {
      await comment(`a${code}`, `p${code}`);
      await comment(`b${code}`, `p${code}`);
      meta.answer = () => ({ status: 400, body: { error: { message: "x", code } } });
      await sendAll();
      assert.equal((await commentRow(`b${code}`)).status, "SKIPPED");
    }
  });
  it("nothing goes out for a campaign that was switched off meanwhile", async () => {
    await campaign();
    await comment("c1", "p1");
    await comment("c2", "p1");
    await db.query(`UPDATE automation_rules SET is_active = FALSE`);
    meta.answer = gone;
    await sendAll();
    assert.equal((await jobs()).length, 1);
  });
});

describe("button taps", () => {
  it("a double tap sends the step once", async () => {
    const r = await campaign({ flow: NEXT_NEXT });
    await comment("c1", "p1");
    assert.equal((await dm("m1", "p1", "Next", tap(r, "s2"))).status, "enqueued");
    assert.equal((await dm("m2", "p1", "Next", tap(r, "s2"))).status, "skipped");
  });
  it("a tap already answered live is not read again from the inbox as the next button", async () => {
    const r = await campaign({ flow: NEXT_NEXT });
    await comment("c1", "p1");
    const at = Date.now() - 20_000;
    await dm("webhook-id", "p1", "Next", tap(r, "s2"), at);
    inbox("p1", [{ id: "inbox-id", text: "Next", at }]);
    const s = await pollInbox(tenant);
    assert.equal(s.enqueued, 0);
    assert.deepEqual((await jobs()).filter((j) => j.payload.kind === "FLOW_STEP").map((j) => j.payload.step_id), ["s2"]);
  });
  it("a late webhook for a tap the inbox check already answered sends nothing more", async () => {
    const r = await campaign({ flow: NEXT_NEXT });
    await comment("c1", "p1");
    const at = Date.now() - 50_000;
    inbox("p1", [{ id: "inbox-id", text: "Next", at }]);
    assert.equal((await pollInbox(tenant)).enqueued, 1);
    await db.query(`UPDATE outbound_jobs SET created_at = NOW() - INTERVAL '40 seconds'`);
    assert.equal((await dm("webhook-id", "p1", "Next", tap(r, "s2"), at)).status, "duplicate");
  });
  it("a second, later tap whose webhook got lost is still answered from the inbox", async () => {
    const r = await campaign({ flow: NEXT_NEXT });
    await comment("c1", "p1");
    const first = Date.now() - 40_000;
    await dm("w1", "p1", "Next", tap(r, "s2"), first);
    inbox("p1", [{ id: "i1", text: "Next", at: first }, { id: "i2", text: "Next", at: first + 20_000 }]);
    await pollInbox(tenant);
    assert.deepEqual((await jobs()).filter((j) => j.payload.kind === "FLOW_STEP").map((j) => j.payload.step_id), ["s2", "s3"]);
  });
  it("a tap with a broken campaign id is ignored, not an error", async () => {
    assert.equal((await dm("m1", "p1", "hello", "RULE:not-an-id")).status, "no_rule_matched");
  });
});

describe("keywords sent as a DM", () => {
  it("gets the campaign's DM", async () => {
    await campaign();
    assert.equal((await dm("m1", "p1", "link please")).status, "enqueued");
  });
  it("a campaign that waits for approval never sends by itself", async () => {
    await campaign({ auto_send: false });
    assert.equal((await dm("m1", "p1", "link please")).status, "skipped");
    assert.equal((await jobs()).length, 0);
  });
  it("one DM per person holds for DMs, plain and conversation", async () => {
    await campaign({ match_type: "ANY" });
    assert.equal((await dm("m1", "p1", "hello")).status, "enqueued");
    assert.equal((await dm("m2", "p1", "do you have red?")).status, "skipped");
    await db.query(`UPDATE automation_rules SET flow = $1`, [JSON.stringify(NEXT_NEXT)]);
    assert.equal((await dm("m3", "p2", "hello")).status, "enqueued");
    assert.equal((await dm("m4", "p2", "do you have red?")).status, "skipped");
  });
  it("someone who already got it from a comment isn't sent it again", async () => {
    await campaign();
    await comment("c1", "p1");
    assert.equal((await dm("m1", "p1", "link please")).status, "skipped");
  });
  it("no button when there is nothing behind it", async () => {
    await campaign({ quick_reply_label: "Send details", followup_text: null });
    await dm("m1", "p1", "link please");
    await send();
    assert.equal(meta.to("p1")[0]!.body.message.quick_replies, undefined);
  });
});

describe("checking posts for comments", () => {
  it("one comment that can't be saved doesn't stop the ones after it", async () => {
    await campaign();
    await db.query(`INSERT INTO tracked_media (tenant_id, media_id, is_selected) VALUES ($1, 'post1', TRUE)`, [tenant.id]);
    const c = (id: string, text: string) => ({ id, text, timestamp: new Date().toISOString(), from: { id: `p_${id}`, username: id } });
    meta.answer = (q) =>
      q.path.includes("/media?") ? { body: { data: [{ id: "post1", comments_count: 3 }] } }
      : q.path.includes("/comments") ? { body: { data: [c("a", "link"), c("b", "link \u0000"), c("d", "link")] } } : undefined;
    const s = await pollTenant(tenant);
    assert.equal(s.enqueued, 2);
    assert.equal(s.errors.length, 1);
    assert.equal((await commentRow("d")).status, "QUEUED");
    const post = (await rows(`SELECT last_polled_at FROM tracked_media WHERE media_id = 'post1'`))[0];
    assert.equal(post.last_polled_at, null, "the post is read again next time");
  });
});

describe("a comment deleted and written again, so the post's comment count stays the same", () => {
  const now = () => new Date().toISOString();
  /** Posts as Meta lists them; `lists` holds each post's comments and `read` the posts that were opened. */
  const posts = (lists: Record<string, { id: string; person: string }[]>, read: string[] = []) => {
    meta.answer = (c) => {
      const id = c.path.match(/\/([^/?]+)\/comments/)?.[1];
      if (id) {
        read.push(id);
        return { body: { data: lists[id]!.map((x) => ({ id: x.id, text: "link", timestamp: now(), from: { id: x.person, username: x.person } })) } };
      }
      if (c.path.includes("/media?")) return { body: { data: Object.keys(lists).map((m) => ({ id: m, comments_count: lists[m]!.length })) } };
    };
    return read;
  };

  it("is answered at the next check, and only once", async () => {
    await campaign({ media_id: "post1", once_per_user: false });
    posts({ post1: [{ id: "c1", person: "p1" }] });
    await pollTenant(tenant);
    posts({ post1: [{ id: "c2", person: "p1" }] });
    assert.equal((await pollTenant(tenant)).enqueued, 1);
    const again = await pollTenant(tenant);
    assert.deepEqual([again.enqueued, again.commentsInspected], [0, 0], "comments it knows are left alone");
    assert.deepEqual((await jobs()).map((j) => j.recipient_ref).sort(), ["c1", "c2"]);
  });
  it("is also answered when the campaign covers all posts", async () => {
    await campaign({ once_per_user: false });
    posts({ post1: [{ id: "c1", person: "p1" }] });
    await pollTenant(tenant);
    posts({ post1: [{ id: "c2", person: "p1" }] });
    assert.equal((await pollTenant(tenant)).enqueued, 1);
  });
  it("costs few calls to Meta: 5 unchanged posts a minute, in turn, and none without a campaign or comments", async (t) => {
    const lists: Record<string, { id: string; person: string }[]> = { chosen: [{ id: "x", person: "px" }], empty: [] };
    for (let i = 0; i < 12; i += 1) lists[`post${i}`] = [{ id: `c${i}`, person: `p${i}` }];
    for (const id of Object.keys(lists)) if (id !== "chosen") await campaign({ media_id: id });
    await db.query(`INSERT INTO tracked_media (tenant_id, media_id, is_selected) VALUES ($1, 'chosen', TRUE)`, [tenant.id]);
    posts(lists);
    await pollTenant(tenant);
    const start = Date.now();
    const seen = new Set<string>();
    for (let minute = 0; minute < 3; minute += 1) {
      t.mock.method(Date, "now", () => start + minute * 60_000);
      const read = posts(lists);
      await pollTenant(tenant);
      assert.ok(read.length <= 5, `${read.length} posts read in one check`);
      read.forEach((r) => seen.add(r));
    }
    assert.deepEqual([...seen].sort(), Object.keys(lists).filter((k) => k.startsWith("post")).sort());
  });
});
