/**
 * Reads a comment the way a person would, without AI: whole words, clear typing slips, and
 * ready-made ways of asking for something in English and Hinglish.
 */

/** Lower-case words only. Emoji and punctuation go; apostrophes join ("don't" is "dont"). */
export function wordsOf(text: string): string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’`\u200c\u200d]/g, "")
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
}

/** Real words that are another real word with two letters swapped, so not a slip. */
const SWAPPED_REAL_WORDS = new Set(
  "from form sign sing trial trail diary dairy angel angle quiet quite silver sliver bolt blot calm clam salt slat cost cots united untied lion loin".split(" ")
);

const squeeze = (w: string) => w.replace(/(.)\1+/gu, "$1");

/** Two letters swapped ("lnik") or a letter repeated ("linkk"). Other near misses are often real words. */
function isSlip(word: string, keyword: string): boolean {
  if (keyword.length < 4 || SWAPPED_REAL_WORDS.has(word)) return false;
  if (word.length > keyword.length) return squeeze(word) === squeeze(keyword);
  if (word.length < keyword.length) return false;
  const i = [...word].findIndex((ch, k) => ch !== keyword[k]);
  return i >= 0 && word[i] === keyword[i + 1] && word[i + 1] === keyword[i] && word.slice(i + 2) === keyword.slice(i + 2);
}

const isPlural = (many: string, one: string) => one.length >= 3 && (many === `${one}s` || many === `${one}es`);

function sameWord(word: string, keyword: string): boolean {
  return word === keyword || isPlural(word, keyword) || isPlural(keyword, word) || isSlip(word, keyword);
}

/** Where the keyword's words must be in the comment. */
export function hasWords(text: string[], keyword: string[], where: "anywhere" | "start" | "end" | "all"): boolean {
  const last = text.length - keyword.length;
  if (keyword.length === 0 || last < 0 || (where === "all" && last !== 0)) return false;
  const from = where === "end" ? last : 0;
  const to = where === "start" ? 0 : last;
  for (let i = from; i <= to; i += 1) {
    if (keyword.every((k, n) => sameWord(text[i + n]!, k))) return true;
  }
  return false;
}

const list = (text: string) => text.split(",").map((p) => p.trim().split(/\s+/));

/** Left out before comparing, so "omg i really need this pls" is "i need this". */
const FILLERS = new Set(
  ("please pls plz plzz plss pleas kindly sir bro bhai bhaiya didi sis mam maam madam dear yaar ji hi hello hey omg wow so really also too bhi " +
    "now asap very badly bad much just and the a an oh ab प्लीज भी जी").split(" ")
);
/** With one of these in the sentence, the person isn't asking. */
const NOT_ASKING = new Set(
  "no not dont doesnt didnt wont cant never nahi nahin nai nhi mat stop if unless नहीं मत नही अगर".split(" ")
);

/** Clear enough to count at the end of a longer sentence: "ye saree kaha milegi". */
const AT_THE_END = list(
  "i want it, i want this, i want that, i want these, i want one, i want them, i need it, i need this, i need that, i need these, i need one, " +
    "i want link, i need link, i want details, i need details, i would like it, i would like this, i would like one, id like it, id like this, id like one, " +
    "i want to buy, i want to buy it, i want to buy this, i want to order, i wanna buy, i wanna buy this, i am interested, im interested, " +
    "where can i buy, where can i buy it, where can i buy this, where can i get, where can i get it, where can i get this, where to buy, where to buy this, " +
    "how can i buy, how can i buy it, how can i buy this, how can i get it, how can i get this, how can i order, how can i order it, how can i order this, " +
    "how do i buy, how do i buy this, how do i get it, how do i get this, how do i order, how to buy, how to buy this, how to order, how to order this, how to get it, how to get this, " +
    "send it to me, send me link, send me details, share link, " +
    "mujhe chahiye, muje chahiye, mujhko chahiye, mujhe ye chahiye, mujhe yeh chahiye, hume chahiye, humko chahiye, ye chahiye, yeh chahiye, wala chahiye, wali chahiye, " +
    "mujhe chaiye, muje chaiye, ye chaiye, " +
    "kaha milega, kaha milegi, kaha milenge, kahan milega, kahan milegi, kahan milenge, kha milega, kha milegi, kaha se milega, kaha se milegi, kahan se milega, kahan se milegi, " +
    "kaise milega, kaise milegi, kaise order kare, kaise order karu, kaise order karna hai, order kaise kare, order kaise karu, order kaise karna hai, kaise kharide, kaise kharidu, " +
    "mujhe lena hai, muje lena hai, order karna hai, kharidna hai, mujhe bhejo, mujhe bhej do, mujhe send karo, link bhejo, link bhej do, link do, link dedo, link de do, link send karo, " +
    "details bhejo, details bhej do, details do, " +
    "मुझे चाहिए, मुझे चाहिये, यह चाहिए, ये चाहिए, कहां मिलेगा, कहां मिलेगी, कहाँ मिलेगा, कहाँ मिलेगी, कैसे मिलेगा, कैसे मिलेगी, लिंक दो, लिंक भेजो, लिंक भेज दो, मुझे भेजो, मुझे भेज दो"
);
/** Too common inside other sentences ("who wants it"), so only as the whole sentence. */
const ON_ITS_OWN = list(
  "want, want it, want this, want that, want one, want to buy, want to buy it, want to buy this, want to order, need, need it, need this, need that, need one, need link, need details, " +
    "send, send me, send it, send this, send details, send info, share details, dm, dm me, inbox me, interested, details, more details, info, more info, " +
    "chahiye, chaiye, chahie, bhejo, bhej do, bhejdo, send karo, send kardo, send kar do, lena hai, milega kya, चाहिए, चाहिये, भेजो, भेज दो"
);

/** True when the comment asks for what the post shows, in the ready-made phrases above. */
export function asksForIt(comment: string): boolean {
  // Three or more of a letter is only stress: "wantttt". A sentence ends at punctuation, an emoji or a new line.
  const sentences = comment.normalize("NFKC").replace(/(\p{L})\1{2,}/gu, "$1").split(/[^\p{L}\p{M}\p{N}\s'’`\u200c\u200d]+|\n+/u);
  return sentences.some((sentence) => {
    const all = wordsOf(sentence);
    if (all.some((w) => NOT_ASKING.has(w))) return false;
    const words = all.filter((w) => !FILLERS.has(w));
    return ON_ITS_OWN.some((p) => hasWords(words, p, "all")) || AT_THE_END.some((p) => hasWords(words, p, "end"));
  });
}
