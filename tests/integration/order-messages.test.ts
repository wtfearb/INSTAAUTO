/** After the link: a thank-you when the website reports an order, a reminder when nobody ordered. */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { call, campaign, comment, db, dm, finish, jobs, meta, pass, rows, send, sendAll, setting, useTestApp } from "./setup";
import { POST as reportOrder } from "@/app/api/website-orders/route";
import { GET as pollInbox } from "@/app/api/cron/poll-inbox/route";
import { GET as openLink } from "@/app/l/[token]/route";
import { GET as listRules, POST as createRule } from "@/app/api/rules/route";
import { PATCH as editRule } from "@/app/api/rules/[id]/route";

useTestApp();
const SITE = "https://shop.example/product/tulsi";
const THANKS = "Thank you for your order, {name}! {items} is confirmed. Order no. {order}.";
const REMIND = "Hi {name}, you haven't completed your purchase yet.";
const SECRET = "test-order-secret-0001";
const auth = { authorization: `Bearer ${SECRET}` };
const flow = {
  version: 1, start: "a", steps: [
    { id: "a", blocks: [{ type: "text", text: "Hi", buttons: [{ type: "step", title: "See details", next: "b" }, { type: "link", title: "Order now" }] }] },
    { id: "b", blocks: [{ type: "text", text: "Details", buttons: [{ type: "link", title: "Order now" }] }] },
  ],
};
let rule: any;

const setup = (over: Record<string, unknown> = {}) =>
  campaign({ flow, destination_url: SITE, order_text: THANKS, reminder_text: REMIND, reminder_minutes: 30, once_per_user: false, ...over });
/** Comments, and (unless told not to) taps See details, which is what lets us write to them. Gives their link. */
async function visitor(p = "p1", { tap = true } = {}) {
  await comment(`c-${p}`, p);
  await sendAll();
  if (tap) { await dm(`m-${p}`, p, "See details", `F:${rule.id}:b`); await sendAll(); }
  meta.sent = [];
  return (await rows(`SELECT token FROM tracked_links WHERE igsid = $1 ORDER BY created_at DESC LIMIT 1`, [p]))[0].token as string;
}
const click = async (token: string, headers = {}) => { const r = await call(openLink, undefined, { token }, "", headers); await finish(); return r; };
const order = async (token: string, over: Record<string, unknown> = {}, headers: Record<string, string> = auth) => {
  const r = await call(reportOrder, { token, order_id: "VM-2026-1234", items: "Tulsi Seed Ganesha", ...over }, "", "", headers);
  await finish();
  return r;
};
const texts = (p = "p1") => meta.to(p).map((s) => s.body.message.text ?? s.body.message.attachment?.payload?.text);
const reminders = async () => (await jobs()).filter((j) => j.payload.kind === "REMINDER");

beforeEach(async () => { process.env.ORDER_API_SECRET = SECRET; rule = await setup(); });

describe("the thank-you", () => {
  it("goes out once the website reports the order", async () => {
    const r = await order(await visitor());
    assert.deepEqual([r.status, r.json.result], [200, "queued"]);
    assert.deepEqual(texts(), ["Thank you for your order, @user_p1! Tulsi Seed Ganesha is confirmed. Order no. VM-2026-1234."]);
  });
  it("is sent once even if the order is reported twice, or twice at the same moment", async () => {
    const t = await visitor();
    await Promise.all([order(t), order(t)]);
    assert.equal((await order(t)).json.result, "duplicate");
    assert.equal(texts().length, 1);
  });
  it("a second order gets its own", async () => {
    const t = await visitor();
    await order(t);
    await order(t, { order_id: "VM-2026-9999" });
    assert.equal(texts().length, 2);
  });
  it("the same order number from another buyer still counts", async () => {
    await order(await visitor("p1"));
    await order(await visitor("p2"));
    assert.equal(texts("p2").length, 1);
  });
  it("isn't tried when Instagram doesn't allow a DM, but the order is kept", async () => {
    const never = await visitor("p1", { tap: false });
    assert.equal((await order(never)).json.result, "no_open_chat");
    const late = await visitor("p2");
    await db.query(`UPDATE conversations SET window_expires_at = NOW() - interval '1 minute'`);
    assert.equal((await order(late)).json.result, "no_open_chat");
    assert.equal(meta.dms().length, 0);
    assert.equal((await rows(`SELECT * FROM website_orders`)).length, 2);
  });
  it("isn't sent when the campaign has no thank-you text", async () => {
    await db.query(`UPDATE automation_rules SET order_text = NULL`);
    assert.equal((await order(await visitor())).json.result, "recorded");
    assert.equal(meta.dms().length, 0);
  });
  it("still goes out when the campaign was switched off after they came", async () => {
    const t = await visitor();
    await db.query(`UPDATE automation_rules SET is_active = FALSE`);
    await order(t);
    assert.equal(texts().length, 1);
  });
  it("reads well without item names, and long ones are cut to fit", async () => {
    const t = await visitor();
    await order(t, { items: undefined });
    assert.match(texts()[0], /! Your order is confirmed/);
    await order(t, { order_id: "B", items: "गणेश ".repeat(60) });
    assert.ok(Buffer.byteLength(texts()[1]) <= 1000);
  });
  it("a name in the order can't fill in other blanks", async () => {
    await order(await visitor(), { items: "{order} {name}" });
    assert.match(texts()[0], /\{order\} \{name\} is confirmed/);
  });
  it("waits while sending is paused", async () => {
    const t = await visitor();
    await setting("paused = TRUE");
    await order(t);
    assert.equal(texts().length, 0);
    await setting("paused = FALSE");
    await pass(2);
    await sendAll();
    assert.equal(texts().length, 1);
  });
  it("counts as a follow-up, not as a first DM", async () => {
    const t = await visitor();
    await db.query(`DELETE FROM funnel_events`);
    await order(t);
    assert.deepEqual((await rows(`SELECT kind FROM funnel_events`)).map((x) => x.kind), ["FOLLOWUP_SENT"]);
  });
});

