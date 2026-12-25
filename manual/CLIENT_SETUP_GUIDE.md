# INSTAAUTO client setup guide

One client = one copy of this repo, one Meta app, one Supabase database, one Vercel project and the client's own
Razorpay or Cashfree account. Money from buyers goes straight to the client. Nothing is shared between clients.

Plan about 2 hours for the first client. Steps marked **(client)** need the client signed in to their own account.

---

## 0. What the client needs first

- An Instagram **professional** account (Business or Creator).
- For Facebook Login for Business: a Facebook Page linked to that Instagram account. For Instagram Login: no Page needed.
- A Razorpay or Cashfree account in their own name with KYC finished (test keys work before KYC).
- A domain or subdomain for the store (for example `shop.theirbrand.in`). A `*.vercel.app` address works for testing.
- An email address for buyer questions (shown on every store page).

## 1. Copy the code

1. Copy this repository to a new **private** repo for the client (GitHub "Use this template" or a fresh clone pushed to a
   new repo). Keep the base repo as the template you improve; pull its updates into each copy later.
2. Never commit `.env.local` or real ids into the repo or the `manual/` notes.

## 2. Database (Supabase)

1. Create a Supabase project (region close to India, for example Mumbai).
2. In SQL editor, run every file in `supabase/migrations/` in number order, from `0001` to `0007`.
3. Copy the **Transaction pooler** connection string (port 6543) into `DATABASE_URL`.

## 3. Meta app (client)

Done in the client's own Meta developer account so the app runs on Standard Access for their own Instagram account.
That avoids App Review and Business Verification, as long as it only serves their account.

1. **(client)** Create a developer account at developers.facebook.com, then **Create app** (type Business).
2. **(client)** Add the **Instagram** product. Pick the login type:
   - *Instagram Login* (simplest, no Page): set `META_API_HOST=instagram`.
   - *Facebook Login for Business*: create a login configuration for Instagram, put its id in `META_CONFIG_ID`, leave
     `META_API_HOST` empty.
3. **(client)** In **App roles**, add you as **Developer** so you can set it up. The client stays the admin and owner.
4. Set the app's URLs (use the store domain):
   - OAuth redirect: `https://DOMAIN/api/auth/meta/callback`
   - Privacy policy: `https://DOMAIN/privacy`
   - Data deletion instructions: `https://DOMAIN/data-deletion`
5. Webhooks (message notifications) are **required**, but Meta checks the site when you save them, so set them up after
   the site is deployed: section 7, step 3.
6. Copy the App ID and App secret into `META_APP_ID` and `META_APP_SECRET`.
7. **(client)** Switch the app to **Live** (Publish) once the privacy URLs are set.

## 4. Payment account (client)

Start with test keys, switch to live keys only after a full test order.

**Razorpay**
1. **(client)** Dashboard → API keys → generate. Put them in `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`.
2. **(client)** Webhooks → add `https://DOMAIN/api/payments/webhook/razorpay`, choose a secret (put the same text in
   `RAZORPAY_WEBHOOK_SECRET`), tick events `order.paid`, `payment.captured`, `payment.failed`.
3. Set `PAYMENT_GATEWAY=razorpay`.

**Cashfree**
1. **(client)** Developers → API keys. Put them in `CASHFREE_APP_ID` and `CASHFREE_SECRET_KEY`.
2. **(client)** Webhooks → add `https://DOMAIN/api/payments/webhook/cashfree` for payment success and failure.
3. Set `PAYMENT_GATEWAY=cashfree` and `CASHFREE_ENV=sandbox` (later `production`).
4. Cashfree may ask the client to whitelist the store domain before live payments work.

The order page also asks the gateway for the status, so a late or missed webhook still ends in the right state.

## 5. Deploy (Vercel)

