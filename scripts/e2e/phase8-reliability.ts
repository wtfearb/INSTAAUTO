/**
 * What only shows in the running app: one bad event in a webhook call, and messages that must go
 * out by themselves after the answer was sent. Same setup as phase0.ts.
 * Run: npx tsx scripts/e2e/phase8-reliability.ts
 */
import { admin, check, commentEvent, cron, db, IG, messageEvent, report, resetDb, sentMessages, sleep, webhook } from "./lib";

async function waitFor(what: () => Promise<boolean>, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await what()) return true;
  return false;
}
const texts = async (person: string) =>
  (await sentMessages()).filter((s) => s.body?.recipient?.id === person).map((s) => s.body.message.text);
const dmTo = async (commentId: string) => (await sentMessages()).filter((s) => s.body?.recipient?.comment_id === commentId).length;

async function main() {
  await db.connect();
  await resetDb();
  const made = await admin(`/api/rules`, {
    method: "POST",
    body: JSON.stringify({
      name: "Pause", trigger_keyword: "link, price", match_type: "CONTAINS",
      flow: {
        version: 1, start: "a",
        steps: [
          { id: "a", blocks: [{ type: "text", text: "Hi", buttons: [{ type: "step", title: "Prices", next: "b" }] }] },
          { id: "b", blocks: [{ type: "text", text: "First" }, { type: "pause", seconds: 2 }, { type: "text", text: "Second" }] },
        ],
      },
    }),
  });
  check("campaign with two keywords saved", made.status === 201, made.json);

  console.log("One bad event in a webhook call");
  const bad = commentEvent("bad_1", "link \u0000", { id: "p_bad", username: "bad" });
  const good = commentEvent("good_1", "price?", { id: "p_good", username: "good" });
  const both = { ...good, entry: [...bad.entry, ...good.entry] };
  const res = await webhook(both);
  check("Meta is told to send the call again", res.status === 500, res);
  check("the good comment after it still gets its DM", await waitFor(async () => (await dmTo("good_1")) === 1, 8000));
  await webhook(both);
  await sleep(1000);
  check("sending the call again doesn't send the DM again", (await dmTo("good_1")) === 1);

  console.log("Messages go out without waiting for the next scheduled run");
  await webhook(messageEvent("m_1", "p_good", "Prices", `F:${made.json.rule.id}:b`));
  check("the message after the pause is sent by itself", await waitFor(async () => (await texts("p_good")).length === 2, 12000), await texts("p_good"));

  await db.query(
    `INSERT INTO outbound_jobs (tenant_id, job_type, recipient_ref, payload, status, scheduled_for, last_error)
     SELECT id, 'DM_REPLY', 'p_late', '{"text":"Held back earlier"}', 'PENDING', NOW(), 'Pace limit 10/min reached; waiting' FROM tenants WHERE ig_account_id = $1`,
    [IG]
  );
  const poll = await cron("/api/cron/poll-comments");
  check("the every-minute check has no new comments", poll.json?.summary?.enqueued === 0, poll.json);
  check("and still sends a message the pace limit held back", await waitFor(async () => (await texts("p_late")).length === 1, 8000));

  await db.end();
  process.exit(report() > 0 ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  await db.end().catch(() => {});
  process.exit(1);
});