describe("who may report an order", () => {
  it("only the website with the right secret", async () => {
    const t = await visitor();
    assert.equal((await order(t, {}, {})).status, 401);
    assert.equal((await order(t, {}, { authorization: "Bearer wrong" })).status, 401);
    delete process.env.ORDER_API_SECRET;
    assert.equal((await order(t, {}, { authorization: "Bearer undefined" })).status, 503);
    assert.equal(meta.dms().length, 0);
  });
  it("bad orders are refused, unknown links aren't found", async () => {
    const t = await visitor();
    assert.equal((await order(t, { order_id: "" })).status, 400);
    assert.equal((await order(t, { order_id: "x".repeat(61) })).status, 400);
    assert.equal((await order(t, { order_id: 5 })).status, 400);
    assert.equal((await order("../../x")).status, 404);
    assert.equal((await order("abcdefgh")).status, 404);
    assert.equal((await call(reportOrder, "not json", "", "", auth)).status, 400);
  });
});

describe("the reminder", () => {
  it("goes out after the wait, once, with a button back to the same page", async () => {
    const t = await visitor();
    await click(t);
    await sendAll();
    assert.equal(meta.dms().length, 0);
    await pass(29); await sendAll();
    assert.equal(meta.dms().length, 0);
    await pass(2); await sendAll();
    assert.deepEqual(texts(), ["Hi @user_p1, you haven't completed your purchase yet."]);
    assert.deepEqual(meta.to("p1")[0]!.body.message.attachment.payload.buttons, [{ type: "web_url", title: "Complete my order", url: `https://app.example/l/${t}` }]);
    await click(t); await pass(60); await sendAll();
    assert.equal(texts().length, 1);
  });
  it("never goes to someone who ordered", async () => {
    const t = await visitor();
    await click(t);
    await order(t);
    assert.equal((await reminders()).length, 0);
    await click(t);
    await pass(60); await sendAll();
    assert.equal(texts().length, 1); // the thank-you
  });
  it("isn't sent if the order arrives by another link of the same person", async () => {
    const first = await visitor();
    await click(first);
    await dm("again", "p1", "See details", `F:${rule.id}:a`);
    const second = (await rows(`SELECT token FROM tracked_links ORDER BY created_at DESC LIMIT 1`))[0].token;
    assert.notEqual(first, second);
    await order(second);
    assert.equal((await reminders()).length, 0);
  });
  it("is dropped at the last moment if an order is there after all", async () => {
    const t = await visitor();
    await click(t);
    await db.query(`INSERT INTO website_orders (tenant_id, link_token, igsid, order_no) SELECT tenant_id, token, igsid, 'X' FROM tracked_links WHERE token = $1`, [t]);
    await pass(31); await sendAll();
    assert.equal(meta.dms().length, 0);
  });
  it("starts the wait again when they come back", async () => {
    const t = await visitor();
    await click(t); await pass(20); await click(t); await pass(20); await sendAll();
    assert.equal(meta.dms().length, 0);
    await pass(11); await sendAll();
    assert.equal(texts().length, 1);
  });
  it("two clicks at the same moment make one", async () => {
    const t = await visitor();
    await Promise.all([click(t), click(t), click(t)]);
    assert.equal((await reminders()).length, 1);
  });
  it("isn't planned for link previews, a closed chat, no text, or a campaign that is off", async () => {
    const t = await visitor();
    await click(t, { "user-agent": "facebookexternalhit/1.1" });
    await db.query(`UPDATE conversations SET window_expires_at = NOW() + interval '10 minutes'`);
    await click(t);
    await db.query(`UPDATE conversations SET window_expires_at = NOW() + interval '20 hours'`);
    await db.query(`UPDATE automation_rules SET reminder_text = NULL`); await click(t);
    await db.query(`UPDATE automation_rules SET reminder_text = 'x', is_active = FALSE`); await click(t);
    assert.equal((await reminders()).length, 0);
  });
  it("isn't planned for someone who never tapped or wrote (Instagram wouldn't allow it)", async () => {
    await click(await visitor("p1", { tap: false }));
    assert.equal((await reminders()).length, 0);
  });
  it("is dropped if the campaign is switched off, or the chat closed, while it waits", async () => {
    const a = await visitor("p1"); await click(a);
    await db.query(`UPDATE automation_rules SET is_active = FALSE`);
    await pass(31); await sendAll();
    await db.query(`UPDATE automation_rules SET is_active = TRUE`);
    const b = await visitor("p2"); await click(b);
    await db.query(`UPDATE conversations SET window_expires_at = NOW() - interval '1 minute'`);
    await pass(31); await send();
    assert.equal(meta.dms().length, 0);
    assert.equal((await reminders()).length, 0);
  });
});

