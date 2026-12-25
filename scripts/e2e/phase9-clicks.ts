/**
 * Phase 9: every admin and client button, clicked in a real browser (see browser.ts).
 * Same setup as phase0.ts, store off, ALLOW_LOG_MAIL=1. Run: npx tsx scripts/e2e/phase9-clicks.ts
 * With STORE_ENABLED=1 for both the app and this script, it clicks the shop instead.
 */
import { Browser } from "./browser";
import { admin, check, commentEvent, db, drain, IG, report, resetDb, sentMessages, sleep, stub, webhook } from "./lib";

let b: Browser;
/** Part names to run, with commas between them. Nothing: all. */
const only = process.argv[2]?.toLowerCase().split(",");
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

part("Comments: more", async () => {
  await campaign({ name: "Post A link", media_id: "post_a", auto_send: false });
  for (const u of ["asha", "bela", "chitra", "dev"]) await comment("link", u);
  await comment("wow", "elsewhere", "post_z");
  await openTab("Comments");
  check("opens on the comments that need approval", (await b.sees("@asha")) && !(await b.text()).includes("@elsewhere"), await b.text());
  check("Send to selected waits for a tick", !(await b.canClick("Send DM to selected")) && !(await b.canClick("Skip selected")));
  await b.click("Skip", "@dev");
  check("Skip says so and takes it off the list", (await b.sees("Skipped 1 comment.")) && (await b.gone("@dev")), await b.text());
  await b.clickTwice("Send", "@asha");
  await b.sees("1 DM queued");
  await drain();
  check("a double click sends one DM", (await dmsTo("asha")).length === 1, await b.text());
  check("and shows no error", !(await b.text()).includes("Already"), await b.text());
  await b.fill("Select @bela", true);
  await b.fill("Select @chitra", true);
  // Someone else already skipped one of the two.
  await db.query(`UPDATE comments SET commented_at = NOW() - INTERVAL '8 days' WHERE username = 'chitra'`);
  await b.click("Send DM to 2 selected");
  check("two at once: says what went and what didn't", (await b.sees("1 DM queued")) && (await b.sees("@chitra: Older than 7 days")), await b.text());
  await b.click("All");
  await b.sees("@elsewhere");
  await b.fill("Select @elsewhere", true);
  await b.click("Send DM to 1 selected");
  check("a comment on a post with no campaign asks for one", await b.sees("Choose a campaign for @elsewhere"), await b.text());
  await b.fill("Set campaign for selected", "Post A link");
  await admin(`/api/admin/settings`, { method: "PATCH", body: JSON.stringify({ paused: true }) });
  await b.click("Send DM to 1 selected");
  check("while paused, it says the DM waits", await b.sees("Sending is paused in Settings"), await b.text());
  check("a sent comment has no Send button", !(await b.canClick("Send", "@asha")));
  await db.query(`UPDATE comments SET status = 'FAILED', reason = 'Instagram said no' WHERE username = 'asha'`);
  await b.click("Failed");
  await b.click("Try again in Queue");
  check("a failed comment leads to the queue", await b.sees("Sending queue"), await b.text());
  await b.click("Comments");
  await b.sees("Needs approval");
  await b.nextAnswer("/api/admin/comments", { fail: "The database is asleep" });
  await b.click("Refresh");
  check("a failed load is shown", await b.sees("The database is asleep"));
  await b.click("Refresh");
  check("and clears once it loads", await b.gone("The database is asleep"));
});

