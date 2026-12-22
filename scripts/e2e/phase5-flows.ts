/**
 * Conversation-flow checks: a campaign with buttons, cards and steps, sent end to end against
 * the Meta stub. Same setup as phase0.ts. Run: npx tsx scripts/e2e/phase5-flows.ts
 */
import { admin, check, commentEvent, cron, db, drain, messageEvent, report, resetDb, sentMessages, sleep, stub, webhook, IG } from "./lib";

const flow = {
  start: "hi",
  steps: [
    {
      id: "hi",
      name: "Welcome",
      blocks: [
        {
          type: "text",
          text: "Hi {name}! Want the price list?",
          buttons: [
            { type: "step", title: "Yes please", next: "prices" },
            { type: "link", title: "Shop now" },
          ],
        },
      ],
    },
    {
      id: "prices",
      name: "Prices",
      blocks: [
        { type: "text", text: "Here are our hampers" },
        { type: "pause", seconds: 2 },
        {
          type: "cards",
          cards: [
            { title: "Small hamper", subtitle: "Rs 999", buttons: [{ type: "link", title: "Buy", url: "https://example.com/small" }] },
            { title: "Big hamper", subtitle: "Rs 1999", buttons: [{ type: "step", title: "Sizes", next: "sizes" }] },
          ],
        },
      ],
    },
    {
      id: "sizes",
      blocks: [{ type: "text", text: "Which size?", quick_replies: [{ title: "Small", next: "prices" }, { title: "Big", next: "prices" }] }],
    },
  ],
};

function att(m: any) {
  return m?.body?.message?.attachment?.payload;
}