describe("the reminder, visit by visit", () => {
  it("a new comment is a new visit: one more reminder, even after an order", async () => {
    const t = await visitor();
    await click(t); await pass(31); await sendAll();
    await order(t); meta.sent = [];
    await comment("c-new", "p1"); await sendAll();
    await dm("m-new", "p1", "See details", `F:${rule.id}:b`); await sendAll();
    meta.sent = [];
    await click((await rows(`SELECT token FROM tracked_links ORDER BY created_at DESC LIMIT 1`))[0].token);
    await pass(31); await sendAll();
    assert.equal(texts().length, 1);
  });
  it("is never planned when orders can't be reported: no secret, or a WhatsApp link", async () => {
    const t = await visitor();
    delete process.env.ORDER_API_SECRET;
    await click(t);
    process.env.ORDER_API_SECRET = SECRET;
    await db.query(`UPDATE tracked_links SET destination_url = 'https://wa.me/919876543210'`);
    await click(t);
    assert.equal((await reminders()).length, 0);
  });
  it("goes out with the check that runs every minute", async () => {
    process.env.CRON_SECRET = "cron";
    await click(await visitor());
    await pass(31);
    await call(pollInbox, undefined, "", "", { authorization: "Bearer cron" });
    await finish();
    assert.equal(texts().length, 1);
  });
});

describe("the link to the website", () => {
  const to = async (t: string) => (await click(t)).res.headers.get("location");
  it("carries the visitor's code only when the campaign uses these messages", async () => {
    const t = await visitor();
    assert.equal(await to(t), `${SITE}?ia=${t}`);
    await db.query(`UPDATE automation_rules SET order_text = NULL`);
    assert.equal(await to(t), `${SITE}?ia=${t}`);
    await db.query(`UPDATE automation_rules SET reminder_text = NULL`);
    assert.equal(await to(t), SITE);
  });
  it("keeps the rest of the address, and leaves WhatsApp alone", async () => {
    const t = await visitor();
    await db.query(`UPDATE tracked_links SET destination_url = 'https://shop.example/p?size=6#buy'`);
    assert.equal(await to(t), `https://shop.example/p?size=6&ia=${t}#buy`);
    await db.query(`UPDATE tracked_links SET destination_url = 'https://wa.me/919876543210'`);
    assert.equal(await to(t), "https://wa.me/919876543210");
  });
});

describe("saving the messages", () => {
  const base = { trigger_keyword: "tulsi", dm_text: "Hi" };
  it("keeps them, and an edit can change or clear them", async () => {
    const made = await call(createRule, { ...base, order_text: THANKS, reminder_text: REMIND, reminder_minutes: 5 });
    assert.equal(made.status, 201);
    assert.deepEqual([made.json.rule.order_text, made.json.rule.reminder_text, made.json.rule.reminder_minutes], [THANKS, REMIND, 5]);
    const e = await call(editRule, { order_text: "Thanks {name}", reminder_text: null, reminder_minutes: 90 }, made.json.rule.id);
    assert.deepEqual([e.json.rule.order_text, e.json.rule.reminder_text, e.json.rule.reminder_minutes], ["Thanks {name}", null, 90]);
  });
  it("without them, a campaign is as before, with a 60 minute wait ready", async () => {
    const r = (await call(createRule, base)).json.rule;
    assert.deepEqual([r.order_text, r.reminder_text, r.reminder_minutes], [null, null, 60]);
    assert.equal((await call(editRule, { reminder_minutes: null }, r.id)).json.rule.reminder_minutes, 60);
  });
  it("the list says whether the website can report orders", async () => {
    assert.equal((await call(listRules)).json.ordersConnected, true);
    delete process.env.ORDER_API_SECRET;
    assert.equal((await call(listRules)).json.ordersConnected, false);
  });
  it("refuses what Instagram would refuse", async () => {
    for (const bad of [{ reminder_minutes: 0 }, { reminder_minutes: 1381 }, { reminder_text: "x".repeat(641) }, { reminder_text: "{name}".repeat(30) }, { order_text: "ग".repeat(400) }]) {
      assert.equal((await call(createRule, { ...base, ...bad })).status, 400, JSON.stringify(bad).slice(0, 60));
      assert.equal((await call(editRule, bad, rule.id)).status, 400, `edit ${JSON.stringify(bad).slice(0, 60)}`);
    }
  });
});
