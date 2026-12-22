/** Connecting Instagram, keeping the connection alive, scheduled jobs and client sign-in. */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { call, campaign, comment, commentRow, db, finish, IG, meta, rows, setting, tenant, useTestApp } from "./setup";
import { GET as begin } from "@/app/api/auth/meta/start/route";
import { GET as back } from "@/app/api/auth/meta/callback/route";
import { GET as refresh } from "@/app/api/cron/refresh-token/route";
import { GET as pollComments } from "@/app/api/cron/poll-comments/route";
import { GET as pollInbox } from "@/app/api/cron/poll-inbox/route";
import { GET as media } from "@/app/api/admin/media/route";
import { GET as drain } from "@/app/api/worker/drain/route";
import { GET as verifyHook, POST as hook } from "@/app/api/webhooks/instagram/route";
import { DELETE as adminOut, POST as adminIn } from "@/app/api/admin-session/route";
import { POST as askCode } from "@/app/api/client/code/route";
import { POST as enterCode } from "@/app/api/client/verify/route";
import { POST as signOut } from "@/app/api/client/sign-out/route";
import { clientForSession, createStartRequest } from "@/lib/clients";
import { decryptToken, hmacHex } from "@/lib/crypto";

useTestApp();
const CRON = { authorization: "Bearer cron-secret-for-tests" };
beforeEach(() => {
  Object.assign(process.env, { META_APP_ID: "app1", META_APP_SECRET: "app-secret-for-tests", META_CONFIG_ID: "cfg1", CRON_SECRET: "cron-secret-for-tests", WEBHOOK_VERIFY_TOKEN: "hook-word", ADMIN_PASSWORD: "right-password" });
  delete process.env.META_API_HOST;
});
const token = async () => decryptToken((await rows(`SELECT access_token_enc FROM tenants WHERE ig_account_id = $1`, [IG]))[0].access_token_enc);

describe("Connect Instagram", () => {
  const start = async () => new URL((await call(begin)).res.headers.get("location")!);
  const land = async (query: string) => decodeURIComponent((await call(back, undefined, "", `?${query}`)).res.headers.get("location")!);
  const facebook = (account: object | null, longLived = true) => {
    meta.answer = (c) => {
      if (c.path.includes("fb_exchange_token")) return longLived ? { body: { access_token: "long", expires_in: 5_184_000 } } : { status: 400, body: { error: { message: "no", code: 1 } } };
      if (c.path.startsWith("/oauth/access_token")) return { body: { access_token: "short" } };
      if (c.path.includes("assigned_instagram_accounts")) return { body: { data: account ? [account] : [] } };
      if (c.path.startsWith("/me/accounts")) return { body: { data: [] } };
      return undefined;
    };
  };
  it("asks to log in fresh, and comes back connected", async () => {
    await db.query(`UPDATE tenants SET token_status = 'EXPIRED'`);
    facebook({ id: IG, username: "my_shop" });
    const url = await start();
    assert.equal(url.searchParams.get("prompt"), "login");
    assert.match(await land(`code=abc&state=${url.searchParams.get("state")}`), /connected=1/);
    assert.equal((await rows(`SELECT token_status FROM tenants`))[0].token_status, "ACTIVE");
    assert.equal(await token(), "long");
  });
  it("keeps the first token when Meta won't swap it for a longer one", async () => {
    facebook({ id: IG, username: "my_shop" }, false);
    await land(`code=abc&state=${(await start()).searchParams.get("state")}`);
    assert.equal(await token(), "short");
  });
  it("a login link works once", async () => {
    facebook({ id: IG, username: "my_shop" });
    const q = `code=abc&state=${(await start()).searchParams.get("state")}`;
    await land(q);
    assert.match(await land(q), /auth_error=.*expired/);
  });
  it("an old link, no state, a refused login or no code is explained, and changes nothing", async () => {
    const state = async () => (await start()).searchParams.get("state");
    const old = await state();
    await db.query(`UPDATE oauth_states SET expires_at = NOW() - INTERVAL '1 minute'`);
    assert.match(await land(`code=abc&state=${old}`), /expired/);
    assert.match(await land("code=abc"), /expired/);
    assert.match(await land(`error=access_denied&error_description=You+said+no&state=${await state()}`), /You.said.no/);
    assert.match(await land(`state=${await state()}`), /Missing/);
    assert.equal(await token(), "test-token");
  });
  it("another Instagram account, or none, is refused", async () => {
    facebook({ id: "999", username: "someone_else" });
    assert.match(await land(`code=abc&state=${(await start()).searchParams.get("state")}`), /@someone_else is not the account/);
    facebook(null);
    assert.match(await land(`code=abc&state=${(await start()).searchParams.get("state")}`), /auth_error=/);
    assert.equal((await rows(`SELECT 1 FROM tenants`)).length, 1);
  });
});