async function main() {
  await db.connect();
  await resetDb();

  console.log("Saving");
  const badFirst = await admin(`/api/rules`, {
    method: "POST",
    body: JSON.stringify({
      trigger_keyword: "price",
      match_type: "CONTAINS",
      destination_url: "https://shop.example.com",
      flow: { steps: [{ id: "a", blocks: [{ type: "text", text: "one" }, { type: "text", text: "two" }] }] },
    }),
  });
  check("first step with two messages is refused in plain words", badFirst.status === 400 && /only one message/.test(badFirst.json?.error ?? ""), badFirst.json);

  const created = await admin(`/api/rules`, {
    method: "POST",
    body: JSON.stringify({
      name: "Hamper chat",
      trigger_keyword: "price",
      match_type: "CONTAINS",
      destination_url: "https://shop.example.com",
      public_reply_variants: [],
      flow,
    }),
  });
  const rule = created.json?.rule;
  check("flow campaign saved without a separate first DM text", created.status === 201 && rule?.flow?.steps?.length === 3, created.json);
  check("first message's words kept as the summary", rule?.dm_text === "Hi {name}! Want the price list?", rule?.dm_text);

  console.log("First DM");
  await webhook(commentEvent("fc1", "price please", { id: "igsid_asha", username: "asha" }));
  await drain(1);
  let sent = await sentMessages();
  const first = sent.find((s) => s.body?.recipient?.comment_id === "fc1");
  const p = att(first);
  check("first DM is a button message as a reply to the comment", p?.template_type === "button", first);
  check("name filled in", p?.text === "Hi @asha! Want the price list?", p?.text);
  check("step button carries the step", p?.buttons?.[0]?.type === "postback" && p?.buttons?.[0]?.payload === `F:${rule?.id}:prices`, p?.buttons);
  check("link button goes through a tracked link", /\/l\/[A-Za-z0-9_-]+$/.test(p?.buttons?.[1]?.url ?? ""), p?.buttons);
  const conv1 = (await db.query(`SELECT last_step_id FROM conversations WHERE igsid = 'igsid_asha'`)).rows[0];
  check("conversation remembers the step sent", conv1?.last_step_id === "hi", conv1);

  console.log("Tap with payload (webhook)");
  await webhook({
    object: "instagram",
    entry: [{
      id: IG,
      time: Date.now(),
      messaging: [{ sender: { id: "igsid_asha" }, recipient: { id: IG }, timestamp: Date.now(), postback: { mid: "pb1", title: "Yes please", payload: `F:${rule?.id}:prices` } }],
    }],
  });
  await drain(1);
  sent = await sentMessages();
  let toAsha = sent.filter((s) => s.body?.recipient?.id === "igsid_asha");
  check("only the text goes before the pause", toAsha.length === 1 && toAsha[0].body.message.text === "Here are our hampers", toAsha);
  await sleep(2300);
  await drain(1);
  sent = await sentMessages();
  toAsha = sent.filter((s) => s.body?.recipient?.id === "igsid_asha");
  const cards = att(toAsha[1]);
  check("carousel follows after the pause", toAsha.length === 2 && cards?.template_type === "generic" && cards?.elements?.length === 2, toAsha);
  check("custom card link is tracked too", /\/l\//.test(cards?.elements?.[0]?.buttons?.[0]?.url ?? ""), cards?.elements?.[0]);

  console.log("Double tap");
  await webhook({
    object: "instagram",
    entry: [{ id: IG, time: Date.now(), messaging: [{ sender: { id: "igsid_asha" }, recipient: { id: IG }, timestamp: Date.now(), postback: { mid: "pb2", title: "Yes please", payload: `F:${rule?.id}:prices` } }] }],
  });
  await sleep(2300);
  await drain(2);
  sent = await sentMessages();
  check("a second tap on the same step sends nothing more", sent.filter((s) => s.body?.recipient?.id === "igsid_asha").length === 2);

  console.log("Tap seen only as words (inbox)");
  await webhook(messageEvent("m_sizes", "igsid_asha", "sizes"));
  await drain(1);
  sent = await sentMessages();
  const qr = sent.filter((s) => s.body?.recipient?.id === "igsid_asha").at(-1);
  check("typing a button's label sends its step", qr?.body?.message?.text === "Which size?" && qr?.body?.message?.quick_replies?.length === 2, qr);

  await webhook(messageEvent("m_hello", "igsid_asha", "hello there"));
  await drain(1);
  sent = await sentMessages();
  check("other words don't move the conversation", sent.filter((s) => s.body?.recipient?.id === "igsid_asha").length === 3);

  console.log("Quick reply tap");
  await webhook(messageEvent("m_small", "igsid_asha", "Small", `F:${rule?.id}:prices`));
  await sleep(2300);
  await drain(2);
  sent = await sentMessages();
  check("quick reply sends its step (both messages)", sent.filter((s) => s.body?.recipient?.id === "igsid_asha").length === 5);

  console.log("Stale step");
  await webhook(messageEvent("m_bad", "igsid_asha", "x", `F:${rule?.id}:gone`));
  const skipped = (await db.query(`SELECT COUNT(*)::int AS n FROM outbound_jobs WHERE event_id = 'm_bad'`)).rows[0];
  check("tap on a step that was deleted sends nothing", skipped?.n === 0, skipped);

  console.log("Taps read from the DM inbox (no webhook)");
  await webhook(commentEvent("fc3", "price", { id: "igsid_meera", username: "meera" }));
  await drain(1);
  const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
  await stub("/__inbox", {
    data: [
      {
        id: "chat_meera",
        updated_time: iso(5000),
        participants: { data: [{ id: IG, username: "stub_shop" }, { id: "igsid_meera", username: "meera" }] },
        messages: { data: [
          { id: "inb_old", message: "Yes please", from: { id: "igsid_meera" }, created_time: iso(20 * 60 * 1000) },
          { id: "inb1", message: "Yes please", from: { id: "igsid_meera" }, created_time: iso(5000) },
          { id: "inb_mine", message: "Hi @meera! Want the price list?", from: { id: IG }, created_time: iso(60000) },
        ] },
      },
      {
        id: "chat_stranger",
        updated_time: iso(3000),
        participants: { data: [{ id: IG }, { id: "igsid_stranger" }] },
        messages: { data: [{ id: "inb2", message: "price", from: { id: "igsid_stranger" }, created_time: iso(3000) }] },
      },
    ],
  });
  const poll1 = await cron("/api/cron/poll-inbox");
  check("inbox reader runs", poll1.status === 200 && poll1.json?.ok === true, poll1.json);
  await drain(1);
  sent = await sentMessages();
  const toMeera = sent.filter((s) => s.body?.recipient?.id === "igsid_meera");
  check("a tap seen in the inbox sends the next step", toMeera.length === 1 && toMeera[0].body.message.text === "Here are our hampers", toMeera);
  check("a DM from someone we never wrote to is not answered", !sent.some((s) => s.body?.recipient?.id === "igsid_stranger"));
  const oldSeen = (await db.query(`SELECT 1 FROM webhook_events WHERE event_id = 'inb_old'`)).rowCount;
  check("messages older than 15 minutes are ignored", oldSeen === 0, oldSeen);
  const poll2 = await cron("/api/cron/poll-inbox");
  await sleep(2300);
  await drain(2);
  sent = await sentMessages();
  check("reading the inbox again doesn't send the step twice", poll2.json?.summary?.seen === 0 && sent.filter((s) => s.body?.recipient?.id === "igsid_meera").length === 2, poll2.json);
  const noAuth = await fetch(`${process.env.E2E_APP ?? "http://127.0.0.1:3000"}/api/cron/poll-inbox`);
  check("inbox reader needs the cron secret", noAuth.status === 401, noAuth.status);

  console.log("Editing");
  const off = await admin(`/api/rules/${rule?.id}`, { method: "PATCH", body: JSON.stringify({ flow: null, dm_text: "Plain DM {link}" }) });
  check("flow can be turned off again", off.status === 200 && off.json?.rule?.flow === null, off.json);
  const back = await admin(`/api/rules/${rule?.id}`, { method: "PATCH", body: JSON.stringify({ flow: { steps: [] } }) });
  check("an empty flow is refused", back.status === 400, back.json);

  console.log("Classic campaign still works");
  await webhook(commentEvent("fc2", "price?", { id: "igsid_ravi", username: "ravi" }));
  await drain(1);
  sent = await sentMessages();
  const classic = sent.find((s) => s.body?.recipient?.comment_id === "fc2");
  check("plain campaign sends plain text with the link", typeof classic?.body?.message?.text === "string" && /\/l\//.test(classic.body.message.text), classic);

  process.exit(report() ? 1 : 0);
}

void main();
