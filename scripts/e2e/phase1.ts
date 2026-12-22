/**
 * Phase 1 checks: admin APIs for posts, comments inbox, settings, queue, health and funnel.
 * Same setup as phase0.ts. Run: npx tsx scripts/e2e/phase1.ts
 */
import { admin, APP, check, commentEvent, cron, db, drain, report, resetDb, sentMessages, stub, webhook } from "./lib";

async function main() {
  await db.connect();
  await resetDb();

  console.log("Admin page");
  const noAuth = await fetch(`${APP}/admin`, { redirect: "manual" });
  check("admin page needs the password", noAuth.status === 307 && /\/admin\/login$/.test(noAuth.headers.get("location") ?? ""), noAuth.status);
  const page = await admin(`/admin`);
  check("admin page loads with the password", page.status === 200 && page.text.includes("INSTAAUTO"), page.status);
  const noAuthApi = await fetch(`${APP}/api/admin/settings`);
  check("admin API needs the password", noAuthApi.status === 401, noAuthApi.status);

  console.log("Settings");
  const s1 = await admin(`/api/admin/settings`);
  check("default pace is 10 a minute", s1.json?.settings?.pace_per_min === 10, s1.json);
  const bad = await admin(`/api/admin/settings`, { method: "PATCH", body: JSON.stringify({ pace_per_min: 50 }) });
  check("pace above 12 a minute is refused", bad.status === 400, bad.json);
  const s2 = await admin(`/api/admin/settings`, {
    method: "PATCH",
    body: JSON.stringify({ pace_per_min: 6, store_name: "My Brand", whatsapp_number: "+91 98765 43210", role: "x" }),
  });
  check(
    "pace, store name and WhatsApp number saved",
    s2.json?.settings?.pace_per_min === 6 && s2.json?.settings?.store_name === "My Brand" &&
      s2.json?.settings?.whatsapp_number === "919876543210",
    s2.json
  );

  console.log("Posts");
  await stub("/__media", {
    media: [
      { id: "post_a", caption: "Reel A", comments_count: 2, timestamp: new Date().toISOString() },
      { id: "post_b", caption: "Reel B", comments_count: 0, timestamp: new Date(Date.now() - 86400000).toISOString() },
    ],
    comments: {},
  });
  const media = await admin(`/api/admin/media?refresh=1`);
  check("post list read from Instagram", media.json?.media?.length === 2 && !media.json?.refreshError, media.json);
  const sel = await admin(`/api/admin/media/post_a`, { method: "PATCH", body: JSON.stringify({ is_selected: true }) });
  check("post can be selected", sel.json?.media?.is_selected === true, sel.json);
  const selBad = await admin(`/api/admin/media/nope`, { method: "PATCH", body: JSON.stringify({ is_selected: true }) });
  check("unknown post gives 404", selBad.status === 404, selBad.status);

  console.log("Approval campaign");
  const rule = await admin(`/api/rules`, {
    method: "POST",
    body: JSON.stringify({
      name: "Price list",
      media_id: "post_a",
      trigger_keyword: "price",
      match_type: "CONTAINS",
      dm_text: "Hi {name}, here's the price list.",
      auto_send: false,
      public_reply_variants: [],
    }),
  });
  const ruleId = rule.json?.rule?.id as string;
  check("approval campaign created", rule.status === 201, rule.json);
  const other = await admin(`/api/rules`, {
    method: "POST",
    body: JSON.stringify({ name: "Catch-all", match_type: "ANY", dm_text: "Thanks {name}!", auto_send: false, media_id: "post_b" }),
  });
  const otherId = other.json?.rule?.id as string;

  await webhook(commentEvent("pc1", "price?", { id: "u1", username: "neha" }, "post_a"));
  await webhook(commentEvent("pc2", "price pls", { id: "u2", username: "arjun" }, "post_a"));
  await webhook(commentEvent("pc3", "love it", { id: "u3", username: "zoya" }, "post_a"));
  await drain();
  let sent = await sentMessages();
  check("nothing sent before approval", sent.length === 0, sent);

  const inbox = await admin(`/api/admin/comments?status=AWAITING_APPROVAL`);
  check("2 comments wait for approval", inbox.json?.comments?.length === 2, inbox.json?.counts);
  check("inbox shows the campaign name", inbox.json?.comments?.[0]?.rule_name === "Price list", inbox.json?.comments?.[0]);
  const byUser = Object.fromEntries((inbox.json?.comments ?? []).map((c: any) => [c.username, c.id]));

  const approve = await admin(`/api/admin/comments/${byUser.neha}`, { method: "POST", body: JSON.stringify({ action: "approve" }) });
  check("approve queues the DM", approve.json?.status === "QUEUED", approve.json);
  const again = await admin(`/api/admin/comments/${byUser.neha}`, { method: "POST", body: JSON.stringify({ action: "approve" }) });
  check("approving twice is refused", again.status === 409, again.json);
  const skip = await admin(`/api/admin/comments/${byUser.arjun}`, { method: "POST", body: JSON.stringify({ action: "skip" }) });
  check("skip works", skip.json?.status === "SKIPPED", skip.json);
  await drain();
  sent = await sentMessages();
  const nehaDm = sent.filter((s) => s.kind === "message" && s.body?.recipient?.comment_id === "pc1");
  check("approved comment got exactly one DM", nehaDm.length === 1 && nehaDm[0].body.message.text.includes("@neha"), nehaDm);
  check("skipped comment got no DM", !sent.some((s) => s.body?.recipient?.comment_id === "pc2"));

  const unmatched = (await db.query(`SELECT id, status FROM comments WHERE comment_id = 'pc3'`)).rows[0];
  check("comment with no keyword match is skipped", unmatched?.status === "SKIPPED", unmatched);
  const noRule = await admin(`/api/admin/comments`, { method: "POST", body: JSON.stringify({ action: "approve", ids: [unmatched.id] }) });
  check("sending an unmatched comment asks which campaign", noRule.json?.failed === 1, noRule.json);
  const withRule = await admin(`/api/admin/comments`, {
    method: "POST",
    body: JSON.stringify({ action: "approve", ids: [unmatched.id], rule_id: otherId }),
  });
  check("bulk send with a chosen campaign works", withRule.json?.done === 1, withRule.json);

  await db.query(
    `UPDATE comments SET status = 'AWAITING_APPROVAL', commented_at = NOW() - INTERVAL '8 days' WHERE comment_id = 'pc2'`
  );
  const old = await admin(`/api/admin/comments/${byUser.arjun}`, { method: "POST", body: JSON.stringify({ action: "approve" }) });
  check("comment older than 7 days can't get a DM", old.status === 409 && /7 days/.test(old.json?.error ?? ""), old.json);

  console.log("Pause");
  await admin(`/api/admin/settings`, { method: "PATCH", body: JSON.stringify({ paused: true }) });
  await admin(`/api/rules/${ruleId}`, { method: "PATCH", body: JSON.stringify({ auto_send: true }) });
  await webhook(commentEvent("pc4", "price", { id: "u4", username: "kabir" }, "post_a"));
  await drain();
  sent = await sentMessages();
  check("paused account sends nothing", !sent.some((s) => s.body?.recipient?.comment_id === "pc4"));
  await admin(`/api/admin/settings`, { method: "PATCH", body: JSON.stringify({ paused: false }) });
  await drain();
  sent = await sentMessages();
  check("unpausing sends the waiting DM", sent.some((s) => s.body?.recipient?.comment_id === "pc4"));

  console.log("Queue");
  await db.query(
    `UPDATE outbound_jobs SET status = 'NEEDS_REVIEW', last_error = 'test' WHERE recipient_ref = 'pc4' AND job_type = 'PRIVATE_REPLY'`
  );
  const review = await admin(`/api/admin/jobs?status=NEEDS_REVIEW`);
  check("queue lists jobs that need a look", review.json?.jobs?.length === 1, review.json);
  const mark = await admin(`/api/admin/jobs/${review.json.jobs[0].id}`, { method: "POST", body: JSON.stringify({ action: "mark_sent" }) });
  check("mark as sent works", mark.json?.job?.status === "SENT", mark.json);
  const mark2 = await admin(`/api/admin/jobs/${review.json.jobs[0].id}`, { method: "POST", body: JSON.stringify({ action: "cancel" }) });
  check("a sent job can't be cancelled", mark2.status === 409, mark2.json);

  console.log("Health and funnel");
  const health = await admin(`/api/admin/health`);
  check("health check answers", health.json?.ok === true && Array.isArray(health.json?.warnings), health.json);
  check("health sees notifications subscribed", health.json?.subscribedFields?.includes("comments"), health.json?.subscribedFields);
  const funnel = await admin(`/api/admin/funnel?days=7`);
  check("funnel counts 4 comments", funnel.json?.totals?.COMMENT === 4, funnel.json?.totals);
  check("funnel counts 3 DMs", funnel.json?.totals?.DM_SENT === 3, funnel.json?.totals);
  const pl = funnel.json?.campaigns?.find((c: any) => c.rule_id === ruleId);
  check("per-campaign numbers present", pl?.DM_SENT === 2 && pl?.COMMENT === 3, pl);

  console.log("Token refresh");
  const rt = await cron(`/api/cron/refresh-token`);
  check("Facebook-login token refresh is skipped", rt.json?.skipped !== undefined, rt.json);

  await db.end();
  process.exit(report() > 0 ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  await db.end().catch(() => {});
  process.exit(1);
});