describe("keeping an Instagram login alive", () => {
  const run = (q = "") => call(refresh, undefined, "", q, CRON);
  beforeEach(async () => {
    process.env.META_API_HOST = "instagram";
    await db.query(`UPDATE tenants SET updated_at = NOW() - INTERVAL '40 days', token_expires_at = NOW() + INTERVAL '10 days'`);
  });
  it("renews it when it is due", async () => {
    // This call goes to the address without the version, so the pretend Meta sees it as it is.
    meta.answer = (c) => (c.path.startsWith("/refresh_access_token") ? { body: { access_token: "renewed", expires_in: 5_184_000 } } : undefined);
    assert.equal((await run()).json.refreshed, true);
    assert.equal(await token(), "renewed");
    assert.match((await run()).json.skipped, /not due/i);
  });
  it("marks it as ended when Meta says so, and leaves it alone on other errors", async () => {
    meta.answer = () => ({ status: 500, body: { error: { message: "down", code: 2 } } });
    assert.equal((await run()).status, 502);
    assert.equal((await rows(`SELECT token_status FROM tenants`))[0].token_status, "ACTIVE");
    meta.answer = () => ({ status: 400, body: { error: { message: "ended", code: 190 } } });
    assert.equal((await run()).status, 502);
    assert.equal((await rows(`SELECT token_status FROM tenants`))[0].token_status, "EXPIRED");
    assert.equal((await run()).status, 409);
  });
  it("skips a Facebook login and a site with no account", async () => {
    delete process.env.META_API_HOST;
    assert.match((await run()).json.skipped, /Facebook/);
    process.env.META_API_HOST = "instagram";
    await db.query(`DELETE FROM tenants`);
    assert.match((await run()).json.skipped, /No account/);
  });
});

describe("scheduled jobs", () => {
  it("need the secret", async () => {
    for (const job of [refresh, pollComments, pollInbox, drain]) {
      assert.equal((await call(job)).status, 401);
      assert.equal((await call(job, undefined, "", "", { authorization: "Bearer wrong" })).status, 401);
    }
  });
  it("do nothing without an active account", async () => {
    await db.query(`UPDATE tenants SET token_status = 'EXPIRED'`);
    for (const job of [pollComments, pollInbox]) assert.ok((await call(job, undefined, "", "", CRON)).json.skipped);
    await db.query(`DELETE FROM tenants`);
    for (const job of [pollComments, pollInbox, drain]) assert.equal((await call(job, undefined, "", "", CRON)).status, 200);
  });
  it("the comment check finds a comment, sends its DM and says when Instagram is down", async () => {
    await campaign({ media_id: "m1" });
    meta.answer = (c) =>
      c.path.includes("/media") ? { body: { data: [{ id: "m1", comments_count: 1 }] } }
      : c.path.startsWith("/m1/comments") ? { body: { data: [{ id: "c9", text: "link", timestamp: new Date().toISOString(), from: { id: "p9", username: "zoya" } }] } }
      : undefined;
    assert.equal((await call(pollComments, undefined, "", "", CRON)).json.summary.enqueued, 1);
    await finish();
    assert.equal((await commentRow("c9")).status, "SENT");
    meta.answer = () => ({ status: 500, body: { error: { message: "down", code: 2 } } });
    assert.equal((await call(pollComments, undefined, "", "", CRON)).status, 502);
  });
  for (const [what, job] of [["comment check", () => call(pollComments, undefined, "", "", CRON)], ["inbox check", () => call(pollInbox, undefined, "", "", CRON)],
    ["Refresh on the Posts page", () => call(media, undefined, "", "?refresh=1")]] as const) {
    it(`the ${what} marks an ended connection, so the admin page says it`, async () => {
      await campaign();
      await comment("c1", "p1");

      meta.answer = () => ({ status: 400, body: { error: { message: "ended", code: 190 } } });
      await job();
      assert.equal((await rows(`SELECT token_status FROM tenants`))[0].token_status, "EXPIRED");
    });
  }
  it("messages held back by a pause go out on the next run after it", async () => {
    await campaign();
    await comment("c1", "p1");
    await setting("paused = TRUE");
    assert.equal((await call(drain, undefined, "", "", CRON)).json.summary.deferred, 1);
    assert.equal(meta.sent.length, 0);
  });
});

