/** Every admin API: good input, wrong input, wrong ids, no account connected. */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { call, campaign, comment, commentRow, db, finish, jobs, meta, NEXT_NEXT, NOBODY, rows, send, sendAll, setting, tenant, useTestApp } from "./setup";
import { GET as rules, POST as addRule } from "@/app/api/rules/route";
import { DELETE as dropRule, PATCH as editRule } from "@/app/api/rules/[id]/route";
import { GET as products, POST as addProduct } from "@/app/api/admin/products/route";
import { DELETE as dropProduct, PATCH as editProduct } from "@/app/api/admin/products/[id]/route";
import { GET as clients } from "@/app/api/admin/clients/route";
import { PATCH as editClient } from "@/app/api/admin/clients/[id]/route";
import { PATCH as editStep } from "@/app/api/admin/clients/[id]/steps/[step]/route";
import { GET as media } from "@/app/api/admin/media/route";
import { PATCH as watch } from "@/app/api/admin/media/[mediaId]/route";
import { GET as funnel } from "@/app/api/admin/funnel/route";
import { GET as orders } from "@/app/api/admin/orders/route";
import { GET as health } from "@/app/api/admin/health/route";
import { GET as settings, PATCH as saveSettings } from "@/app/api/admin/settings/route";
import { GET as queue } from "@/app/api/admin/jobs/route";
import { POST as settle } from "@/app/api/admin/jobs/[id]/route";
import { POST as retry } from "@/app/api/jobs/[id]/retry/route";
import { GET as comments, POST as actMany } from "@/app/api/admin/comments/route";
import { clientHealth, createStartRequest, type ClientRow } from "@/lib/clients";

useTestApp();
const RULE = { name: "A", match_type: "CONTAINS", trigger_keyword: "link", dm_text: "Hi" };
const PRODUCT = { title: "Diwali Hamper", price: "499", delivery_type: "MANUAL" };
/** The request is refused with a sentence that has these words in it. */
const refused = (r: { status: number; json: any }, words: RegExp, status = 400) => {
  assert.equal(r.status, status, JSON.stringify(r.json));
  assert.match(r.json.error, words);
  assert.doesNotMatch(r.json.error, /constraint|syntax|undefined|null|JSON/i);
};

describe("campaigns", () => {
  it("a broken or empty request gets a sentence, not a crash", async () => {
    const r = await campaign();
    for (const body of ["not json", "null", "[]", {}]) {
      refused(await call(addRule, body), /./);
      refused(await call(editRule, body, r.id), /./);
    }
  });
  it("a keyword made only of commas is refused, since it would never match", async () => {
    const r = await campaign();
    refused(await call(addRule, { ...RULE, trigger_keyword: " , ," }), /keyword/i);
    refused(await call(editRule, { trigger_keyword: "," }, r.id), /keyword/i);
  });
  it("an end before the start is refused, also when only one of them is edited", async () => {
    refused(await call(addRule, { ...RULE, starts_at: "2026-12-24", ends_at: "2026-12-23" }), /end/i);
    refused(await call(addRule, { ...RULE, starts_at: "2026-12-24", ends_at: "2026-12-24" }), /end/i);
    const r = (await call(addRule, { ...RULE, starts_at: "2026-12-23", ends_at: "2026-12-24" })).json.rule;
    refused(await call(editRule, { ends_at: "2026-12-22" }, r.id), /end/i);
    refused(await call(editRule, { starts_at: "2026-12-25" }, r.id), /end/i);
    assert.equal((await call(editRule, { starts_at: null }, r.id)).status, 200);
  });
  it("wrong values are refused one by one", async () => {
    for (const [over, words] of [
      [{ name: "x".repeat(81) }, /at most 80/], [{ dm_text: "" }, /required/], [{ dm_text: "x".repeat(901) }, /at most 900/],
      [{ match_type: "MAYBE" }, /not valid/], [{ product_id: "x" }, /not a valid id/], [{ product_id: NOBODY }, /does not exist/],
      [{ destination_url: "http://a.example" }, /https/], [{ destination_url: "9876543210" }, /country code/], [{ max_per_hour: 0 }, /1 to 750/],
      [{ starts_at: "soon" }, /date/], [{ quick_reply_label: "x".repeat(21) }, /at most 20/], [{ is_active: "yes" }, /true or false/],
      [{ public_reply_variants: ["x".repeat(301)] }, /at most 300/], [{ flow: {} }, /./], [{ flow: { ...NEXT_NEXT, steps: [] } }, /step/i],
    ] as Array<[object, RegExp]>) refused(await call(addRule, { ...RULE, ...over }), words);
    assert.equal((await call(rules)).json.rules.length, 0);
  });
  it("switches between plain message and conversation", async () => {
    const r = await campaign();
    assert.equal((await call(editRule, { flow: NEXT_NEXT }, r.id)).json.rule.flow.steps.length, 3);
    assert.equal((await call(editRule, { flow: null }, r.id)).json.rule.flow, null);
  });
  it("deleting one keeps its comments and past messages", async () => {
    const r = await campaign();
    await comment("c1", "p1");
    await sendAll();
    assert.equal((await call(dropRule, undefined, r.id)).status, 200);
    refused(await call(dropRule, undefined, r.id), /not found/, 404);
    refused(await call(editRule, { name: "x" }, r.id), /not found/, 404);
    assert.equal((await commentRow("c1")).status, "SENT");
    assert.equal((await call(comments)).json.comments[0].rule_name, null);
  });
  it("deleting one while its DM waits still sends that DM, once", async () => {
    const r = await campaign();
    await comment("c1", "p1");
    await call(dropRule, undefined, r.id);
    await sendAll();
    assert.equal(meta.dms().length, 1);
  });
});