part("Queue", async () => {
  await campaign({ name: "Link" });
  for (const u of ["one", "two", "three", "four"]) { await stub("/__fail", { mode: "none" }); await comment("link", u); }
  await drain();
  const job = async (u: string) => (await db.query(`SELECT j.id, j.status FROM outbound_jobs j JOIN comments c ON c.comment_id = j.recipient_ref WHERE c.username = $1 AND j.job_type = 'PRIVATE_REPLY' ORDER BY j.created_at DESC LIMIT 1`, [u])).rows[0];
  const make = async (u: string, st: string) => db.query(`UPDATE outbound_jobs SET status = $2, last_error = $3, sent_at = NULL, payload = jsonb_set(payload, '{text}', to_jsonb($3::text)) WHERE id = $1`, [(await job(u)).id, st, `problem ${u}`]);
  await db.query(`DELETE FROM outbound_jobs WHERE job_type <> 'PRIVATE_REPLY'`);
  await make("one", "NEEDS_REVIEW"); await make("two", "FAILED"); await make("three", "DEAD_LETTER"); await make("four", "FAILED");
  await openTab("Queue");
  await b.sees("problem one");
  check("only a message to check has 'It went out'", (await b.canClick("It went out", "problem one")) && !(await b.canClick("It went out", "problem two")));
  await b.click("It went out", "problem one");
  await b.gone("It went out");
  check("It went out marks it sent", (await job("one")).status === "SENT", await b.text());
  await b.click("Failed");
  await b.gone("problem one");
  await b.click("Cancel", "problem two");
  await b.gone("problem two");
  check("Cancel stops the message for good", !["PENDING", "FAILED", "SENT"].includes((await job("two")).status) || (await db.query(`SELECT last_error FROM outbound_jobs WHERE id = $1`, [(await job("two")).id])).rows[0].last_error !== "problem two", await job("two"));
  await stub("/__reset", {});
  await b.clickTwice("Retry", "problem four");
  await b.gone("problem four");
  await sleep(500);
  await drain();
  check("a double click on Retry sends once", (await dmsTo("four")).length === 1, await sentMessages());
  check("and shows no error", !(await b.text()).includes("can't") && !(await b.text()).includes("Only"), await b.text());
  await b.click("Gave up");
  await b.sees("problem three");
  check("a given-up message can be tried again", await b.canClick("Retry", "problem three"));
});

part("Queue: quick filter changes", async () => {
  await campaign({ name: "Link" });
  await comment("link", "solo");
  await drain();
  await openTab("Queue");
  await b.sees("tries");
  await b.nextAnswer("status=SENT", { late: 800 });
  await b.click("Sent");
  await b.click("Failed");
  await b.sees("Nothing here.");
  await sleep(1200);
  check("a late answer doesn't replace the newer list", (await b.text()).includes("Nothing here."), await b.text());
});