describe("Meta's webhook", () => {
  const post = (body: unknown, sign = true) => {
    const raw = typeof body === "string" ? body : JSON.stringify(body);
    return call(hook, raw, "", "", sign ? { "x-hub-signature-256": `sha256=${hmacHex("app-secret-for-tests", raw)}` } : {});
  };
  it("the set-up check needs the right word", async () => {
    const ask = (w: string) => call(verifyHook, undefined, "", `?hub.mode=subscribe&hub.verify_token=${w}&hub.challenge=42`);
    assert.equal(String((await ask("hook-word")).json), "42");
    assert.equal((await ask("other")).status, 403);
  });
  it("unsigned, broken and empty calls change nothing", async () => {
    assert.equal((await post({ entry: [] }, false)).status, 401);
    assert.equal((await post("not json")).status, 400);
    for (const body of [{}, { entry: [] }, { entry: [{}] }, { entry: [{ id: IG, changes: [{ field: "likes", value: { id: "1" } }], messaging: [{}] }] }]) {
      assert.equal((await post(body)).status, 200);
    }
    assert.equal((await rows(`SELECT 1 FROM comments`)).length, 0);
  });
  it("a comment on another account is not ours", async () => {
    await campaign();
    await post({ entry: [{ id: "999", changes: [{ field: "comments", value: { id: "c1", text: "link", from: { id: "p1" }, media: { id: "post1" } } }] }] });
    assert.equal((await rows(`SELECT 1 FROM outbound_jobs`)).length, 0);
  });
});

describe("signing in", () => {
  const ASHA = { businessName: "Hampers", contactName: "Asha", email: "asha@example.com", phone: null, instagramHandle: "h", sells: "gifts", busiestPostComments: null, destination: null };
  const lastCode = async () => /code is (\d{6})/.exec((await rows(`SELECT body FROM email_outbox WHERE subject LIKE '%code%' ORDER BY created_at DESC LIMIT 1`))[0].body)![1]!;
  const cookie = (r: { res: Response }) => /ia_client=([^;]*)/.exec(r.res.headers.get("set-cookie") ?? "")?.[1];

  it("client: code by email, spaces allowed, then signed out", async () => {
    await createStartRequest(ASHA);
    assert.equal((await call(askCode, { email: " ASHA@example.com " })).status, 200);
    const code = await lastCode();
    const session = cookie(await call(enterCode, { email: "asha@example.com", code: `${code.slice(0, 3)} ${code.slice(3)}` }));
    assert.equal((await clientForSession(session))?.contact_name, "Asha");
    await call(signOut, {}, "", "", { cookie: `ia_client=${session}` });
    assert.equal(await clientForSession(session), null);
  });
  it("client: only the newest code works, and not after 10 minutes", async () => {
    await createStartRequest(ASHA);
    await call(askCode, { email: ASHA.email });
    const first = await lastCode();
    await db.query(`UPDATE client_login_codes SET created_at = created_at - INTERVAL '1 minute'`);
    await call(askCode, { email: ASHA.email });
    const second = await lastCode();
    if (first !== second) assert.equal((await call(enterCode, { email: ASHA.email, code: first })).status, 400);
    await db.query(`UPDATE client_login_codes SET expires_at = NOW() - INTERVAL '1 second'`);
    assert.equal((await call(enterCode, { email: ASHA.email, code: second })).status, 400);
  });
  it("client: a closed client can't sign in, and an open session ends", async () => {
    await createStartRequest(ASHA);
    await call(askCode, { email: ASHA.email });
    const session = cookie(await call(enterCode, { email: ASHA.email, code: await lastCode() }));
    await db.query(`UPDATE clients SET status = 'CLOSED'`);
    assert.equal(await clientForSession(session), null);
    await db.query(`DELETE FROM email_outbox`);
    assert.equal((await call(askCode, { email: ASHA.email })).status, 200);
    assert.equal((await rows(`SELECT 1 FROM email_outbox`)).length, 0);
  });
  it("client: wrong input is explained", async () => {
    for (const body of [{}, "null", { email: "asha" }]) assert.equal((await call(askCode, body)).status, 400);
    for (const body of [{}, "null", { email: ASHA.email }, { email: ASHA.email, code: "abc" }]) assert.equal((await call(enterCode, body)).status, 400);
  });
  it("admin: right, wrong, empty, no password set, and sign out", async () => {
    assert.match((await call(adminIn, { password: "right-password" })).res.headers.get("set-cookie") ?? "", /ia_admin=/);
    assert.equal((await call(adminIn, { password: "wrong" })).status, 401);
    for (const body of [{}, "null", { password: "" }, { password: 5 }]) assert.equal((await call(adminIn, body)).status, 400);
    assert.match((await call(adminOut)).res.headers.get("set-cookie") ?? "", /ia_admin=;/);
    delete process.env.ADMIN_PASSWORD;
    assert.equal((await call(adminIn, { password: "x" })).status, 503);
  });
});