describe("products", () => {
  it("the link name comes from the title when left empty, also in an edit", async () => {
    const p = await call(addProduct, { ...PRODUCT, slug: "" });
    assert.equal(p.json.product?.slug, "diwali-hamper", p.json.error);
    await call(editProduct, { slug: "special" }, p.json.product.id);
    assert.equal((await call(editProduct, { title: "New Year Box", slug: "" }, p.json.product.id)).json.product?.slug, "new-year-box");
  });
  it("a long title still makes a link name", async () => {
    const p = await call(addProduct, { ...PRODUCT, title: "Handmade ".repeat(12).trim() });
    assert.equal(p.status, 201, p.json.error);
    assert.ok(p.json.product.slug.length <= 60 && !p.json.product.slug.endsWith("-"), p.json.product.slug);
  });
  it("a title without English letters asks for a link name", async () => {
    refused(await call(addProduct, { ...PRODUCT, title: "दिवाली" }), /link name/i);
  });
  it("an edit that is refused changes nothing", async () => {
    const p = (await call(addProduct, PRODUCT)).json.product;
    refused(await call(editProduct, { title: "Course", delivery_type: "DIGITAL" }, p.id), /access link/);
    const now = (await call(products)).json.products[0];
    assert.deepEqual([now.title, now.delivery_type], ["Diwali Hamper", "MANUAL"]);
    assert.equal((await call(editProduct, { delivery_type: "DIGITAL", delivery_url: "https://a.example/x" }, p.id)).status, 200);
    refused(await call(editProduct, { delivery_url: "" }, p.id), /access link/);
  });
  it("wrong values are refused", async () => {
    for (const [over, words] of [
      [{ title: "" }, /required/], [{ price: "" }, /required/], [{ price: "0.5" }, /₹1/], [{ price: "free" }, /rupees/], [{ price: -5 }, /rupees/],
      [{ price: "99999999" }, /rupees/], [{ delivery_type: "POST" }, /Delivery/], [{ image_url: "http://a.example/x.png" }, /https/], [{ slug: "!!!" }, /letters or numbers/],
    ] as Array<[object, RegExp]>) refused(await call(addProduct, { ...PRODUCT, ...over }), words);
    await call(addProduct, PRODUCT);
    refused(await call(addProduct, PRODUCT), /already uses/);
    const other = (await call(addProduct, { ...PRODUCT, title: "Other" })).json.product;
    refused(await call(editProduct, { slug: "diwali-hamper" }, other.id), /already uses/);
    refused(await call(editProduct, {}, other.id), /nothing to change/i);
    refused(await call(editProduct, { title: "x" }, NOBODY), /not found/, 404);
    refused(await call(editProduct, { title: "x" }, "nope"), /./);
  });
  it("deletes one without orders; one a campaign uses leaves the campaign working", async () => {
    const p = (await call(addProduct, PRODUCT)).json.product;
    const r = await campaign({ product_id: p.id });
    assert.equal((await call(dropProduct, undefined, p.id)).json.deleted, true);
    refused(await call(dropProduct, undefined, p.id), /not found/, 404);
    assert.equal((await rows(`SELECT product_id FROM automation_rules WHERE id = $1`, [r.id]))[0].product_id, null);
  });
});

