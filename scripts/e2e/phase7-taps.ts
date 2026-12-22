/**
 * Button taps on a plain campaign, the DM inbox reader and honest link clicks, end to end against
 * the Meta stub. Same setup as phase0.ts. Run: npx tsx scripts/e2e/phase7-taps.ts
 *
 * Found in the first live test on a client copy (22 Dec 2026): a tap on a plain campaign's button
 * got no follow-up, reading the inbox timed out, and link previews were counted as clicks.
 */
import { admin, APP, check, commentEvent, cron, db, drain, IG, report, resetDb, sentMessages, stub, webhook } from "./lib";

const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

function chat(id: string, person: string, updatedMsAgo: number, messages: { id: string; text: string; msAgo: number }[]) {
  return {
    id,
    updated_time: iso(updatedMsAgo),
    participants: { data: [{ id: IG, username: "stub_shop" }, { id: person, username: person.replace("igsid_", "") }] },
    messages: { data: messages.map((m) => ({ id: m.id, message: m.text, from: { id: person }, created_time: iso(m.msAgo) })) },
  };
}

async function toPerson(igsid: string) {
  return (await sentMessages()).filter((s) => s.body?.recipient?.id === igsid);
}

async function clicks(token: string) {
  const link = (await db.query(`SELECT click_count FROM tracked_links WHERE token = $1`, [token])).rows[0];
  const events = (await db.query(`SELECT COUNT(*)::int AS n FROM funnel_events WHERE kind = 'LINK_CLICK' AND link_token = $1`, [token])).rows[0];
  return { link: link?.click_count, events: events?.n };
}

