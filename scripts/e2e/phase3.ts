/**
 * Instagram-first checks: DM links to a website or WhatsApp, the store switched off, the public
 * client site, start requests, email-code sign-in, the setup tracker and the admin Clients tab.
 * Run with the store off and ALLOW_LOG_MAIL=1: npx tsx scripts/e2e/phase3.ts
 */
import { admin, APP, check, commentEvent, db, drain, report, resetDb, sentMessages, webhook } from "./lib";

let ipCounter = 0;
/** A fresh caller address for each request group, so one test's rate limit doesn't hit another. */
const freshIp = () => `10.0.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${APP}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": freshIp(), ...headers },
    body: JSON.stringify(body),
    redirect: "manual",
  });
  const json = (await res.json().catch(() => null)) as any;
  return { status: res.status, json, headers: res.headers };
}

async function latestCode(to: string): Promise<string | null> {
  const r = await db.query(`SELECT body FROM email_outbox WHERE to_email = $1 AND subject LIKE '%sign-in code%' ORDER BY created_at DESC LIMIT 1`, [to]);
  const m = /\b(\d{6})\b/.exec(r.rows[0]?.body ?? "");
  return m?.[1] ?? null;
}

/** Page text without the empty markers React puts between joined text pieces. */
async function pageText(path: string, cookie: string) {
  const r = await fetch(`${APP}${path}`, { headers: { Cookie: cookie }, redirect: "manual" });
  return { status: r.status, html: (await r.text()).replace(/<!-- -->/g, "") };
}

/** Drain until a DM for this comment shows up at the stand-in (the worker paces sends). */
async function dmFor(commentId: string): Promise<string> {
  for (let i = 0; i < 10; i += 1) {
    await drain();
    const s = (await sentMessages()).find((m) => m.kind === "message" && m.body?.recipient?.comment_id === commentId);
    if (s) return s.body?.message?.text ?? "";
    await new Promise((r) => setTimeout(r, 500));
  }
  return "";
}

async function main() {
  await db.connect();
  await resetDb();
  await db.query(`TRUNCATE clients, client_setup_steps, client_login_codes, client_sessions, rate_limits, email_outbox CASCADE`);

  console.log("Database lock");
  const unlocked = await db.query(
    `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity ORDER BY 1`
  );
  check("every table has row level security on", unlocked.rowCount === 0, unlocked.rows.map((r) => r.relname));

  console.log("Store is off");
  for (const path of ["/shop", "/p/anything", "/checkout/anything", "/order/abc"]) {
    const r = await fetch(`${APP}${path}`, { redirect: "manual" });
    check(`${path} answers 404`, r.status === 404, r.status);
  }
  const apiStore = await admin(`/api/admin/products`);
  check("store admin API answers 404", apiStore.status === 404, apiStore.status);
  const adminPage = await admin(`/admin`);
  check("admin page loads", adminPage.status === 200, adminPage.status);

  console.log("Campaign that sends buyers to a website");
  const bad = await admin(`/api/rules`, {
    method: "POST",
    body: JSON.stringify({ name: "Bad", match_type: "ANY", dm_text: "x", destination_url: "http://plain.example" }),
  });
  check("a plain http link is refused", bad.status === 400, bad.json);
  const bad2 = await admin(`/api/rules`, {
    method: "POST",
    body: JSON.stringify({ name: "Bad", match_type: "ANY", dm_text: "x", destination_url: "javascript:alert(1)" }),
  });
  check("a script link is refused", bad2.status === 400, bad2.json);
  const web = await admin(`/api/rules`, {
    method: "POST",
    body: JSON.stringify({
      name: "Hampers",
      media_id: "post_web",
      trigger_keyword: "hamper",
      match_type: "CONTAINS",
      dm_text: "Hi {name}! Our hampers are here: {link}",
      destination_url: "https://hampers.example/diwali",
      auto_send: true,
      public_reply_variants: [],
    }),
  });
  check("campaign with a website saved", web.status === 201 && web.json?.rule?.destination_url === "https://hampers.example/diwali", web.json);

  await webhook(commentEvent("w1", "Hamper price?", { id: "uw1", username: "riya" }, "post_web"));
  const text = await dmFor("w1");
  check("comment got a DM", Boolean(text), text);
  const link = /https?:\/\/\S+\/l\/[A-Za-z0-9_-]+/.exec(text)?.[0];
  check("DM has a tracked link", Boolean(link), text);
  if (link) {
    const go = await fetch(link, { redirect: "manual" });
    check("link opens the website", go.status >= 300 && go.status < 400 && go.headers.get("location") === "https://hampers.example/diwali", {
      status: go.status,
      location: go.headers.get("location"),
    });
    const clicks = await db.query(`SELECT click_count FROM tracked_links WHERE destination_url = 'https://hampers.example/diwali'`);
    check("click is counted", Number(clicks.rows[0]?.click_count) >= 1, clicks.rows);
  }

  console.log("Campaign that sends buyers to WhatsApp");
  const wa = await admin(`/api/rules`, {
    method: "POST",
    body: JSON.stringify({
      name: "WhatsApp",
      media_id: "post_wa",
      match_type: "ANY",
      dm_text: "Hi {name}, chat with us: {link}",
      destination_url: "+91 98765 43210",
      auto_send: true,
      public_reply_variants: [],
    }),
  });
  check("a phone number becomes a WhatsApp link", wa.json?.rule?.destination_url === "https://wa.me/919876543210", wa.json);
  const waId = wa.json?.rule?.id as string;
  await webhook(commentEvent("w2", "interested", { id: "uw2", username: "dev" }, "post_wa"));
  const waText = await dmFor("w2");
  const waLink = /https?:\/\/\S+\/l\/[A-Za-z0-9_-]+/.exec(waText)?.[0];
  if (waLink) {
    const go = await fetch(waLink, { redirect: "manual" });
    check("link opens WhatsApp", go.headers.get("location") === "https://wa.me/919876543210", go.headers.get("location"));
  } else {
    check("WhatsApp DM has a tracked link", false, waText);
  }
  const edit = await admin(`/api/rules/${waId}`, { method: "PATCH", body: JSON.stringify({ destination_url: "https://x.example/new" }) });
  check("destination can be changed", edit.json?.rule?.destination_url === "https://x.example/new", edit.json);

  console.log("Campaign with no destination");
  await admin(`/api/rules`, {
    method: "POST",
    body: JSON.stringify({ name: "Plain", media_id: "post_plain", match_type: "ANY", dm_text: "Thanks {name}!", auto_send: true, public_reply_variants: [] }),
  });
  await webhook(commentEvent("w3", "nice", { id: "uw3", username: "kai" }, "post_plain"));
  const plain = await dmFor("w3");
  check("DM goes out without a link", plain.includes("Thanks") && !plain.includes("/l/"), plain);

  console.log("Bad stored link is not followed");
  await db.query(`UPDATE tracked_links SET destination_url = 'javascript:alert(1)' WHERE destination_url = 'https://hampers.example/diwali'`);
  if (link) {
    const go = await fetch(link, { redirect: "manual" });
    const loc = go.headers.get("location") ?? "";
    check("unsafe stored link goes home instead", !loc.startsWith("javascript"), loc);
  }

  console.log("Public pages");
  const home = await fetch(`${APP}/`);
  const homeHtml = await home.text();
  check("public page loads", home.status === 200 && homeHtml.includes("Ask to get started"), home.status);
  check("public page shows the 7 steps", homeHtml.includes("Accept the app invite") && homeHtml.includes("Go live"));
  const start = await fetch(`${APP}/start`);
  check("start form loads", start.status === 200, start.status);
  const acct = await fetch(`${APP}/account`, { redirect: "manual" });
  check("account page needs sign-in", acct.status >= 300 && acct.status < 400 && /sign-in/.test(acct.headers.get("location") ?? ""), acct.status);

  console.log("Start request");
  const form = {
    business_name: "Hamper House",
    contact_name: "Asha",
    email: "Asha@Example.com",
    phone: "+91 98765 43210",
    instagram_handle: "@hamperhouse",
    sells: "Gift hampers",
    busiest_post_comments: 500,
    destination: "https://hamperhouse.example",
  };
  const s1 = await post(`/api/client/start`, form);
  check("start request accepted", s1.status === 200 && s1.json?.ok === true, s1.json);
  const row = (await db.query(`SELECT * FROM clients WHERE email = 'asha@example.com'`)).rows[0];
  check("client saved with lowercase email and handle without @", row?.instagram_handle === "hamperhouse" && row?.status === "REQUESTED", row);
  const steps = (await db.query(`SELECT step, status FROM client_setup_steps WHERE client_id = $1 ORDER BY step`, [row?.id])).rows;
  check("7 setup steps created, step 1 waiting on us", steps.length === 7 && steps[0].status === "WAITING_ON_US", steps);
  await new Promise((r) => setTimeout(r, 500));
  const confirmRow = await db.query(`SELECT subject, body FROM email_outbox WHERE to_email = 'asha@example.com' ORDER BY created_at DESC LIMIT 1`);
  check(
    "requester gets a confirmation with the sign-in link",
    confirmRow.rows[0]?.subject === "We got your INSTAAUTO request" && /\/account\/sign-in/.test(confirmRow.rows[0]?.body ?? ""),
    confirmRow.rows[0]?.subject
  );
  const s2 = await post(`/api/client/start`, form);
  check("same email again gives the same answer", s2.status === 200 && s2.json?.ok === true, s2.json);
  const count = (await db.query(`SELECT COUNT(*)::int AS n FROM clients`)).rows[0].n;
  check("no duplicate client", count === 1, count);
  const badHandle = await post(`/api/client/start`, { ...form, email: "b@example.com", instagram_handle: "bad handle!" });
  check("bad handle refused", badHandle.status === 400, badHandle.json);
  const badDest = await post(`/api/client/start`, { ...form, email: "c@example.com", destination: "ftp://x" });
  check("bad destination refused", badDest.status === 400, badDest.json);
  const bot = await post(`/api/client/start`, { ...form, email: "bot@example.com", website_check: "filled" });
  const botRow = (await db.query(`SELECT 1 FROM clients WHERE email = 'bot@example.com'`)).rowCount;
  check("bot form answered ok but not saved", bot.json?.ok === true && botRow === 0, botRow);
  const sameIp = { "X-Forwarded-For": "203.0.113.9" };
  let last = 0;
  for (let i = 0; i < 6; i += 1) last = (await post(`/api/client/start`, { ...form, email: `r${i}@example.com` }, sameIp)).status;
  check("sixth start request in an hour from one address is refused", last === 429, last);
  const spoof = await post(`/api/client/start`, { ...form, email: "spoof@example.com" }, { "X-Forwarded-For": "1.2.3.4, 203.0.113.9" });
  check("faking an address in front doesn't get around the limit", spoof.status === 429, spoof.status);

  console.log("Sign-up credited to the DM that brought it");
  const own = await admin(`/api/rules`, {
    method: "POST",
    body: JSON.stringify({
      name: "Own funnel",
      media_id: "post_own",
      trigger_keyword: "auto",
      match_type: "CONTAINS",
      dm_text: "Hi {name}, here's how INSTAAUTO works: {link}",
      destination_url: `${APP}/start`.replace("http://", "https://"),
      auto_send: true,
      public_reply_variants: [],
    }),
  });
  check("campaign to our own page saved", own.status === 201, own.json);
  await webhook(commentEvent("w9", "auto please", { id: "uw9", username: "meera" }, "post_own"));
  const ownText = await dmFor("w9");
  const ownLink = /https?:\/\/\S+\/l\/[A-Za-z0-9_-]+/.exec(ownText)?.[0];
  const click = ownLink ? await fetch(ownLink, { redirect: "manual" }) : null;
  const linkCookie = (click?.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  check("link leaves its cookie", /^ia_link=/.test(linkCookie), linkCookie);
  const lead = await post(`/api/client/start`, { ...form, email: "meera@example.com", instagram_handle: "meera_makes" }, { Cookie: linkCookie });
  check("sign-up from the DM accepted", lead.json?.ok === true, lead.json);
  const leadRow = (await db.query(`SELECT source_link_token FROM clients WHERE email = 'meera@example.com'`)).rows[0];
  check("sign-up remembers the DM link", Boolean(leadRow?.source_link_token) && linkCookie.endsWith(leadRow.source_link_token), leadRow);
  const forged = await post(`/api/client/start`, { ...form, email: "forged@example.com" }, { Cookie: "ia_link=notARealToken123" });
  const forgedRow = (await db.query(`SELECT source_link_token FROM clients WHERE email = 'forged@example.com'`)).rows[0];
  check("a made-up link is not credited", forged.json?.ok === true && forgedRow && !forgedRow.source_link_token, forgedRow);
  const funnel = await admin(`/api/admin/funnel?days=1`);
  check("funnel counts 1 sign-up", funnel.json?.totals?.LEAD === 1, funnel.json?.totals);
  const ownCampaign = (funnel.json?.campaigns ?? []).find((c: any) => c.name === "Own funnel");
  check("sign-up credited to the campaign", ownCampaign?.LEAD === 1 && ownCampaign?.LINK_CLICK === 1, ownCampaign);
  const listed = await admin(`/api/admin/clients`);
  const meera = listed.json?.clients?.find((x: any) => x.email === "meera@example.com");
  check("admin sees where the sign-up came from", meera?.source?.username === "meera" && meera?.source?.rule_name === "Own funnel", meera?.source);
  check("admin list doesn't expose the link token", !JSON.stringify(listed.json).includes(leadRow?.source_link_token ?? "zzz"));

  console.log("Sign-in by email code");
  const unknown = await post(`/api/client/code`, { email: "nobody@example.com" });
  check("unknown email gets the same answer", unknown.status === 200 && unknown.json?.ok === true, unknown.json);
  const noneSent = (await db.query(`SELECT 1 FROM email_outbox WHERE to_email = 'nobody@example.com'`)).rowCount;
  check("no code is mailed to an unknown email", noneSent === 0, noneSent);
  const c1 = await post(`/api/client/code`, { email: "asha@example.com" });
  const code1 = await latestCode("asha@example.com");
  check("code mailed", c1.json?.ok === true && Boolean(code1), code1);
  const wrong = await post(`/api/client/verify`, { email: "asha@example.com", code: code1 === "000000" ? "111111" : "000000" });
  check("wrong code refused", wrong.status === 400, wrong.json);
  const right = await post(`/api/client/verify`, { email: "asha@example.com", code: code1 });
  const cookie = right.headers.get("set-cookie") ?? "";
  check("right code signs in", right.status === 200 && /ia_client=/.test(cookie) && /HttpOnly/i.test(cookie), { status: right.status, cookie });
  const reuse = await post(`/api/client/verify`, { email: "asha@example.com", code: code1 });
  check("a used code can't be used again", reuse.status === 400, reuse.json);
  const stored = (await db.query(`SELECT code_hash FROM client_login_codes ORDER BY created_at DESC LIMIT 1`)).rows[0]?.code_hash;
  check("the code is stored as a hash", stored && stored !== code1 && stored.length >= 32, stored);
  const sess = cookie.split(";")[0] ?? "";
  const sessRow = (await db.query(`SELECT token_hash FROM client_sessions LIMIT 1`)).rows[0]?.token_hash;
  check("the session is stored as a hash", sessRow && !sess.includes(sessRow), sessRow);

  console.log("Setup tracker");
  const page = await pageText(`/account`, sess);
  const html = page.html;
  check("signed-in client sees their tracker", page.status === 200 && html.includes("Hamper House") && html.includes("Accept the app invite"), page.status);
  check("tracker shows step 1 waiting on us", html.includes("Waiting on INSTAAUTO"));
  const fake = await fetch(`${APP}/account`, { headers: { Cookie: "ia_client=forged" }, redirect: "manual" });
  check("a made-up session is sent to sign-in", fake.status >= 300 && fake.status < 400, fake.status);

  console.log("Admin moves the tracker");
  const list = await admin(`/api/admin/clients`);
  const c = list.json?.clients?.find((x: any) => x.email === "asha@example.com");
  check("admin sees the client with 7 steps", c?.business_name === "Hamper House" && c?.steps?.length === 7, list.json);
  const noAuth = await fetch(`${APP}/api/admin/clients`);
  check("client list needs the admin password", noAuth.status === 401, noAuth.status);
  const st = await admin(`/api/admin/clients/${c.id}/steps/1`, {
    method: "PATCH",
    body: JSON.stringify({ status: "DONE", note: "Signed on 15 Dec" }),
  });
  const st2 = await admin(`/api/admin/clients/${c.id}/steps/2`, {
    method: "PATCH",
    body: JSON.stringify({ status: "WAITING_ON_CLIENT", note: "Switch to a creator account", due_on: "2026-12-20" }),
  });
  check("steps can be moved", st.json?.step?.status === "DONE" && st2.json?.step?.due_on === "2026-12-20", [st.json, st2.json]);
  // The admin page sends back the date it was given, so a saved date has to save again unchanged.
  const st2Again = await admin(`/api/admin/clients/${c.id}/steps/2`, {
    method: "PATCH",
    body: JSON.stringify({ status: "WAITING_ON_CLIENT", note: "Switch to a creator account", due_on: st2.json?.step?.due_on }),
  });
  check("a step with a date can be saved again", st2Again.status === 200 && st2Again.json?.step?.due_on === "2026-12-20", st2Again.json);
  const badStep = await admin(`/api/admin/clients/${c.id}/steps/9`, { method: "PATCH", body: JSON.stringify({ status: "DONE" }) });
  check("unknown step refused", badStep.status === 400, badStep.json);
  const badStatus = await admin(`/api/admin/clients/${c.id}/steps/3`, { method: "PATCH", body: JSON.stringify({ status: "MAYBE" }) });
  check("unknown step status refused", badStatus.status === 400, badStatus.json);
  const moved = (await db.query(`SELECT status FROM clients WHERE id = $1`, [c.id])).rows[0]?.status;
  check("moving a step starts onboarding", moved === "ONBOARDING", moved);
  const price = await admin(`/api/admin/clients/${c.id}`, {
    method: "PATCH",
    body: JSON.stringify({ price_note: "Free pilot until 15 January", monthly_price_paise: 0, next_bill_on: "2027-01-15" }),
  });
  check("price can be set", price.json?.client?.price_note === "Free pilot until 15 January", price.json);
  const priceAgain = await admin(`/api/admin/clients/${c.id}`, {
    method: "PATCH",
    body: JSON.stringify({ next_bill_on: price.json?.client?.next_bill_on }),
  });
  check("a client with a bill date can be saved again", priceAgain.status === 200 && priceAgain.json?.client?.next_bill_on === "2027-01-15", priceAgain.json);
  const page2 = (await pageText(`/account`, sess)).html;
  check("client sees the new step, note and price", page2.includes("Switch to a creator account") && page2.includes("Free pilot until 15 January"), page2.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 1500));
  check("client sees 1 of 7 done", /1 of 7/.test(page2));
  check("a free pilot reads as free, not as 0 rupees", page2.includes("Free for now") && !page2.includes("₹0"));

  console.log("Code limits");
  for (let i = 0; i < 3; i += 1) await post(`/api/client/code`, { email: "asha@example.com" });
  const codes = (await db.query(
    `SELECT COUNT(*)::int AS n FROM client_login_codes l JOIN clients c ON c.id = l.client_id
     WHERE c.email = 'asha@example.com' AND l.created_at > NOW() - INTERVAL '15 minutes'`
  )).rows[0].n;
  check("at most 3 codes in 15 minutes", codes <= 3, codes);
  const latest = await latestCode("asha@example.com");
  for (let i = 0; i < 5; i += 1) await post(`/api/client/verify`, { email: "asha@example.com", code: latest === "000000" ? "111111" : "000000" });
  const after = await post(`/api/client/verify`, { email: "asha@example.com", code: latest });
  check("after 5 wrong tries even the right code is refused", after.status === 400, after.json);

  console.log("Sign out");
  const out = await fetch(`${APP}/api/client/sign-out`, { method: "POST", headers: { Cookie: sess }, redirect: "manual" });
  check("sign out sends to sign-in", out.status === 303, out.status);
  const gone = await fetch(`${APP}/account`, { headers: { Cookie: sess }, redirect: "manual" });
  check("old session no longer works", gone.status >= 300 && gone.status < 400, gone.status);

  await db.end();
  const health = await admin(`/api/admin/health`);
  const hText = JSON.stringify(health.json?.warnings ?? []);
  check("health says plainly when emails are only saved, not sent", /Emails are not being sent/.test(hText), hText);
  check("health says when no owner address is set", /OWNER_EMAIL is not set/.test(hText), hText);

  process.exit(report() ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  process.exit(1);
});
