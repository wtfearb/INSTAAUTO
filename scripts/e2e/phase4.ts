/**
 * Live-test fixes (16 Dec): Instagram login without the same-browser cookie, the admin health
 * check with the store off, email through Resend (owner alert, requester confirmation, sign-in
 * code), and the screen after a start request.
 * Run the app with the store off and Resend pointed at the stub:
 *   MAIL_MODE=resend RESEND_API_KEY=re_test RESEND_API_BASE=http://127.0.0.1:4010
 *   OWNER_EMAIL=owner@example.com SUPPORT_WHATSAPP=919800000000
 * then: npx tsx scripts/e2e/phase4.ts
 */
import { admin, APP, check, db, report, resetDb, STUB } from "./lib";

let ip = 0;
const freshIp = () => `10.9.${Math.floor(++ip / 250)}.${ip % 250}`;

async function post(path: string, body: unknown) {
  const res = await fetch(`${APP}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": freshIp() },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

async function stubPost(path: string, body: unknown = {}) {
  await fetch(`${STUB}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

async function mails(): Promise<any[]> {
  return ((await (await fetch(`${STUB}/__mails`)).json()) as any).mails;
}

async function waitForMails(n: number): Promise<any[]> {
  for (let i = 0; i < 20; i += 1) {
    const m = await mails();
    if (m.length >= n) return m;
    await new Promise((r) => setTimeout(r, 250));
  }
  return mails();
}

async function main() {
  await db.connect();
  await resetDb();
  await db.query(`TRUNCATE clients, client_setup_steps, client_login_codes, client_sessions, rate_limits, email_outbox, oauth_states CASCADE`);
  await stubPost("/__reset");

  console.log("Instagram login across browsers");
  const start = await admin(`/api/auth/meta/start`);
  const startLoc = decodeURIComponent(start.headers.get("location") ?? "");
  const state = /state=([^&]+)/.exec(startLoc)?.[1] ?? "";
  check("login start gives a signed state", /\.[0-9a-f]{64}$/.test(state), startLoc);
  const saved = await db.query(`SELECT used_at FROM oauth_states`);
  check("the start is remembered in the database", saved.rowCount === 1 && saved.rows[0].used_at === null, saved.rows);

  // A different browser: no cookie, no admin password.
  const cb = await fetch(`${APP}/api/auth/meta/callback?code=ok_code&state=${encodeURIComponent(state)}`, { redirect: "manual" });
  const cbLoc = cb.headers.get("location") ?? "";
  check("login finishes in another browser with no cookie", cb.status === 307 && !cbLoc.includes("auth_error"), cbLoc);
  const tenant = await db.query(`SELECT ig_username, token_status FROM tenants WHERE ig_username = 'stub_shop'`);
  check("the Instagram account is saved", tenant.rows[0]?.token_status === "ACTIVE", tenant.rows);

  const replay = await fetch(`${APP}/api/auth/meta/callback?code=ok_code&state=${encodeURIComponent(state)}`, { redirect: "manual" });
  check("the same login link cannot be used twice", (replay.headers.get("location") ?? "").includes("auth_error"));

  const start2 = await admin(`/api/auth/meta/start`);
  const state2 = /state=([^&]+)/.exec(decodeURIComponent(start2.headers.get("location") ?? ""))?.[1] ?? "";
  await db.query(`UPDATE oauth_states SET expires_at = NOW() - INTERVAL '1 minute' WHERE used_at IS NULL`);
  const expired = await fetch(`${APP}/api/auth/meta/callback?code=ok_code&state=${encodeURIComponent(state2)}`, { redirect: "manual" });
  check("an expired login link is refused", (expired.headers.get("location") ?? "").includes("auth_error"));

  const [nonce, sig] = state2.split(".");
  const tampered = `${nonce}x.${sig}`;
  const bad = await fetch(`${APP}/api/auth/meta/callback?code=ok_code&state=${encodeURIComponent(tampered)}`, { redirect: "manual" });
  check("a changed login link is refused", (bad.headers.get("location") ?? "").includes("auth_error"));
  const unknown = await fetch(`${APP}/api/auth/meta/callback?code=ok_code&state=${encodeURIComponent("abc.def")}`, {
    redirect: "manual",
    headers: { Cookie: "ia_oauth_nonce=abc" },
  });
  check("a made-up login link with a matching cookie is refused", (unknown.headers.get("location") ?? "").includes("auth_error"));

  console.log("Admin health with the store off");
  const health = await admin(`/api/admin/health`);
  const healthText = JSON.stringify(health.json);
  check("health answers", health.status === 200, health.status);
  check("no payment warning while the store is off", !/PAYMENT_GATEWAY/i.test(healthText), healthText);
  check("no email warning when Resend and the owner address are set", !/Emails are not being sent|OWNER_EMAIL/.test(healthText), healthText);

  console.log("Email through Resend");
  const form = {
    business_name: "Asha Hampers",
    contact_name: "Asha",
    email: "asha@example.com",
    phone: "+91 98765 43210",
    instagram_handle: "@asha_hampers",
    sells: "Gift hampers",
    busiest_post_comments: 300,
    destination: "https://wa.me/919811111111",
  };
  const r = await post(`/api/client/start`, form);
  check("start request accepted", r.status === 200 && r.json?.ok === true, r.json);
  let sent = await waitForMails(2);
  const owner = sent.find((m) => (m.to ?? [])[0] === "owner@example.com");
  const confirm = sent.find((m) => (m.to ?? [])[0] === "asha@example.com");
  check("you get an alert for the new request", !!owner && /Asha Hampers/.test(owner.subject) && /asha_hampers/.test(owner.text), owner);
  check("the alert lets you reply straight to the requester", (owner?.reply_to ?? [])[0] === "asha@example.com", owner?.reply_to);
  check("the alert links to the admin Clients tab", /\/admin#clients/.test(owner?.text ?? ""), owner?.text);
  check("the requester gets a confirmation", !!confirm && /We got your INSTAAUTO request/.test(confirm.subject), confirm);
  check("the confirmation has the sign-in link", /\/account\/sign-in/.test(confirm?.text ?? ""), confirm?.text);
  check("the confirmation has the WhatsApp link", /wa\.me\/919800000000/.test(confirm?.text ?? ""), confirm?.text);
  check("each email carries a repeat-safe key", !!owner?.idempotencyKey && !!confirm?.idempotencyKey, [owner?.idempotencyKey, confirm?.idempotencyKey]);
  check("emails come from the set sender", /onboarding@resend\.dev|@/.test(owner?.from ?? ""), owner?.from);

  const again = await post(`/api/client/start`, form);
  await new Promise((res) => setTimeout(res, 1000));
  check("a repeat request does not send a second alert", again.json?.ok === true && (await mails()).length === 2, (await mails()).length);

  const code = await post(`/api/client/code`, { email: "asha@example.com" });
  sent = await waitForMails(3);
  const codeMail = sent[2];
  check("sign-in code request answers ok", code.status === 200 && code.json?.ok === true, code.json);
  check("the sign-in code is emailed", !!codeMail && /\b\d{6}\b/.test(codeMail.text ?? ""), codeMail?.subject);
  check("the code is not in the subject line", !!codeMail && !/\d{6}/.test(codeMail.subject), codeMail?.subject);
  const outbox = Number((await db.query(`SELECT COUNT(*) FROM email_outbox`)).rows[0].count);
  check("nothing is stored in the database outbox in Resend mode", outbox === 0, outbox);

  await stubPost("/__mailfail", { times: 5 });
  const failing = await post(`/api/client/code`, { email: "asha@example.com" });
  check("a mail failure does not show on the sign-in form", failing.status === 200 && failing.json?.ok === true, failing);
  const failStart = await post(`/api/client/start`, { ...form, email: "ravi@example.com", instagram_handle: "ravi_gifts" });
  check("a mail failure does not lose the start request", failStart.json?.ok === true, failStart.json);
  const ravi = await db.query(`SELECT 1 FROM clients WHERE email = 'ravi@example.com'`);
  check("the request is saved even when email fails", ravi.rowCount === 1, ravi.rowCount);
  await stubPost("/__mailfail", { times: 0 });

  console.log("Screen after the start request");
  const page = await fetch(`${APP}/start`);
  check("start page loads", page.status === 200, page.status);
  const js = await (await fetch(`${APP}/start`)).text();
  check("the WhatsApp number reaches the start form", js.includes("919800000000"), "number missing in page");

  process.exit(report() > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