describe("clients", () => {
  let id: string;
  beforeEach(async () => {
    await createStartRequest({ businessName: "Hampers", contactName: "Asha", email: "asha@example.com", phone: null, instagramHandle: "h", sells: "gifts", busiestPostComments: null, destination: null });
    id = (await call(clients)).json.clients[0].id;
  });
  const step = (n: string, body: object, who = id) => call(editStep, body, { id: who, step: n });

  it("lists the client with seven steps", async () => {
    const c = (await call(clients)).json.clients[0];
    assert.equal(c.steps.length, 7);
    assert.equal(c.status, "REQUESTED");
  });
  it("saves details, and empties them again", async () => {
    const full = { status: "LIVE", price_note: "₹999", monthly_price_paise: 99900, next_bill_on: "2027-01-31", tenant_id: tenant.id };
    assert.equal((await call(editClient, full, id)).json.client.tenant_id, tenant.id);
    assert.equal((await call(editClient, { price_note: "", monthly_price_paise: null, next_bill_on: null, tenant_id: null }, id)).json.client.next_bill_on, null);
  });
  it("refuses a day that doesn't exist", async () => {
    for (const day of ["2026-13-45", "2026-02-30", "31-01-2027", "soon"]) {
      refused(await call(editClient, { next_bill_on: day }, id), /date/i);
      refused(await step("2", { due_on: day }), /date/i);
    }
  });
  it("refuses other wrong values", async () => {
    refused(await call(editClient, { tenant_id: NOBODY }, id), /account/i);
    refused(await call(editClient, { status: "GONE" }, id), /status/);
    refused(await call(editClient, { monthly_price_paise: -1 }, id), /whole number/);
    refused(await call(editClient, {}, id), /nothing to change/i);
    refused(await call(editClient, { status: "LIVE" }, NOBODY), /not found/, 404);
    refused(await call(editClient, { status: "LIVE" }, "x"), /id/);
  });
  it("moving a step starts onboarding, and only then", async () => {
    assert.equal((await step("1", { status: "DONE", note: "Agreed", due_on: "2026-12-31" })).status, 200);
    assert.equal((await call(clients)).json.clients[0].status, "ONBOARDING");
    await call(editClient, { status: "LIVE" }, id);
    await step("7", { status: "DONE" });
    assert.equal((await call(clients)).json.clients[0].status, "LIVE");
  });
  it("refuses unknown steps and values", async () => {
    for (const n of ["0", "8", "1.5", "x"]) refused(await step(n, { status: "DONE" }), /unknown step/i);
    refused(await step("1", { status: "MAYBE" }), /status/);
    refused(await step("1", { note: "x".repeat(301) }), /at most 300/);
    refused(await step("1", {}), /nothing to change/i);
    refused(await step("1", { status: "DONE" }, NOBODY), /not found/, 404);
  });
  it("the health light: every colour", async () => {
    const light = async () => clientHealth((await rows(`SELECT * FROM clients`))[0] as ClientRow);
    assert.equal((await light()).light, "grey");
    await call(editClient, { status: "LIVE", tenant_id: tenant.id }, id);
    assert.equal((await light()).light, "green");
    await db.query(`UPDATE tenants SET token_expires_at = NOW() + INTERVAL '5 days'`);
    assert.equal((await light()).light, "amber");
    await db.query(`UPDATE tenants SET token_status = 'EXPIRED'`);
    assert.match((await light()).reason, /disconnected/);
    await call(editClient, { status: "PAUSED" }, id);
    assert.match((await light()).reason, /Paused/);
  });
  it("messages you cancelled don't turn the client's light red", async () => {
    await call(editClient, { status: "LIVE", tenant_id: tenant.id }, id);
    await campaign();
    for (let i = 0; i < 6; i += 1) await comment(`c${i}`, `p${i}`);
    for (const j of await jobs()) await call(settle, { action: "cancel" }, j.id);
    assert.equal((await clientHealth((await rows(`SELECT * FROM clients`))[0] as ClientRow)).light, "green");
  });
});