part("Campaigns", async () => {
  await db.query(`INSERT INTO tracked_media (tenant_id, media_id, caption) SELECT id, 'post_a', 'Diwali hampers' FROM tenants WHERE ig_account_id = $1`, [IG]);
  const rule = async (name: string) => (await db.query(`SELECT * FROM automation_rules WHERE name = $1`, [name])).rows[0];
  await openTab("Campaigns");
  check("an empty list says so", await b.sees("No campaigns yet."));
  await b.click("New campaign");
  await b.fill("Name", "Diwali");
  await b.click("Save campaign");
  check("without a keyword it explains and stays open", (await b.sees("Add a keyword")) && (await b.value("Name")) === "Diwali", await b.text());
  await b.fill("Keyword", "guide, price");
  await b.fill("Post", "Diwali hampers");
  await b.fill("Button label", "Send details");
  await b.fill("Follow-up message", "Here are the details");
  await b.fill("Where buyers go", "https://shop.example/a");
  await b.fill("Most DMs per hour", "40");
  await b.fill("Starts", "2026-01-02T10:00");
  await b.fill("Ends", "2026-01-01T10:00");
  await b.click("Save campaign");
  check("an end before the start is refused", await b.sees("The end must be after the start"), await b.text());
  await b.fill("Ends", "2030-01-01T10:00");
  await b.click("Save campaign");
  await b.gone("When a comment");
  let r = await rule("Diwali");
  check("saves everything typed", r?.trigger_keyword === "guide, price" && r.media_id === "post_a" && r.quick_reply_label === "Send details" && r.max_per_hour === 40 && r.match_phrases === true && r.is_active, r);
  check("and the list shows it, with no old error", (await b.sees("on Diwali hampers")) && !(await b.text()).includes("must be after"), await b.text());

  await b.click("Edit", "Diwali");
  check("Edit shows what was saved", (await b.value("Keyword")) === "guide, price" && (await b.value("Starts")) === "2026-01-02T10:00" && (await b.value("Post")) === "Diwali hampers", [await b.value("Keyword"), await b.value("Starts"), await b.value("Post")]);
  await b.fill("When a comment", "is anything");
  check("'is anything' hides the keyword", !(await b.text()).includes("Whole words."));
  await b.fill("Send automatically", false);
  await b.fill("Only one DM per person", false);
  await b.fill("Ends", "");
  await b.click("Save campaign");
  await b.sees("Any comment");
  r = await rule("Diwali");
  check("an edit is saved", r.match_type === "ANY" && !r.auto_send && !r.once_per_user && r.ends_at === null, r);

  await b.click("Edit", "Diwali");
  await b.fill("Name", "Changed my mind");
  await b.click("Cancel");
  check("Cancel keeps the old one", (await b.sees("Diwali")) && !(await b.text()).includes("Changed my mind"));

  await b.click("Turn off", "Diwali");
  await b.sees("Turn on");
  check("Turn off", (await rule("Diwali")).is_active === false);
  await b.nextAnswer("/api/rules/", { fail: "No connection" });
  await b.click("Turn on", "Diwali");
  check("a failed Turn on is shown", await b.sees("No connection"));
  await b.click("Turn on", "Diwali");
  await b.sees("Turn off");
  check("and the error goes once it works", await b.gone("No connection", 1500), await b.text());

  b.confirm = false;
  await b.click("Delete", "Diwali");
  await sleep(300);
  check("Delete asks first, and No keeps it", b.asked.some((q) => q.startsWith("Delete this campaign?")) && Boolean(await rule("Diwali")), b.asked);
  b.confirm = true;
  await b.click("Delete", "Diwali");
  check("Yes deletes it", (await b.sees("No campaigns yet.")) && !(await rule("Diwali")));
});

part("Campaigns: post no longer in the list", async () => {
  await campaign({ name: "Old reel", media_id: "old_reel" });
  await openTab("Campaigns");
  await b.click("Edit", "Old reel");
  check("the form shows its post, not 'All watched posts'", (await b.value("Post")) !== "All watched posts", await b.value("Post"));
  await b.fill("Name", "Old reel 2");
  await b.click("Save campaign");
  await b.gone("When a comment");
  check("and saving keeps it", (await db.query(`SELECT media_id FROM automation_rules`)).rows[0].media_id === "old_reel");
});

part("Campaigns: after an order", async () => {
  const rule = async () => (await db.query(`SELECT order_text, reminder_text, reminder_minutes FROM automation_rules WHERE name = 'Shop'`)).rows[0];
  await openTab("Campaigns");
  await b.click("New campaign");
  check("the wait starts at 60 minutes", (await b.value("Minutes to wait")) === "60", await b.value("Minutes to wait"));
  check("no warning while the website is connected", !(await b.text()).includes("isn't connected yet"));
  await b.fill("Name", "Shop");
  await b.fill("Keyword", "tulsi");
  await b.fill("Thank-you after an order", "Thanks {name}! {items}, {order}");
  await b.fill("Reminder if they", "Hi {name}, you haven't completed your purchase yet.");
  await b.fill("Minutes to wait", "1500");
  await b.click("Save campaign");
  check("a wait past 23 hours is refused in plain words", await b.sees("1 to 1380", 2000) && (await b.sees("must be a whole number")), await b.text());
  await b.fill("Minutes to wait", "5");
  await b.click("Save campaign");
  check("both show in the list", (await b.sees("thank-you after an order")) && (await b.sees("reminder after 5 min")), await b.text());
  check("and are saved", JSON.stringify(await rule()) === JSON.stringify({ order_text: "Thanks {name}! {items}, {order}", reminder_text: "Hi {name}, you haven't completed your purchase yet.", reminder_minutes: 5 }), await rule());
  await b.click("Edit", "Shop");
  check("Edit shows them", (await b.value("Thank-you after")) === "Thanks {name}! {items}, {order}" && (await b.value("Minutes to wait")) === "5");
  await b.fill("Thank-you after an order", "");
  await b.fill("Reminder if they", "");
  await b.fill("Minutes to wait", "");
  await b.click("Save campaign");
  await b.gone("When a comment");
  check("emptying them turns them off", JSON.stringify(await rule()) === JSON.stringify({ order_text: null, reminder_text: null, reminder_minutes: 60 }), await rule());
});