async function main() {
  await db.connect();
  await resetDb();

  const created = await admin(`/api/rules`, {
    method: "POST",
    body: JSON.stringify({
      name: "Plain with button",
      trigger_keyword: "details",
      match_type: "EXACT",
      dm_text: "Hi {name}! Here is your link: {link}",
      quick_reply_label: "Send Details",
      followup_text: "Here are the details",
      destination_url: "https://shop.example.com/",
      public_reply_variants: [],
    }),
  });
  check("plain campaign with a button saved", created.status === 201, created.json);

  for (const who of ["asha", "ravi", "meera", "old"]) {
    await webhook(commentEvent(`tap_${who}`, "details", { id: `igsid_${who}`, username: who }));
  }
  await drain(2);
  const firsts = (await sentMessages()).filter((s) => String(s.body?.recipient?.comment_id ?? "").startsWith("tap_"));
  check("first DM went to all four", firsts.length === 4, firsts.length);

  console.log("Tap on a plain campaign's button, seen only in the inbox");
  // slowNested: like the live account, listing chats together with their messages takes too long.
  await stub("/__inbox", {
    slowNested: true,
    failChats: ["chat_ravi"],
    data: [
      chat("chat_ravi", "igsid_ravi", 2000, [{ id: "t_ravi", text: "Send Details", msAgo: 2000 }]),
      chat("chat_asha", "igsid_asha", 3000, [{ id: "t_asha", text: "Send Details", msAgo: 3000 }]),
      chat("chat_meera", "igsid_meera", 4000, [{ id: "t_meera", text: "is this available in red", msAgo: 4000 }]),
      chat("chat_friend", "igsid_friend", 5000, [{ id: "t_friend", text: "Send Details", msAgo: 5000 }]),
      chat("chat_old", "igsid_old", 60 * 60 * 1000, [{ id: "t_old", text: "Send Details", msAgo: 60 * 60 * 1000 }]),
    ],
  });
  const poll = await cron("/api/cron/poll-inbox");
  check("inbox is read even when chats with messages are slow to list", poll.status === 200 && poll.json?.ok === true, poll);
  await drain(1);
  const asha = await toPerson("igsid_asha");
  check("a tap on the button sends the follow-up", asha.length === 1 && asha[0].body.message.text.startsWith("Here are the details"), asha);
  check("other words get no follow-up", (await toPerson("igsid_meera")).length === 0);
  check("someone no campaign wrote to gets nothing", (await toPerson("igsid_friend")).length === 0);

  const reads: string[] = (await stub("/__reads", {})).reads;
  check("only recent chats a campaign started are opened", JSON.stringify([...reads].sort()) === JSON.stringify(["chat_asha", "chat_meera", "chat_ravi"]), reads);
  check("one chat failing is reported and doesn't stop the others", poll.json?.summary?.errors?.length === 1, poll.json);

  console.log("Next minute");
  await stub("/__inbox", {
    slowNested: true,
    data: [
      chat("chat_ravi", "igsid_ravi", 2000, [{ id: "t_ravi", text: "Send Details", msAgo: 62_000 }]),
      chat("chat_asha", "igsid_asha", 3000, [{ id: "t_asha2", text: "send details", msAgo: 1000 }, { id: "t_asha", text: "Send Details", msAgo: 63_000 }]),
    ],
  });
  await cron("/api/cron/poll-inbox");
  await drain(1);
  check("the chat that failed is answered on the next check", (await toPerson("igsid_ravi")).length === 1);
  check("a second tap doesn't send the follow-up again", (await toPerson("igsid_asha")).length === 1);

  console.log("Meta refuses every chat");
  await stub("/__inbox", {
    failChats: ["chat_meera"],
    data: [chat("chat_meera", "igsid_meera", 1000, [{ id: "t_meera2", text: "Send Details", msAgo: 1000 }])],
  });
  const allFail = await cron("/api/cron/poll-inbox");
  check("a check where nothing could be read is not reported as fine", allFail.status === 502 && allFail.json?.ok === false, allFail);

  console.log("Link clicks");
  const token = (await db.query(`SELECT last_link_token AS t FROM conversations WHERE igsid = 'igsid_asha'`)).rows[0]?.t as string;
  const open = (ua: string, method = "GET") =>
    fetch(`${APP}/l/${token}`, { method, redirect: "manual", headers: { "User-Agent": ua } });
  const phone =
    "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0 Mobile Safari/537.36 Instagram 400.0.0.0 Android";

  for (const bot of [
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)",
    "WhatsApp/2.23.20.0",
  ]) {
    const res = await open(bot);
    check(`preview still gets the page: ${bot.split("/")[0]}`, res.status === 302 && res.headers.get("location") === "https://shop.example.com/", res.status);
  }
  await open(phone, "HEAD");
  const afterBots = await clicks(token);
  check("link previews are not counted", afterBots.link === 0 && afterBots.events === 0, afterBots);

  const person = await open(phone);
  const afterPerson = await clicks(token);
  check("a person in Instagram's own browser is counted once", person.status === 302 && afterPerson.link === 1 && afterPerson.events === 1, afterPerson);

  console.log("Notification warnings");
  // On a live client copy (22 Dec 2026) Instagram refused every reply after a tap until message
  // notifications were on, while the admin only said "Polling still works, but it's slower".
  const about = async (field: string) =>
    ((await admin(`/api/admin/health`)).json?.warnings as string[]).filter((w) => w.includes(`"${field}"`));
  await stub("/__subscribed", { fields: ["comments"] });
  const noMessages = await about("messages");
  check(
    "messages off: says replies can fail and where to fix it",
    noMessages.length === 1 && /replies after a button tap can fail/.test(noMessages[0]!) &&
      /Webhook Subscription/.test(noMessages[0]!) && !/Polling still works/.test(noMessages[0]!),
    noMessages
  );
  await stub("/__subscribed", { fields: ["messages"] });
  const noComments = await about("comments");
  check("comments off: says new comments only show up slower", noComments.length === 1 && /slower/.test(noComments[0]!), noComments);
  check("messages on: no warning about messages", (await about("messages")).length === 0);

  process.exit(report() ? 1 : 0);
}

void main();
