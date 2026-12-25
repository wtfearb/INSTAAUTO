/**
 * Phase 0 checks: the 4 confirmed bugs plus the safety fixes.
 * Needs: local Postgres (DATABASE_URL), `npx tsx scripts/stubs/meta-stub.ts`, and the app
 * running with .env.local pointing at the stub. Run: npx tsx scripts/e2e/phase0.ts
 */
import {
  admin, APP, check, commentEvent, cron, db, drain, IG, messageEvent, report, resetDb,
  sentMessages, stub, webhook,
} from "./lib";

async function main() {
  await db.connect();
  await resetDb();

  console.log("Bug 1: login callback");
  const tenantsBefore = Number((await db.query(`SELECT COUNT(*) FROM tenants`)).rows[0].count);
  const cb = await fetch(`${APP}/api/auth/meta/callback?code=stranger_code`, { redirect: "manual" });
  const loc = cb.headers.get("location") ?? "";
  check("callback without signed state is refused", cb.status === 307 && loc.includes("auth_error"), loc);
  const tenantsAfter = Number((await db.query(`SELECT COUNT(*) FROM tenants`)).rows[0].count);
  check("no account was saved", tenantsAfter === tenantsBefore, { tenantsBefore, tenantsAfter });
  const forged = await fetch(`${APP}/api/auth/meta/callback?code=x&state=abc.def`, {
    redirect: "manual",
    headers: { Cookie: "ia_oauth_nonce=abc" },
  });
  check("forged state is refused", (forged.headers.get("location") ?? "").includes("auth_error"));
  const startNoAuth = await fetch(`${APP}/api/auth/meta/start`, { redirect: "manual" });
  check("starting the login needs the admin password", startNoAuth.status === 307 && /\/admin\/login$/.test(startNoAuth.headers.get("location") ?? ""), startNoAuth.status);
  const start = await admin(`/api/auth/meta/start`);
  const startLoc = start.headers.get("location") ?? "";
  check(
    "admin login start carries a signed state and sets the cookie",
    start.status === 307 && /state=[^&]+\.[0-9a-f]{64}/.test(decodeURIComponent(startLoc)) &&
      (start.headers.get("set-cookie") ?? "").includes("ia_oauth_nonce="),
    startLoc
  );

  console.log("Campaign with follow-up");
  const rule = await admin(`/api/rules`, {
    method: "POST",
    body: JSON.stringify({
      name: "Guide",
      trigger_keyword: "link",
      match_type: "CONTAINS",
      dm_text: "Hi {name}! Tap below and I'll send the guide.",
      quick_reply_label: "Send guide",
      followup_text: "Here it is: https://example.com/guide",
      public_reply_variants: ["Check your inbox!"],
    }),
  });
  check("campaign created", rule.status === 201, rule.json);
  const ruleId = rule.json?.rule?.id as string;

  const w1 = await webhook(commentEvent("c_1", "Send me the LINK", { id: "u_1", username: "asha" }));
  check("comment webhook accepted", w1.status === 200 && w1.json?.outcomes?.[0]?.status === "enqueued", w1.json);
  await drain();
  let sent = await sentMessages();
  const dm = sent.find((s) => s.kind === "message" && s.body?.recipient?.comment_id === "c_1");
  check("private reply sent with the person's name", Boolean(dm) && dm.body.message.text.includes("@asha"), dm);
  check(
    "quick reply carries the campaign id (bug 3 fix)",
    dm?.body?.message?.quick_replies?.[0]?.payload === `RULE:${ruleId}`,
    dm?.body?.message?.quick_replies
  );
  check("public reply sent once", sent.filter((s) => s.kind === "public_reply" && s.comment_id === "c_1").length === 1);
  const cRow = (await db.query(`SELECT status FROM comments WHERE comment_id = 'c_1'`)).rows[0];
  check("comment marked SENT in the inbox", cRow?.status === "SENT", cRow);

  console.log("Bug 2: retry of a job that already went out");
  const pub = (await db.query(`SELECT id FROM outbound_jobs WHERE job_type = 'PUBLIC_COMMENT_REPLY' AND status = 'SENT' LIMIT 1`)).rows[0];
  const retry = await admin(`/api/jobs/${pub.id}/retry`, { method: "POST" });
  check("retry of a SENT job is refused", retry.status === 409, retry.json);
  await drain();
  sent = await sentMessages();
  check("public reply still posted only once", sent.filter((s) => s.kind === "public_reply" && s.comment_id === "c_1").length === 1);

  console.log("Bug 3: button tap and YES get the follow-up");
  await webhook(messageEvent("m_1", "u_1", "Send guide", `RULE:${ruleId}`));
  await drain();
  sent = await sentMessages();
  const fu = sent.find((s) => s.kind === "message" && s.body?.recipient?.id === "u_1");
  check("button tap sends the follow-up", fu?.body?.message?.text?.includes("https://example.com/guide"), fu);
  await webhook(messageEvent("m_2", "u_1", "yes"));
  await drain();
  sent = await sentMessages();
  check(
    "a second YES does not send the follow-up again",
    sent.filter((s) => s.kind === "message" && s.body?.recipient?.id === "u_1").length === 1
  );
  await webhook(commentEvent("c_2", "link pls", { id: "u_2", username: "ravi" }));
  await drain();
  await webhook(messageEvent("m_3", "u_2", "Haan ji!"));
  await drain();
  sent = await sentMessages();
  check("typed 'Haan ji' also gets the follow-up", Boolean(sent.find((s) => s.kind === "message" && s.body?.recipient?.id === "u_2")));

  console.log("Too fast: hold, then send later");
  await stub("/__fail", { mode: "rate", times: 1 });
  await webhook(commentEvent("c_3", "link", { id: "u_3", username: "meera" }));
  await drain();
  const rl = (await db.query(
    `SELECT status, EXTRACT(EPOCH FROM (scheduled_for - updated_at))::int AS wait
     FROM outbound_jobs WHERE recipient_ref = 'c_3' AND job_type = 'PRIVATE_REPLY'`
  )).rows[0];
  check("a 'too fast' answer keeps the DM waiting", rl?.status === "PENDING", rl);
  const held = (await db.query(`SELECT EXTRACT(EPOCH FROM hold_until - NOW())::int AS left FROM tenant_settings WHERE hold_count = 1`)).rows[0];
  check("and stops the account for about 15 minutes", held?.left > 800 && held.left <= 900, held);
  await db.query(`UPDATE tenant_settings SET hold_until = NOW() - INTERVAL '1 second'`);
  await db.query(`UPDATE outbound_jobs SET scheduled_for = NOW() WHERE status = 'PENDING'`);
  await drain();
  const rl2 = (await db.query(`SELECT status FROM outbound_jobs WHERE recipient_ref = 'c_3' AND job_type = 'PRIVATE_REPLY'`)).rows[0];
  check("it goes out when the hold is over", rl2?.status === "SENT", rl2);

  console.log("Stuck-job sweeper");
  await db.query(
    `UPDATE outbound_jobs SET status = 'PROCESSING', updated_at = NOW() - INTERVAL '10 minutes'
     WHERE recipient_ref = 'c_3'`
  );
  await drain();
  const swept = (await db.query(`SELECT job_type, status FROM outbound_jobs WHERE recipient_ref = 'c_3' ORDER BY job_type`)).rows;
  const pubSwept = swept.find((r) => r.job_type === "PUBLIC_COMMENT_REPLY");
  check("stuck public reply goes to NEEDS_REVIEW, not resent", pubSwept?.status === "NEEDS_REVIEW", swept);
  sent = await sentMessages();
  check("stuck public reply was not posted twice", sent.filter((s) => s.kind === "public_reply" && s.comment_id === "c_3").length === 1);
  const prvSwept = swept.find((r) => r.job_type === "PRIVATE_REPLY");
  check("stuck private reply retried; Meta says it is already there, so it is marked sent", prvSwept?.status === "SENT", swept);
  check("and the DM went out only once", sent.filter((s) => s.body?.recipient?.comment_id === "c_3").length === 1);

  console.log("Timeout on a DM marks it for review");
  await stub("/__fail", { mode: "hang", times: 1 });
  await webhook(messageEvent("m_4", "u_3", "yes"));
  await drain();
  const hung = (await db.query(`SELECT status, last_error FROM outbound_jobs WHERE recipient_ref = 'u_3' AND job_type = 'DM_REPLY'`)).rows[0];
  check("timed-out DM is NEEDS_REVIEW (may have been delivered)", hung?.status === "NEEDS_REVIEW", hung);

  console.log("Polling reads every comment on a selected post");
  const many = Array.from({ length: 130 }, (_, i) => ({
    id: `pc_${i}`,
    text: i % 2 === 0 ? "link please" : "nice post",
    timestamp: new Date(Date.now() - 60_000).toISOString(),
    from: { id: `pu_${i}`, username: `fan${i}` },
  }));
  await stub("/__media", {
    media: [{ id: "media_9", caption: "Big reel", comments_count: 130, timestamp: new Date().toISOString() }],
    comments: { media_9: many },
  });
  await db.query(
    `INSERT INTO tracked_media (tenant_id, media_id, is_selected)
     SELECT id, 'media_9', TRUE FROM tenants WHERE ig_account_id = $1
     ON CONFLICT (tenant_id, media_id) DO UPDATE SET is_selected = TRUE`,
    [IG]
  );
  const poll = await cron(`/api/cron/poll-comments`);
  check("poll saw all 130 comments across 3 pages", poll.json?.summary?.commentsInspected === 130, poll.json);
  const matched = Number((await db.query(`SELECT COUNT(*) FROM comments WHERE media_id = 'media_9' AND status IN ('QUEUED', 'SENT')`)).rows[0].count);
  check("65 matching comments queued or already sent", matched === 65, matched);
  const poll2 = await cron(`/api/cron/poll-comments`);
  check("second poll handles no comment again", poll2.json?.summary?.commentsInspected === 0 && poll2.json?.summary?.enqueued === 0, poll2.json);

  console.log("Pace limit");
  const d = await drain();
  check("no more than 10 sent in a minute (default pace)", typeof d?.summary?.sent === "number" && d.summary.sent <= 10, d);
  const deferred = (await db.query(`SELECT COUNT(*) FROM outbound_jobs WHERE status = 'PENDING' AND last_error LIKE 'Pace limit%'`)).rows[0].count;
  check("the rest wait for the pace limit", Number(deferred) > 0, deferred);

  await db.end();
  process.exit(report() > 0 ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  await db.end().catch(() => {});
  process.exit(1);
});