part("Campaigns: conversation", async () => {
  const flowOf = async (name: string) => (await db.query(`SELECT flow, dm_text FROM automation_rules WHERE name = $1`, [name])).rows[0];
  const fresh = async (name: string) => { await b.click("New campaign"); await b.fill("Name", name); await b.fill("Keyword", "link"); };
  await openTab("Campaigns");
  await fresh("No template");
  await b.click("Conversation");
  await b.click("Save campaign");
  check("saving before picking a template asks for one", (await b.sees("Pick a template")) && !(await flowOf("No template")), await b.text());
  await b.click("Link in one tap");
  check("picking one clears the message", await b.gone("Pick a template", 1500));
  check("a button with no link set says so", await b.sees("or this button is left out"));
  await b.fill("Hi {name}!", "My own words");
  await b.click("Plain message");
  await b.sees("First DM");
  await b.click("Conversation");
  check("looking at Plain message and back keeps the conversation", (await b.value("Hi {name}!")) === "My own words", await b.text());
  await b.click("Cancel");

  for (const [title, name] of [["Link in one tap", "T1"], ["Price list with options", "T2"], ["Product carousel", "T3"]] as const) {
    await fresh(name);
    await b.fill("Where buyers go", "https://shop.example/a");
    await b.click("Conversation");
    await b.click(title);
    await b.click("Save campaign");
    check(`the "${title}" template saves as it is`, (await b.gone("When a comment")) && Boolean((await flowOf(name))?.flow), (await b.text()).slice(0, 600));
  }

  await fresh("Built by hand");
  await b.fill("Where buyers go", "https://shop.example/a");
  await b.click("Conversation");
  await b.click("Link in one tap");
  check("the first step can only be one message", !(await b.canClick("Pause", "Step 1")));
  await b.fill("What the button does", "Sends another step");
  await b.fill("Button label", "Show me");
  check("a button to a step makes the step", (await b.js<number>(`document.querySelectorAll('[role="group"]').length`)) === 2);
  await b.click("Save campaign");
  check("an empty step is refused in plain words", await b.sees("is empty"), (await b.text()).slice(0, 600));
  await b.fill("Hi {name}!", "Second step", "Step 2");
  await b.click("Pause", "Step 2");
  await b.fill("Wait", "99", "Step 2");
  check("a pause stays within 30 seconds", (await b.value("Wait", "Step 2")) === "30", await b.value("Wait", "Step 2"));
  await b.click("Cards", "Step 2");
  await b.fill("Small hamper", "Card A", "Step 2");
  await b.click("Add a card", "Step 2");
  await b.click("Remove card", "Step 2");
  await b.fill("Small hamper", "Card B", "Step 2");
  await b.click("Picture", "Step 2");
  await b.click("Save campaign");
  check("a picture without a link is refused", await b.sees("picture is empty"), (await b.text()).slice(0, 400));
  await b.fill("https://… link to a .jpg", "https://shop.example/a.jpg", "Step 2");
  await b.click("Show me", "Tap the buttons here");
  check("the phone preview walks to the next step", await b.sees("typing… 30s"), await b.text());
  await b.click("Save campaign");
  await b.gone("When a comment");
  let f = (await flowOf("Built by hand"))?.flow;
  check("saves every kind of message", f?.steps[1].blocks.map((x: any) => x.type).join() === "text,pause,cards,image", f);

  await b.click("Edit", "Built by hand");
  await b.click("Move down", "Step 2");
  await b.click("Remove", "Step 2");
  await b.fill("Quick replies", true, "Step 1");
  await b.click("Add a quick reply", "Step 1");
  await b.fill("Reply label", "Yes", "Step 1");
  await b.click("Add a step");
  await b.click("Save campaign");
  check("an empty new step is explained", await b.sees("is empty"), (await b.text()).slice(0, 500));
  await b.click("Delete this step", "Step 3");
  await b.click("Save campaign");
  await b.gone("When a comment");
  f = (await flowOf("Built by hand"))?.flow;
  check("quick replies, moving and removing are saved", f?.steps.length === 2 && f.steps[0].blocks[0].quick_replies?.[0]?.title === "Yes" && f.steps[1].blocks.length === 3, JSON.stringify(f));

  await b.click("Edit", "Built by hand");
  await b.click("Delete this step", "Step 2");
  check("deleting a step removes the replies that led to it", (await b.js<number>(`[...document.querySelectorAll("input")].filter((e) => e.placeholder === "Reply label").length`)) === 0);
  await b.fill("Buttons", true, "Step 1");
  for (let i = 0; i < 3; i += 1) await b.click("Add a button", "Step 1");
  check("three buttons is the most", !(await b.canClick("Add a button", "Step 1")));
  await b.click("Remove button", "Step 1");
  await b.click("Remove button", "Step 1");
  await b.fill("Button label", "Our site", "Step 1");
  await b.fill("What the button does", "Opens another website", "Step 1");
  await b.fill("https://…", "https://other.example/", "Step 1");
  await b.click("Save campaign");
  await b.gone("When a comment");
  f = (await flowOf("Built by hand"))?.flow;
  check("a button to another website is saved", f?.steps.length === 1 && f.steps[0].blocks[0].buttons?.[0]?.url === "https://other.example/", JSON.stringify(f));
});

