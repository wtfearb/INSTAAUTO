# 08. Plan: sending limits and comment matching

Status: waiting for the owner's OK (22 Dec 2026). Nothing here is built yet.

## Why

A popular post can bring hundreds of comments in a short time. Every one of those people should get their DM the
same day, without Instagram blocking the account, and people who ask in their own words should not be missed.

## What the owner decided

- Build 1 (hold DMs when Instagram blocks), 2 (hourly limit with an alert), 6 (skip comments already answered by hand)
  and 7 (understand what people mean).
- **No DM is dropped because of a limit or a block. It waits in the queue and goes out later, the same day.**
- 4 and 5 only if they matter. Decision: build both in their smallest form. 4 stops a customer getting a message twice.
  5 is one guide section and one clearer error message.
- 3 (comments on ads) is not built now.

## 1. Hold and send later

- "Too fast" or "restricted" answers from Meta (codes 4, 17, 32, 368, 613, 80002, HTTP 429): stop all sending for the
  account for 15 minutes. The refused message goes back in the queue.
- "Conversation not available" (100 / 2534001) from 3 different people within 10 minutes, with no DM delivered in
  between: treat it as a block. Stop comment DMs for 30 minutes and put those 3 back in the queue too. From one or two
  people it is only about them: try once more later, then mark it failed.
- After a hold, send **one** DM first. If it goes through, carry on. If it is refused, hold again: 30 minutes, then 60,
  and 60 from then on.
- A held DM never uses up its tries. It is given up only when the comment is 7 days old, which is Meta's own limit.
- **Oldest first.** Today a new comment can take a free place before an older one that is waiting.
- Admin shows: "Instagram is limiting this account. 40 DMs are waiting. Next try at 6:45 pm."

### Is "the same day" possible?

Checked with the real code on a throwaway database, limit 90 an hour, 200 comments at once:

| Case | All 200 sent after |
|---|---|
| No other comments | 2 hours 3 minutes |
| One more comment every minute | 2 hours 7 minutes (60 newer DMs were sent before the last of the 200) |

90 an hour is about 2,100 DMs in 24 hours. Two things can still push a DM to the next day: comments that arrive late at
night, or a block by Instagram that lasts many hours. Nothing we build can send during a block.

## 2. Hourly limit and alert

- Default 90 comment DMs an hour (was 600), changeable from 1 to 750 in Settings.
- Only comment DMs count. Replies after a button tap no longer wait behind this limit. The limit per minute stays.
- When DMs start waiting, email OWNER_EMAIL and show a notice in admin with a link to Settings:
  "Hourly limit of 90 reached. 110 DMs are waiting. At this speed the last one goes out at about 8:10 pm.
  You can raise the limit." At most one email every 6 hours. The same email is used for a block.
- The email also says that a higher limit raises the chance of a block.

## 4 and 5. Small fixes

- 4: an unclear answer (code 1) to a button reply or public reply becomes "Needs review: check Instagram first". A manual
  retry of a comment DM that had already arrived shows as sent.
- 5: a section in `CLIENT_SETUP_GUIDE.md` on Conversation routing for clients who used ManyChat or a similar tool, and a
  plain message in admin for error 100 / 2534037.

## 6. Already answered by hand

The every-minute check also reads who replied to each comment. If the account itself has replied, the comment is
recorded as "Already answered by you" and no DM is queued. Comments that arrive by webhook are handled within seconds,
before anyone could reply by hand, so they are not checked.

## 7. What people mean

In this order, stopping at the first yes:

1. **Keyword as a whole word**, ignoring capitals, emoji and punctuation. "Links" counts for "link"; "blinking" does not.
2. **Clear typing slips**: two letters swapped ("lnik") or a letter repeated ("linkk"). Other near misses are left to
   step 3, because real words are often one letter apart ("pink" and "link", "prize" and "price").
3. **AI** (Claude Haiku 5.5) for what is left: "i want it", "need this", "kaha milega". It answers yes only when the
   person is asking for what the campaign offers. If it is unsure, no DM goes out.

Rules for the AI step:

- One on/off switch per campaign. On for new campaigns, off for campaigns that exist today until the owner turns it on.
- Comments only, not ordinary DMs. Only the comment text and the campaign's own details are sent, never the username.
- The comment is treated as text to judge, never as instructions.
- It runs after the webhook has been answered and outside any database transaction.
- If the AI can't be reached, the comment is tried again for an hour and then shown as "No campaign matched". Keywords
  keep working without it, and without an API key the step is simply off.
- Needs `ANTHROPIC_API_KEY` in Vercel for each site. The owner makes the key and adds it.

**A new comment after a deleted one.** Today, if the first comment is deleted before its DM goes out, that DM fails and
the person's second comment was already skipped, so they get nothing. When a comment DM is refused for good, the DM is
queued for that person's newest skipped comment on the same campaign. Still one DM per person.

## Approaches considered for 7

| Way | For | Against |
|---|---|---|
| Longer word lists only | Free, nothing new to set up | Misses anything not on the list |
| AI for every comment | Simplest rule | Costs on every comment, and nothing works when the AI is down |
| **Keyword, then slips, then AI (picked)** | Free for most comments, keeps working without AI | More to test |

## Database change: `0007`

- `tenant_settings`: default 90 an hour; rows still at the old default of 600 move to 90; new columns for the hold
  (until when, why, how many in a row) and the time of the last alert.
- `automation_rules`: the AI switch. `comments`: whether the AI still has to look at it.
- No new tables. It runs on `public` and `client_01` before the code goes live, after the owner's yes.

## Order of work

Each step starts with a failing test and is its own commit on `rigorous-tests`:

1. Migration, hourly limit for comment DMs only, oldest first
2. Hold and send later
3. Alert email and admin notices
4. Small fixes 4 and 5
5. Already answered by hand, and the deleted comment fix
6. Whole words and typing slips
7. AI step and its switch
8. Update `.claude/rules/meta-and-queue.md`, `CLAUDE.md` and the client guide, then run every check and the build

## Done when

- 200 comments at 90 an hour are all sent within 3 hours in a test, oldest first, also with a 30-minute block in the middle.
- A block or "too fast" answer leaves no DM marked failed.
- All old tests still pass. A small set of real-looking comments (English and Hinglish, yes and no) gives the right
  answer from the AI, once the owner has made a key.
- Owner's yes before the database change, and another before the push to `main`.