1. Import the client's repo into a new Vercel project.
2. Add every value from `.env.example`. Make the secrets with `openssl rand -hex 32`
   (`TOKEN_ENCRYPTION_KEY`, `CRON_SECRET`, `WEBHOOK_VERIFY_TOKEN`, `ADMIN_PASSWORD`).
3. Add the domain and set `PUBLIC_BASE_URL` to it (no trailing slash). Redeploy.
4. Check Vercel's plan terms: the Hobby plan is meant for non-commercial use, so a paying client probably needs Pro.

## 6. Scheduled jobs

Vercel runs `/api/cron/refresh-token` once a day (in `vercel.json`). The three frequent jobs run from Supabase `pg_cron`
(or cron-job.org). In Supabase, enable the `pg_cron` and `pg_net` extensions, store the cron secret in Vault as
`cron_secret`, then run:

```sql
select cron.schedule('instaauto-drain', '* * * * *', $$
  select net.http_post(
    url := 'https://DOMAIN/api/worker/drain',
    headers := jsonb_build_object('Authorization', 'Bearer ' ||
      (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'))
  );
$$);

select cron.schedule('instaauto-poll', '* * * * *', $$
  select net.http_get(
    url := 'https://DOMAIN/api/cron/poll-comments',
    headers := jsonb_build_object('Authorization', 'Bearer ' ||
      (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'))
  );
$$);

select cron.schedule('instaauto-inbox', '* * * * *', $$
  select net.http_get(
    url := 'https://DOMAIN/api/cron/poll-inbox',
    headers := jsonb_build_object('Authorization', 'Bearer ' ||
      (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'))
  );
$$);
```

### Thank-you and reminder DMs (the client's own website)

A campaign can thank a buyer after an order, and remind a visitor who didn't order (**After they open your website** in
the campaign form). The website has to report its orders:

1. Make a secret with `openssl rand -hex 32`. Save it as `ORDER_API_SECRET` in both Vercel projects, this app and the
   website, then redeploy both. Without it neither message is sent.
2. DM links open the website with `?ia=<code>`. The website keeps the code in the visitor's browser.
3. After an order, the website's **server** calls `POST https://DOMAIN/api/website-orders` with the header
   `Authorization: Bearer <ORDER_API_SECRET>` and the body `{ "token": "<code>", "order_id": "VM-1", "items": "Tulsi Ganesha" }`.
   Never call it from the browser: that would show the secret to everyone. Sending the same order twice is safe.

Instagram only allows these DMs within 24 hours of the person tapping a button like "See details" or writing a message.
Someone who only comments and opens the link gets neither. A WhatsApp link can't report orders, so it gets no reminder.

## 7. First run in /admin

Open `https://DOMAIN/admin` and sign in on the login page with the `ADMIN_PASSWORD` value.

1. **Settings**: press **Connect Instagram** and log in as the client's account. Fill store name, tagline, logo link,
   colour, support email and WhatsApp number. Keep pace at the default (10 a minute, 90 comment DMs an hour) or lower; the
   rest wait in the queue and you get an email.
2. Copy the connected account id into `IG_ACCOUNT_ID` in Vercel so the deployment only ever serves that account.
3. **Turn on message notifications in Meta (required).** Without them the first DM goes out, but every message after a
   button tap can fail with "sent outside of allowed window" (code 10, subcode 2534022).
   In the Meta app: **Use cases → Customize → API setup with Unified login**.
   1. Under **Configure webhooks**, set the callback URL to `https://DOMAIN/api/webhooks/instagram` and the verify token to
      the site's `WEBHOOK_VERIFY_TOKEN`, then press **Verify and save**. If you lost the token, make a new one, save it in
      Vercel and redeploy first; Vercel doesn't show it again.
   2. In the field list, subscribe to **messages** and **messaging_postbacks** (button taps). `comments` is optional: Meta's
      docs say it needs Advanced Access, so the app also polls the chosen posts on a schedule (section 6).
   3. Under **Generate access tokens**, switch on **Webhook Subscription** for the client's Instagram account.
   4. **Only if the client used ManyChat or a similar DM tool before:** that tool can stay in charge of their chats, and
      then the first DM arrives but replies after a tap fail (code 100, subcode 2534037). First disconnect the account
      inside the old tool. Then open Meta Business Suite → **Settings → Integrations → Conversation routing**, find this
      Meta app, press **Manage**, switch on **Access all conversations** and **Take control of conversations**, and save.
      Test with a fresh comment, because an old chat can stay with the old tool.