part("Overview", async () => {
  await campaign({ name: "Link" });
  await comment("link", "one");
  await drain();
  await openTab("Overview");
  check("counts comments and DMs", await b.until(`/Comments\\s+1/.test(document.body.innerText) && /DMs sent\\s+1/.test(document.body.innerText)`), await b.text());
  check("lists the campaign", await b.sees("Link"));
  await db.query(`UPDATE funnel_events SET created_at = NOW() - INTERVAL '3 days'`);
  await db.query(`UPDATE comments SET created_at = NOW() - INTERVAL '3 days'`);
  const pickDays = (d: string) => b.fill("Period", d);
  await pickDays("Last 24 hours");
  check("the last 24 hours leaves older ones out", await b.sees("No campaign activity in this period."), await b.text());
  await b.nextAnswer("days=30", { late: 900 });
  await pickDays("Last 30 days");
  await sleep(50);
  await pickDays("Last 24 hours");
  await sleep(1500);
  check("a late answer doesn't replace the newer one", (await b.text()).includes("No campaign activity"), await b.text());
  await db.query(`UPDATE tenants SET token_status = 'EXPIRED' WHERE ig_account_id = $1`, [IG]);
  try {
    await openTab("Overview");
    await b.sees("Instagram is disconnected");
    await b.click("Open Settings");
    check("a lost connection leads to Settings", (await b.sees("Reconnect Instagram")) && (await b.sees("(expired)")), await b.text());
  } finally { await db.query(`UPDATE tenants SET token_status = 'ACTIVE' WHERE ig_account_id = $1`, [IG]); }
});

part("Posts", async () => {
  await stub("/__media", { media: [{ id: "m1", caption: "First post", media_type: "IMAGE", timestamp: new Date().toISOString() }, { id: "m2", media_type: "VIDEO" }] });
  await openTab("Posts");
  check("reads the posts from Instagram, with or without a caption", (await b.sees("First post")) && (await b.sees("(no caption)")), await b.text());
  const watched = async () => (await db.query(`SELECT is_selected FROM tracked_media WHERE media_id = 'm1'`)).rows[0].is_selected;
  await b.click("Watch", "First post");
  await b.sees("Watching");
  check("Watch is saved", (await watched()) === true);
  await b.nextAnswer("/api/admin/media/", { fail: "No connection" });
  await b.click("Watching", "First post");
  check("a failure is shown and nothing changes", (await b.sees("No connection")) && (await watched()) === true);
  await b.click("Watching", "First post");
  await sleep(500);
  check("the next click works and clears the error", (await watched()) === false && (await b.gone("No connection", 1500)), await b.text());
  await b.click("Refresh from Instagram");
  check("Refresh keeps the list", await b.sees("First post"));
});

