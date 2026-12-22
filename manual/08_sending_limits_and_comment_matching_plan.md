# 08. Plan: sending limits and comment matching

Status: approved by the owner on 22 Dec 2026, without AI. Live on both sites since 22 Dec 2026, and tried by the owner with real comments.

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
- After a hold, send **one** DM first. If it goes through, carry on. If it is refused, hold again for longer, up to 60
  minutes at a time.
- A held DM never uses up its tries. It is given up only when the comment is 7 days old, which is Meta's own limit.
- **Oldest first.** Today a new comment can take a free place before an older one that is waiting.
- Admin shows: "Instagram is limiting this account. 40 DMs are waiting. Next try in about 12 minutes."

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
  "Hourly limit of 90 reached. 110 DMs are waiting. At this speed the last one goes out in about 2 hours.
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

Free and built in, with no AI. In this order, stopping at the first yes:

1. **Keyword as a whole word**, ignoring capitals, emoji and punctuation. "Links" counts for "link"; "blinking" does not.
2. **Clear typing slips**: two letters swapped ("lnik") or a letter repeated ("linkk"). Other near misses do not count,
   because real words are often one letter apart ("pink" and "link", "prize" and "price").
3. **Ready-made phrases** in English and Hinglish that mean "send it to me": "i want it", "need this", "send me",
   "kaha milega", "chahiye". Saying no ("don't want it", "nahi chahiye") does not count.

Rules for the phrase list:

- One on/off switch per campaign. On for new campaigns, off for campaigns that exist today until the owner turns it on.
- A campaign whose own keyword is in the comment always goes before one that only matches by phrase.
- Comments only, not ordinary DMs. Words special to one client go in the campaign's keywords, separated by commas.
- A comment nothing matched shows in admin as "No campaign matched", so missed words can be added.

**A new comment after a deleted one.** Today, if the first comment is deleted before its DM goes out, that DM fails and
the person's second comment was already skipped, so they get nothing. When a comment DM is refused for good, the DM is
queued for that person's newest skipped comment on the same campaign. Still one DM per person.

## Approaches considered for 7

| Way | For | Against |
|---|---|---|
| **Keyword, slips, phrase list (picked)** | Free, no key, the same for every client | Misses unusual sentences |
| The same, plus AI for what is left | Catches unusual sentences | A paid key on every client's site, and comment text goes to an AI service |
| AI for every comment | Simplest rule | Costs on every comment, and nothing works when the AI is down |

AI can be added later for clients who want it, after step 3 of the list above.

## Database change: `0007`

- `tenant_settings`: default 90 an hour; rows still at the old default of 600 move to 90; new columns for the hold
  (until when, why, how many in a row) and the time of the last alert.
- `automation_rules`: the phrase list switch.
- No new tables. It runs on `public` and `client_01` before the code goes live, after the owner's yes.

## Order of work

Each step starts with a failing test and is its own commit on `rigorous-tests`:

1. Migration, hourly limit for comment DMs only, oldest first
2. Hold and send later
3. Alert email and admin notices
4. Small fixes 4 and 5
5. Already answered by hand, and the deleted comment fix
6. Whole words and typing slips
7. Phrase list and its switch
8. Update `.claude/rules/meta-and-queue.md`, `CLAUDE.md` and the client guide, then run every check and the build

## Done when

- 200 comments at 90 an hour are all sent within 3 hours in a test, oldest first, also with a 30-minute block in the middle.
- A block or "too fast" answer leaves no DM marked failed.
- All old tests still pass. A set of real-looking comments (English and Hinglish, yes and no)
  gives the right answer.
- Owner's yes before the database change, and another before the push to `main`.