4. **Products**: add the product, its price and how buyers get it (access link, WhatsApp or "I'll contact them").
5. **Posts**: refresh and switch on the posts to watch.
6. **Campaigns**: create one per post with the trigger word, the first DM (`{name}` and `{link}`) and the product.
   Start with **approval mode** (auto-send off) for the first day.
7. **Overview** should show no warnings. A warning that Instagram isn't sending "messages" notifications means step 3
   isn't finished.

## 8. Test before going live

1. Use a **second Instagram account that has no role on the Meta app**. Comment the trigger word on a watched post.
   This is the real check that Standard Access works for buyers; do not skip it.
2. Approve it in **Comments**, check the DM arrives with the link, open it, buy with test keys.
3. If the campaign has reply buttons, tap one in the new DM. The next messages should arrive within a few seconds. If the
   queue shows subcode 2534022, check section 7, step 3 first. On 22 Dec 2026 this worked on an unpublished app for a
   tester and for two accounts with no role. Meta's docs say Standard Access only covers people with a role, so repeat
   this test for every client.
4. Check **Orders**, the access link on the order page, and the funnel numbers on **Overview**.
5. Switch the payment keys to live, buy once for ₹1 to ₹10 with a real product, refund it from the gateway dashboard.
6. Turn on auto-send in the campaign.

## 9. Running it

- **Pause everything**: Settings → paused. Jobs wait and resume when unpaused.
- **Queue**: "Check this" means the send may or may not have gone; look in Instagram before retrying.
- **DMs waiting**: at the hourly limit, or when Instagram limits the account, DMs wait and go out later, oldest first.
  Overview says how many and for how long, and OWNER_EMAIL gets an email, at most one every 6 hours. The limit is in
  Settings.
- **Which comments count**: the keyword as a whole word, with small slips ("lnik"). With the campaign's phrase switch on,
  also "i want it", "send me" or "kaha milega". Comments nothing matched say "No campaign matched"; add their words to
  the keywords if they should count.
- **Meta limits**: one private reply per comment, within 7 days of the comment; about 750 DMs an hour per account.
- **Instagram Login tokens** last 60 days and refresh daily by cron; Overview warns before they run out.
- **Data deletion requests**: delete that person's rows by Instagram username:

```sql
delete from conversations where ig_username = 'their_username'
  or igsid in (select igsid from comments where username = 'their_username');
delete from webhook_events where payload::text like '%"their_username"%';
delete from comments where username = 'their_username';
update tracked_links set username = null, igsid = null where username = 'their_username';
```

## 10. Moving your own live setup to this version

1. Rotate the secrets that were exposed before (Meta app secret, any access token pasted in a terminal, cron secret,
   webhook verify token, admin password) and make the base repo private; old ids remain in git history.
2. Run `0002_production_funnel.sql` on the existing database.
3. Add the new variables (`TOKEN_ENCRYPTION_KEY`, `ADMIN_PASSWORD`, payment keys, `PUBLIC_BASE_URL`).
4. The old code could encrypt the stored token with the app secret. If Overview says the token can't be read, either set
   `ALLOW_LEGACY_TOKEN_KEY=1` before rotating the app secret, or simply press **Connect Instagram** again.

## 11. Updating clients later

Each client has their own copy and deployment, so every fix is rolled out per client: merge the base repo into the
client repo, run any new migration file on their database, and redeploy. Keep a list of clients and their versions.