part("Settings", async () => {
  await openTab("Settings");
  check("shows the account", await b.sees("Connected as @"));
  await b.sees("DMs per minute");
  await b.fill("DMs per minute", "5");
  await b.fill("DMs to comments per hour", "900");
  await b.click("Save settings");
  check("a limit above Instagram's is refused", (await b.sees("750")) && !(await b.sees("Saved", 500)), await b.text());
  await b.fill("DMs to comments per hour", "120");
  await b.fill("Pause all sending", true);
  await b.click("Save settings");
  check("a good value is saved, and says so", await b.sees("Saved"), (await b.text()).slice(-900));
  await openTab("Settings");
  await b.sees("DMs per minute");
  check("and is still there after opening the page again", (await b.value("DMs per minute")) === "5" && (await b.value("DMs to comments per hour")) === "120" && (await b.value("Pause all sending")) === "true");
  await b.fill("Pause all sending", false);
  await b.click("Save settings");
  await b.sees("Saved");
  await b.fill("DMs per minute", "6");
  check("a new change takes 'Saved' away", await b.gone("Saved", 1500));
});

part("Clients", async () => {
  await db.query(`TRUNCATE clients, client_setup_steps, client_login_codes, client_sessions, rate_limits, email_outbox CASCADE`);
  await openTab("Clients");
  check("an empty list says so", await b.sees("No start requests yet."));
  await b.goto("/start");
  await b.fill("Your name", "Asha");
  await b.fill("Business name", "Asha Hampers");
  await b.fill("Instagram handle", "@asha.hampers");
  await b.fill("What you sell", "gift hampers");
  await b.fill("Where should buyers go", "not a link");
  await b.fill("Email", "asha@example.com");
  await b.click("Send request");
  check("a wrong link is explained and the form keeps its words", (await b.until(`document.querySelector(".text-red-700")`)) && (await b.value("Business name")) === "Asha Hampers", await b.text());
  await b.fill("Where should buyers go", "https://asha.example/");
  await b.clickTwice("Send request");
  check("the request is sent", await b.sees("Thanks, we have your request."), await b.text());
  check("once, even with a double click", (await db.query(`SELECT 1 FROM clients`)).rowCount === 1);

  await openTab("Clients");
  await b.click("Open", "Asha Hampers");
  await b.fill("Client status", "Onboarding");
  await b.fill("Monthly price", "749.50");
  await b.fill("Next bill date", "2027-01-15");
  await b.fill("Price note", "Free until 15 January");
  await b.fill("Instagram account it runs on", "@");
  await b.click("Save client");
  check("Save client says it is saved", await b.sees("Saved"), await b.text());
  const c = (await db.query(`SELECT *, next_bill_on::text AS bill FROM clients`)).rows[0];
  check("and keeps every field", c.status === "ONBOARDING" && Number(c.monthly_price_paise) === 74950 && c.bill === "2027-01-15" && c.tenant_id, c);
  await b.fill("Monthly price", "-5");
  await b.click("Save client");
  check("a wrong price is explained, without 'Saved'", (await b.until(`[...document.querySelectorAll("p")].some((p) => p.className.includes("rose-800"))`)) && (await b.gone("Saved", 1500)), await b.text());
  await b.fill("Status of step 1", "Done");
  await b.fill("Note the client sees", "Signed, thanks", "1. Agreement and plan");
  await b.click("Save", "1. Agreement and plan");
  await b.sees("1/7 steps");
  check("a step is saved", (await db.query(`SELECT status, note FROM client_setup_steps WHERE step = 1`)).rows[0].note === "Signed, thanks", await b.text());

  // What that client sees.
  await db.query(`DELETE FROM email_outbox`);
  await b.goto("/account/sign-in");
  await b.fill("Email", "asha@example.com");
  await b.click("Email me a code");
  await b.sees("6-digit code");
  await b.fill("Code", "000000");
  await b.click("Sign in");
  check("a wrong code is explained", await b.until(`document.querySelector(".text-red-700")`), await b.text());
  await b.click("Use another email");
  check("starting again clears the old error", !(await b.js(`Boolean(document.querySelector(".text-red-700"))`)));
  await b.click("Email me a code");
  await b.sees("6-digit code");
  check("and the old code", (await b.value("Code")) === "", await b.value("Code"));
  const code = /code is (\d{6})/.exec((await db.query(`SELECT body FROM email_outbox WHERE subject LIKE '%code%' ORDER BY created_at DESC LIMIT 1`)).rows[0].body)![1]!;
  await b.fill("Code", code);
  await b.click("Sign in");
  check("the right code opens the account", (await b.sees("Hi Asha", 20_000)) && (await b.sees("1 of 7 done")) && (await b.sees("Free until 15 January")), await b.text());
  await b.click("Sign out");
  await b.until(`!document.body.innerText.includes("Hi Asha")`);
  await b.goto("/account");
  check("Sign out closes it", await b.sees("Email me a code"), await b.text());
});