describe("queue", () => {
  /** A first DM Meta clearly refused. */
  const failed = async (c = "c1", p = "p1") => {
    await comment(c, p);
    meta.answer = (m) => (m.path.endsWith("/messages") ? { status: 400, body: { error: { code: 100, message: "no" } } } : undefined);
    await sendAll();
    meta.answer = null;
    return (await rows(`SELECT * FROM outbound_jobs WHERE recipient_ref = $1`, [c]))[0];
  };
  it("lists and filters; unknown filters are refused", async () => {
    await campaign();
    await comment("c1", "p1");
    assert.equal((await call(queue)).json.jobs.length, 1);
    assert.equal((await call(queue, undefined, "", "?status=SENT")).json.jobs.length, 0);
    refused(await call(queue, undefined, "", "?status=X"), /status/i);
    refused(await call(queue, undefined, "", "?limit=0"), /limit/);
  });
  it("Retry sends it again, and the comment stops showing Failed", async () => {
    await campaign();
    const j = await failed();
    assert.equal((await commentRow("c1")).status, "FAILED");
    assert.equal((await call(retry, {}, j.id)).status, 200);
    assert.equal((await commentRow("c1")).status, "QUEUED");
    await finish();
    await sendAll();
    assert.equal((await commentRow("c1")).status, "SENT");
    refused(await call(retry, {}, j.id), /only failed/i, 409);
  });
  it("Retry of a cancelled DM is refused once a newer DM went to the same comment", async () => {
    const r = await campaign();
    await comment("c1", "p1");
    const old = (await jobs())[0];
    await call(settle, { action: "cancel" }, old.id);
    await call(actMany, { action: "approve", ids: [(await commentRow("c1")).id], rule_id: r.id });
    refused(await call(retry, {}, old.id), /another DM/i, 409);
    await sendAll();
    refused(await call(retry, {}, old.id), /another DM/i, 409);
    assert.equal((await commentRow("c1")).status, "SENT");
    assert.equal(meta.dms().length, 1);
  });
  it("Retry says so when Instagram is disconnected", async () => {
    await campaign();
    const j = await failed();
    await db.query(`UPDATE tenants SET token_status = 'EXPIRED'`);
    refused(await call(retry, {}, j.id), /disconnected/, 409);
    assert.equal((await jobs())[0].status, "FAILED");
  });
  it("'It went out' marks both the message and the comment, and counts for the hourly limit", async () => {
    await campaign();
    const j = await failed();
    await db.query(`UPDATE outbound_jobs SET status = 'NEEDS_REVIEW'`);
    assert.equal((await call(settle, { action: "mark_sent" }, j.id)).json.job.status, "SENT");
    assert.equal((await commentRow("c1")).status, "SENT");
    assert.ok((await jobs())[0].sent_at);
  });
  it("Cancel stops a waiting message; a finished one can't be changed", async () => {
    await campaign();
    await comment("c1", "p1");
    const j = (await jobs())[0];
    assert.equal((await call(settle, { action: "cancel" }, j.id)).status, 200);
    await sendAll();
    assert.equal(meta.sent.length, 0);
    assert.equal((await commentRow("c1")).status, "SKIPPED");
    await comment("c2", "p2");
    await sendAll();
    const sent = (await rows(`SELECT * FROM outbound_jobs WHERE recipient_ref = 'c2'`))[0];
    for (const action of ["cancel", "mark_sent"]) refused(await call(settle, { action }, sent.id), /can't be changed/, 409);
    refused(await call(settle, { action: "x" }, j.id), /action/);
    refused(await call(settle, { action: "cancel" }, "x"), /id/);
    refused(await call(retry, {}, NOBODY), /not found/, 404);
  });
  it("cancelling the DM also stops the public reply that says it was sent", async () => {
    await campaign({ public_reply_variants: ["Sent!"] });
    await comment("c1", "p1");
    const dmJob = (await jobs()).find((x) => x.job_type === "PRIVATE_REPLY")!;
    await call(settle, { action: "cancel" }, dmJob.id);
    await sendAll();
    assert.equal(meta.sent.length, 0);
  });
});

describe("the warnings at the top of the admin", () => {
  it("doesn't say posts must be selected: campaigns run without that", async () => {
    await campaign({ media_id: "post1" });
    const words = (await call(health)).json.warnings.join(" ");
    assert.doesNotMatch(words, /selected|No campaign/);
  });
  it("says when no campaign is on", async () => {
    await campaign({ is_active: false });
    assert.match((await call(health)).json.warnings.join(" "), /No campaign is on/);
  });
  const warnings = async () => (await call(health)).json.warnings.join(" | ") as string;
  const fields = (...f: string[]) => { meta.answer = (c) => (c.path.includes("subscribed_apps") ? { body: { data: [{ subscribed_fields: f }] } } : undefined); };
  it("notifications off, on, or unknown", async () => {
    fields();
    assert.match(await warnings(), /"messages" notifications.*"comments" notifications/);
    fields("messages", "comments");
    assert.doesNotMatch(await warnings(), /notifications/);
    meta.answer = () => ({ status: 500, body: {} });
    assert.match(await warnings(), /couldn't check/i);
  });
  it("the connection: ending, ended, disconnected", async () => {
    fields("messages", "comments");
    await db.query(`UPDATE tenants SET token_expires_at = NOW() + INTERVAL '3 days 1 hour'`);
    assert.match(await warnings(), /ends in 3 days/);
    await db.query(`UPDATE tenants SET token_expires_at = NOW() - INTERVAL '3 days'`);
    assert.match(await warnings(), /has ended/);
    assert.doesNotMatch(await warnings(), /-\d/);
    await db.query(`UPDATE tenants SET token_status = 'EXPIRED'`);
    assert.match(await warnings(), /disconnected/);
  });
  it("messages to check, but not the ones you cancelled", async () => {
    await campaign();
    await comment("c1", "p1");
    const j = (await jobs())[0];
    await db.query(`UPDATE outbound_jobs SET status = 'NEEDS_REVIEW'`);
    assert.match(await warnings(), /need a look/);
    await call(settle, { action: "cancel" }, j.id);
    assert.doesNotMatch(await warnings(), /need a look/);
  });
  it("paused, and posts not checked", async () => {
    await setting("paused = TRUE");
    await db.query(`INSERT INTO tracked_media (tenant_id, media_id, is_selected) VALUES ($1, 'm1', TRUE)`, [tenant.id]);
    assert.match(await warnings(), /over 30 minutes.*paused/);
  });
});

describe("settings", () => {
  it("can be saved on a new account, before a store name is set (the page sends every field)", async () => {
    const s = (await call(settings)).json.settings;
    const r = await call(saveSettings, { ...s, paused: true, pace_per_hour: 60 });
    assert.deepEqual([r.status, r.json.settings?.paused, r.json.settings?.store_name], [200, true, ""]);
  });
  it("needs a store name while the store is on", async () => {
    process.env.STORE_ENABLED = "1";
    try { refused(await call(saveSettings, { store_name: "" }), /store name/i); } finally { delete process.env.STORE_ENABLED; }
  });
  it("saves what is allowed, ignores the rest", async () => {
    const r = await call(saveSettings, { paused: true, pace_per_hour: 50, store_name: "Shop", tenant_id: NOBODY });
    assert.deepEqual([r.json.settings.paused, r.json.settings.pace_per_hour, r.json.settings.tenant_id], [true, 50, tenant.id]);
    assert.equal((await call(settings)).json.settings.store_name, "Shop");
  });
  it("wrong values are refused", async () => {
    for (const [body, words] of [
      [{ paused: "yes" }, /true or false/], [{ paused: null }, /empty/], [{ pace_per_min: 13 }, /1 to 12/], [{ pace_per_hour: 0 }, /1 to 750/], [{ pace_per_hour: "" }, /empty/],
      [{ accent_color: "red" }, /#1a2b3c/], [{ support_email: "x" }, /email/], [{ whatsapp_number: "123" }, /country code/],
      [{ whatsapp_number: "98765 43210" }, /country code/], [{ logo_url: "ftp://x" }, /https/], [{}, /nothing to change/i], ["null", /nothing to change/i],
    ] as Array<[unknown, RegExp]>) refused(await call(saveSettings, body), words);
  });
  it("turning pause off sends what was waiting, straight away", async () => {
    await campaign();
    await setting("paused = TRUE");
    await comment("c1", "p1");
    await send();
    assert.equal(meta.sent.length, 0);
    await call(saveSettings, { paused: false });
    await finish();
    assert.equal(meta.dms().length, 1);
  });
});

describe("posts, numbers and orders", () => {
  it("reads posts from Instagram and switches watching", async () => {
    meta.answer = (c) => (c.path.includes("/media") ? { body: { data: [{ id: "m1", caption: "Hi", timestamp: "2026-12-20T10:00:00+0000" }] } } : undefined);
    assert.equal((await call(media, undefined, "", "?refresh=1")).json.media[0].media_id, "m1");
    assert.equal((await call(watch, { is_selected: true }, { mediaId: "m1" })).json.media.is_selected, true);
    assert.equal((await call(watch, { is_selected: false }, { mediaId: "m1" })).json.media.is_selected, false);
    refused(await call(watch, { is_selected: true }, { mediaId: "m9" }), /not found/, 404);
    refused(await call(watch, { is_selected: true }, { mediaId: "a b" }), /unknown/i);
    refused(await call(watch, {}, { mediaId: "m1" }), /required/);
  });
  it("still shows the saved posts when Instagram doesn't answer", async () => {
    await db.query(`INSERT INTO tracked_media (tenant_id, media_id) VALUES ($1, 'm1')`, [tenant.id]);
    meta.answer = () => ({ status: 500, body: { error: { message: "down", code: 2 } } });
    const r = await call(media, undefined, "", "?refresh=1");
    assert.equal(r.json.media.length, 1);
    assert.match(r.json.refreshError, /down/);
  });
  it("counts comments and DMs per campaign and day, also for a deleted campaign", async () => {
    const r = await campaign();
    await comment("c1", "p1");
    await comment("c2", "p2", "wow");
    await sendAll();
    const f = (await call(funnel)).json;
    assert.deepEqual([f.totals.COMMENT, f.totals.DM_SENT, f.campaigns[0].COMMENT, f.campaigns[0].DM_SENT, f.daily.length], [2, 1, 1, 1, 1]);
    await call(dropRule, undefined, r.id);
    assert.equal((await call(funnel)).json.campaigns[0].name, "(deleted campaign)");
    for (const d of ["0", "91", "x"]) refused(await call(funnel, undefined, "", `?days=${d}`), /days/);
  });
  it("orders: empty list and unknown filters", async () => {
    assert.deepEqual((await call(orders)).json.orders, []);
    refused(await call(orders, undefined, "", "?status=X"), /status/i);
  });
});

describe("before Instagram is connected", () => {
  it("every page says to connect first, and nothing crashes", async () => {
    await db.query(`DELETE FROM tenants`);
    for (const route of [products, media, funnel, orders, health, settings, queue, comments]) refused(await call(route), /connect your instagram/i, 409);
    for (const [route, id] of [[addProduct, ""], [saveSettings, ""], [settle, NOBODY], [actMany, ""], [watch, { mediaId: "m" }]] as const) {
      refused(await call(route, { a: 1 }, id as never), /connect your instagram/i, 409);
    }
    refused(await call(addRule, RULE), /connect/i);
    refused(await call(editRule, { name: "x" }, NOBODY), /not found/, 404);
    assert.deepEqual((await call(rules)).json.rules, []);
    assert.equal((await call(clients)).status, 200);
  });
});
