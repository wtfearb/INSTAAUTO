/** Real-looking comments: which ones ask for the DM. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AutomationRuleRow, MatchType } from "@/db/types";
import { asksForIt } from "@/lib/comment-words";
import { doesRuleMatch, evaluateRules } from "@/lib/rule-engine";

const rule = (trigger_keyword: string, match_type: MatchType = "CONTAINS", extra: Partial<AutomationRuleRow> = {}) =>
  ({ id: "r", is_active: true, media_id: null, match_type, trigger_keyword, match_phrases: false, public_reply_variants: [], created_at: "2026-01-01T00:00:00Z", ...extra }) as AutomationRuleRow;
const hit = (keyword: string, text: string, type: MatchType = "CONTAINS") => doesRuleMatch(rule(keyword, type), { text });
const each = (texts: string[], check: (t: string) => boolean, want: boolean) => {
  assert.deepEqual(texts.filter((t) => check(t) !== want), [], `should all be ${want}`);
};

describe("keyword as a whole word", () => {
  it("finds it with capitals, emoji, punctuation and plurals", () =>
    each(["link", "Link!", "LINK🔥", "link🔥🔥", "send link.", "link,please", "#link", "links pls", "\"link\"", "the link?"], (t) => hit("link", t), true));
  it("not inside another word", () => {
    each(["blinking lights", "linkedin", "slinky dress"], (t) => hit("link", t), false);
    assert.ok(!hit("price", "priceless!"));
  });
  it("exact and starts with ignore punctuation and emoji too", () => {
    each(["Link!", "link 🔥", " LINK "], (t) => hit("link", t, "EXACT"), true);
    assert.ok(!hit("link", "link please", "EXACT"));
    assert.ok(hit("link", "🔥 Link please", "STARTS_WITH"));
    assert.ok(!hit("link", "linking parks", "STARTS_WITH"));
  });
  it("keywords of several words, with apostrophes, or a plural keyword", () => {
    assert.ok(hit("send link", "pls send link!!"));
    assert.ok(!hit("send link", "send the nice link"));
    assert.ok(hit("what's the price", "Whats the price?"));
    assert.ok(hit("details", "detail please"));
  });
  it("keywords that are only an emoji or a sign still work", () => {
    assert.ok(hit("🔥", "wow 🔥🔥"));
    assert.ok(!hit("🔥", "wow"));
    assert.ok(hit("+", "+"));
  });
  it("Hindi and Telugu words", () => {
    assert.ok(hit("कीमत", "इसकी कीमत?"));
    assert.ok(!hit("कम", "कमरा"));
    assert.ok(hit("ధర", "దీని ధర ఎంత?"));
  });
});

describe("typing slips", () => {
  it("swapped and repeated letters count", () => {
    each(["lnik", "lnik plz", "likn", "linkk", "liiink", "LINKKK!!"], (t) => hit("link", t), true);
    each(["pirce", "priice?", "prcie"], (t) => hit("price", t), true);
  });
  it("other real words don't", () => {
    each(["pink", "like", "line", "ink", "drink", "wink", "lick"], (t) => hit("link", t), false);
    each(["prize", "pride", "prince"], (t) => hit("price", t), false);
    assert.ok(!hit("form", "message from me"));
    assert.ok(!hit("trial", "nice trail"));
    assert.ok(!hit("good", "god"));
  });
  it("short keywords must be exact", () => {
    assert.ok(!hit("pp", "ppp"));
    assert.ok(!hit("buy", "byu"));
    assert.ok(!hit("hi", "his dress"));
  });
});

describe("ready-made phrases", () => {
  it("asking for it, English", () =>
    each([
      "i want it", "I WANT IT 😍", "i want this", "want this", "want", "i need this", "need it", "need this pls", "i need one", "i really want this so bad",
      "send me", "send it", "send me please", "pls send it to me", "send details", "send me the details", "share link", "share the link pls", "dm me", "dm please",
      "interested", "I'm interested", "im interested!", "i am interested", "details please", "more info", "where can i get this?", "where can I buy it", "how to buy?",
      "how to order", "how can i order this", "i want to buy", "want to buy this", "i would like one", "i'd like this", "me too i want this",
      "nice saree! i want it", "omg so pretty\ni need this", "beautiful i want this", "i wnat it", "i wantttt it", "pleaseee send me", "Hi, send me the link",
    ], asksForIt, true));
  it("asking for it, Hinglish and Hindi", () =>
    each([
      "chahiye", "mujhe chahiye", "mujhe bhi chahiye", "muje chahiye", "mujhe ye chahiye", "ye chahiye", "yeh wala chahiye", "chaiye", "kaha milega", "kahan milega?", "kaha se milega",
      "ye saree kaha milegi", "kaise milega", "kaise order kare", "kaise order karu", "order kaise kare", "bhej do", "bhejo", "mujhe bhejo", "link bhej do", "link do", "send karo", "send kardo",
      "lena hai", "mujhe lena hai", "order karna hai", "mujhe yeh kharidna hai", "bhai link bhejo", "मुझे चाहिए", "मुझे भी चाहिए", "कहां मिलेगा?", "कहाँ मिलेगी", "भेज दो",
    ], asksForIt, true));
  it("not asking", () =>
    each([
      "nice post", "wow", "😍😍", "so beautiful", "love it", "love this", "great work", "i want to cry", "i need a break", "want to see more posts", "good morning",
      "i don't want it", "i dont want this", "do not send me", "don't need this", "not interested", "never interested", "nahi chahiye", "mujhe nahi chahiye", "nahin chahiye", "mat bhejo", "मुझे नहीं चाहिए",
      "she said she wants it", "do you want it", "who wants it", "you need this", "interested people are weird", "dm me for promotion", "send this to your friend", "my mom will love this",
      "where is this place", "kaha ho", "kaise ho", "kya baat hai", "bahut acha hai", "how are you", "what a view", "stop sending me this", "if i want it i will ask", "", "   ", "?!",
    ], asksForIt, false));
});

describe("choosing with phrases", () => {
  const link = rule("link", "CONTAINS", { id: "link", match_phrases: false });
  const phrases = rule("saree", "CONTAINS", { id: "phrases", match_phrases: true, media_id: "m1" });
  const pick = (rules: AutomationRuleRow[], text: string, allowPhrases = true) => evaluateRules(rules, { text, mediaId: "m1", allowPhrases })?.rule.id ?? null;
  it("only for campaigns with the switch on", () => {
    assert.equal(pick([link], "i want it"), null);
    assert.equal(pick([phrases], "i want it"), "phrases");
    assert.equal(pick([{ ...phrases, media_id: "m2" }], "i want it"), null);
    assert.equal(pick([{ ...phrases, is_active: false }], "i want it"), null);
  });
  it("a campaign whose keyword is in the comment goes first", () => assert.equal(pick([phrases, link], "send me the link"), "link"));
  it("not for ordinary DMs", () => assert.equal(pick([phrases], "i want it", false), null));
});