part("Shop", async () => {
  const product = async () => (await db.query(`SELECT * FROM products ORDER BY created_at DESC LIMIT 1`)).rows[0];
  const lastOrder = async () => (await db.query(`SELECT * FROM orders ORDER BY created_at DESC LIMIT 1`)).rows[0];
  await openTab("Products");
  check("an empty list says so", await b.sees("No products yet."));
  await b.click("Add product");
  await b.fill("Title", "Diwali Hamper");
  await b.click("Save");
  check("no price: explained, and the form stays", (await b.until(`[...document.querySelectorAll("p")].some((p) => p.className.includes("rose-800"))`)) && (await b.value("Title")) === "Diwali Hamper", await b.text());
  await b.fill("Price", "499");
  await b.fill("Original price", "999");
  await b.fill("How buyers get it", "I'll contact them");
  await b.fill("Note after payment", "Delivery in 3 days");
  await b.click("Save");
  check("a product is saved", (await b.sees("₹499")) && (await product()).slug === "diwali-hamper", await b.text());
  await b.click("Edit", "Diwali Hamper");
  await b.fill("Price", "599");
  await b.click("Save");
  check("an edit is saved", await b.sees("₹599"));
  await b.nextAnswer("/api/admin/products/", { fail: "No connection" });
  await b.click("Remove", "Diwali Hamper");
  check("a failed Remove is shown", await b.sees("No connection"));

  await b.click("Campaigns");
  await b.click("New campaign");
  await b.fill("Name", "Hampers");
  await b.fill("Keyword", "link");
  await b.fill("Product to link", "Diwali Hamper");
  await b.click("Save campaign");
  await b.gone("When a comment");
  check("a campaign can carry a product", (await db.query(`SELECT product_id FROM automation_rules`)).rows[0]?.product_id === (await product()).id);

  await b.goto("/shop");
  await b.click("Diwali Hamper");
  await b.click("Buy now");
  await b.sees("Full name");
  await b.fill("Full name", "Asha Rao");
  await b.fill("Email", "asha@example.com");
  await b.fill("Mobile number", "1234567890");
  await b.click("Pay ₹599");
  check("a wrong phone number is explained", await b.until(`document.querySelector(".text-rose-600")`), await b.text());
  await b.fill("Mobile number", "98765 43210");
  await b.clickTwice("Pay ₹599");
  await b.sees("Test mode");
  check("a double click makes one order", (await db.query(`SELECT 1 FROM orders`)).rowCount === 1);
  await b.click("Fail (test)");
  check("a failed payment offers another try", (await b.sees("didn't go through", 20_000)) && (await lastOrder()).status === "FAILED", await b.text());
  await b.click("Try again");
  await b.fill("Full name", "Asha Rao");
  await b.fill("Email", "asha@example.com");
  await b.fill("Mobile number", "9876543210");
  await b.click("Pay ₹599");
  await b.click("Pay (test)");
  check("a paid one thanks them", (await b.sees("Thank you, Asha", 20_000)) && (await b.sees("Delivery in 3 days")) && (await lastOrder()).status === "PAID", await b.text());

  await openTab("Orders");
  check("Orders opens on paid ones", (await b.sees("Asha Rao")) && (await b.sees("Direct visit")), await b.text());
  await b.nextAnswer("/api/admin/orders", { late: 900 });
  await b.click("All");
  await b.click("Not finished");
  await sleep(1500);
  check("a late answer doesn't replace the newer list", (await b.text()).includes("No orders here yet."), await b.text());
  await b.click("Failed");
  check("Failed shows the failed one", await b.sees("Asha Rao"));

  await b.click("Products");
  await b.nextAnswer("/api/admin/products/", { fail: "No connection" });
  await b.click("Remove", "Diwali Hamper");
  await b.sees("No connection");
  await b.click("Remove", "Diwali Hamper");
  check("Remove hides a product that was sold", await b.sees("(hidden)"), await b.text());
  check("and the old error goes", await b.gone("No connection", 1500));

  // The payment company's window doesn't load the first time (its script is blocked), then it does.
  await db.query(`UPDATE products SET is_active = TRUE`);
  await b.goto("/checkout/diwali-hamper");
  await b.js(`(() => {
    const real = window.fetch;
    window.fetch = async (u, i) => String(u).endsWith("/api/checkout")
      ? new Response(JSON.stringify({ ok: true, public_id: "x", access_key: "y", order_url: "/shop", client: { gateway: "razorpay", key: "k", order_id: "o", amount: 1, currency: "INR", name: "n", description: "d", prefill: {} } }))
      : real(u, i);
  })()`);
  await b.cdp("Network.setBlockedURLs", { urls: ["*checkout.razorpay.com*"] });
  await b.fill("Full name", "Asha Rao");
  await b.fill("Email", "asha@example.com");
  await b.fill("Mobile number", "9876543210");
  await b.click("Pay ₹599");
  check("a payment window that can't load is explained", await b.sees("The payment window couldn't load"), await b.text());
  await b.click("Pay ₹599");
  await sleep(500);
  check("the second try says the same, not a computer error", (await b.sees("The payment window couldn't load")) && !(await b.text()).includes("constructor"), await b.text());
  await b.cdp("Network.setBlockedURLs", { urls: [] });
});

