/**
 * Phase 9: every admin and client button, clicked in a real browser (see browser.ts).
 * Same setup as phase0.ts, store off, ALLOW_LOG_MAIL=1. Run: npx tsx scripts/e2e/phase9-clicks.ts
 */
import { Browser } from "./browser";
import { admin, check, commentEvent, db, drain, report, resetDb, sentMessages, webhook } from "./lib";

let b: Browser;
const only = process.argv[2];
const parts: Array<[string, () => Promise<void>]> = [];
const part = (name: string, run: () => Promise<void>) => parts.push([name, run]);

const campaign = async (over: object) =>
  (await admin(`/api/rules`, { method: "POST", body: JSON.stringify({ match_type: "CONTAINS", trigger_keyword: "link", dm_text: "Hi {name}!", ...over }) })).json.rule;
let n = 0;
const comment = async (text: string, username: string, post = "post_a") => {
  n += 1;
  await webhook(commentEvent(`k${Date.now()}${n}`, text, { id: `person_${username}`, username }, post));
};
const status = async (username: string) => (await db.query(`SELECT status, rule_id, reason FROM comments WHERE username = $1 ORDER BY created_at DESC LIMIT 1`, [username])).rows[0];
const dmsTo = async (username: string) => {
  const ids = (await db.query(`SELECT comment_id FROM comments WHERE username = $1`, [username])).rows.map((r) => r.comment_id);
  return (await sentMessages()).filter((s) => ids.includes(s.body?.recipient?.comment_id));
};
const openTab = async (name: string) => { await b.goto("/admin"); await b.click(name); };

part("Comments", async () => {
  const a = await campaign({ name: "Post A link", media_id: "post_a" });
  await comment("nice pic", "riya");
  await openTab("Comments");
  await b.click("Skipped");
  await b.sees("@riya");
  await b.click("Send", "@riya");
  await drain();
  check("Send on a skipped comment sends the only campaign for that post", (await dmsTo("riya")).length === 1 && (await status("riya")).rule_id === a.id, await b.text());
  check("and says so", await b.sees("1 DM"), await b.text());

  await campaign({ name: "Post A price", media_id: "post_a", trigger_keyword: "price" });
  await comment("lovely", "tara");
  await b.click("Refresh");
  await b.sees("@tara");
  await b.click("Send", "@tara");
  check("with two campaigns, Send asks which one", await b.sees("Choose a campaign"), await b.text());
  await b.fill("Campaign", "Post A price", "@tara");
  await b.click("Send", "@tara");
  await drain();
  check("and sends the one picked", (await dmsTo("tara")).length === 1, await status("tara"));
});

async function main() {
  await db.connect();
  b = await Browser.open();
  try {
    await b.signIn();
    for (const [name, run] of parts) {
      if (only && !name.toLowerCase().includes(only.toLowerCase())) continue;
      console.log(name);
      await resetDb();
      b.errors = [];
      b.confirm = true;
      try { await run(); } catch (err) { check(`${name}: finished`, false, err instanceof Error ? err.message : err); }
      check(`${name}: no errors in the page`, b.errors.length === 0, b.errors);
    }
  } finally {
    await b.close();
    await db.end();
  }
  process.exit(report() > 0 ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