part("Admin sign-in", async () => {
  await db.query(`DELETE FROM rate_limits WHERE key LIKE 'admin-login:%'`);
  await b.goto("/admin#queue");
  await b.sees("Sending queue");
  await b.cdp("Network.clearBrowserCookies");
  await b.click("Refresh");
  check("a sign-in that ran out goes to the login page", await b.sees("Password", 20_000), await b.text());
  await b.fill("Password", "nope");
  await b.click("Sign in");
  check("a wrong password is explained", await b.until(`document.querySelector('[role="alert"]')?.innerText.length > 3`), await b.text());
  await b.fill("Password", process.env.ADMIN_PASSWORD ?? "admin_pw");
  await b.click("Sign in");
  check("the right one opens the tab they were on", await b.sees("Sending queue", 20_000), await b.text());
  await b.click("Sign out");
  check("Sign out goes to the login page", await b.sees("Password", 20_000));
  await b.goto("/admin");
  check("and the admin stays closed", (await b.sees("Password", 20_000)) && !(await b.text()).includes("Sign out"));
  await b.signIn();
});

/** The shop's pages only exist while the store is on (STORE_ENABLED=1 for the app and this script). */
const storeOn = process.env.STORE_ENABLED === "1";

async function main() {
  await db.connect();
  b = await Browser.open();
  try {
    await b.signIn();
    for (const [name, run] of parts) {
      if (only && !only.some((o) => name.toLowerCase() === o || name.toLowerCase().startsWith(`${o}:`))) continue;
      if ((name === "Shop") !== storeOn) continue;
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
