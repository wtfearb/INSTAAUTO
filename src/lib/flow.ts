/**
 * Conversation flows: a campaign's DM as a set of steps, each a few messages (text with
 * buttons or quick replies, an image, cards or a carousel, and pauses), joined by taps.
 *
 * Instagram limits (Meta docs, checked 21 Dec 2026, and Phase 0 tests on our own account):
 * - The first step goes out as a private reply to the comment: Meta allows ONE message until
 *   the person answers, so the first step must be a single message with no pause.
 * - Later steps are sent after a tap, which opens the 24-hour window, so they may hold several.
 * - Button message: text up to 640 characters, 1 to 3 buttons.
 * - Plain text: up to 1000 bytes (UTF-8). A Hindi or Telugu letter takes 3, an emoji 4.
 * - Cards (generic template): 1 to 10 cards, title and subtitle up to 80 each, up to 3 buttons.
 * - Quick replies: up to 13, 20 characters each; the phone app shows them, the web may not.
 * - Card pictures must be on a host Instagram accepts (a placeholder service was refused).
 */
import { InputError, safeDestination, UUID } from "@/lib/validate";

export const FLOW_LIMITS = {
  steps: 20,
  blocksPerStep: 6,
  textMax: 640,
  /** Plain text and text with quick replies: counted in bytes, not letters. */
  textMaxBytes: 1000,
  buttonsMax: 3,
  buttonTitleMax: 20,
  quickRepliesMax: 13,
  quickReplyTitleMax: 20,
  cardsMax: 10,
  cardTitleMax: 80,
  cardSubtitleMax: 80,
  pauseMaxSeconds: 30,
  stepIdMax: 40,
} as const;

/** A link button: the campaign's own link, or a website of its own. Both are tracked. */
export interface LinkButton {
  type: "link";
  title: string;
  /** Leave out to use the campaign's own link (product page, website or WhatsApp). */
  url?: string;
}
/** A button that sends another step of the conversation. */
export interface StepButton {
  type: "step";
  title: string;
  next: string;
}
export type FlowButton = LinkButton | StepButton;

export interface QuickReply {
  title: string;
  next: string;
}

export interface FlowCard {
  title: string;
  subtitle?: string;
  image_url?: string;
  buttons?: FlowButton[];
}

export type FlowBlock =
  | { type: "text"; text: string; buttons?: FlowButton[]; quick_replies?: QuickReply[] }
  | { type: "image"; url: string }
  | { type: "cards"; cards: FlowCard[] }
  | { type: "pause"; seconds: number };

export interface FlowStep {
  id: string;
  name?: string;
  blocks: FlowBlock[];
}

export interface Flow {
  version: 1;
  start: string;
  steps: FlowStep[];
}

const STEP_ID = /^[a-z0-9_-]{1,40}$/i;

function obj(v: unknown, where: string): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new InputError(`${where} is not valid`);
  return v as Record<string, unknown>;
}

function text(v: unknown, where: string, max: number, required = true): string | undefined {
  if (v === undefined || v === null || v === "") {
    if (required) throw new InputError(`${where} is empty`);
    return undefined;
  }
  if (typeof v !== "string") throw new InputError(`${where} must be text`);
  const s = v.trim();
  if (required && !s) throw new InputError(`${where} is empty`);
  if (s.length > max) throw new InputError(`${where} is ${s.length} characters; Instagram allows ${max}`);
  return s || undefined;
}

/** The longest a text can get once {name} (Instagram allows 30 letters) and {link} are filled in. */
function longest(s: string): string {
  return s
    .replaceAll("{name}", `@${"x".repeat(30)}`)
    .replaceAll("{username}", "x".repeat(30))
    .replaceAll("{link}", "x".repeat(80));
}

export function fitsLetters(s: string | undefined, where: string, max: number): void {
  const n = longest(s ?? "").length;
  if (n > max) {
    throw new InputError(`${where} can reach ${n} characters once the name or link is filled in; Instagram allows ${max}`);
  }
}

/** Refuses plain text that Instagram would refuse at send time. */
export function fitsPlainText(s: string | null | undefined, where: string): void {
  const n = Buffer.byteLength(longest(s ?? ""), "utf8");
  if (n > FLOW_LIMITS.textMaxBytes) {
    throw new InputError(
      `${where} is too long for one Instagram message (${n} of ${FLOW_LIMITS.textMaxBytes}). Hindi, Telugu and similar letters count as 3, emoji as 4.`
    );
  }
}

function httpsUrl(v: unknown, where: string): string {
  const s = text(v, where, 1000)!;
  const safe = safeDestination(s);
  if (!safe) throw new InputError(`${where} must be a link starting with https://`);
  return safe;
}

function arr(v: unknown, where: string): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new InputError(`${where} is not valid`);
  return v;
}

function parseButtons(v: unknown, where: string): FlowButton[] | undefined {
  const list = arr(v, where);
  if (list.length === 0) return undefined;
  if (list.length > FLOW_LIMITS.buttonsMax) {
    throw new InputError(`${where}: Instagram allows up to ${FLOW_LIMITS.buttonsMax} buttons`);
  }
  return list.map((raw, i) => {
    const b = obj(raw, `${where} button ${i + 1}`);
    const title = text(b.title, `${where} button ${i + 1} label`, FLOW_LIMITS.buttonTitleMax)!;
    if (b.type === "link") {
      return b.url ? { type: "link", title, url: httpsUrl(b.url, `${where} button ${i + 1} link`) } : { type: "link", title };
    }
    if (b.type === "step") {
      const next = text(b.next, `${where} button ${i + 1} next step`, FLOW_LIMITS.stepIdMax)!;
      return { type: "step", title, next };
    }
    throw new InputError(`${where} button ${i + 1} must open a link or go to a step`);
  });
}

function parseBlock(raw: unknown, where: string): FlowBlock {
  const b = obj(raw, where);
  switch (b.type) {
    case "text": {
      const buttons = parseButtons(b.buttons, where);
      const qrs = arr(b.quick_replies, `${where} quick replies`);
      if (buttons && qrs.length > 0) {
        throw new InputError(`${where}: use buttons or quick replies, not both`);
      }
      if (qrs.length > FLOW_LIMITS.quickRepliesMax) {
        throw new InputError(`${where}: Instagram allows up to ${FLOW_LIMITS.quickRepliesMax} quick replies`);
      }
      const quick_replies = qrs.map((q, i) => {
        const o = obj(q, `${where} quick reply ${i + 1}`);
        return {
          title: text(o.title, `${where} quick reply ${i + 1}`, FLOW_LIMITS.quickReplyTitleMax)!,
          next: text(o.next, `${where} quick reply ${i + 1} next step`, FLOW_LIMITS.stepIdMax)!,
        };
      });
      const words = text(b.text, `${where} text`, FLOW_LIMITS.textMax)!;
      if (buttons) fitsLetters(words, `${where} text`, FLOW_LIMITS.textMax);
      else fitsPlainText(words, `${where} text`);
      return {
        type: "text",
        text: words,
        ...(buttons ? { buttons } : {}),
        ...(quick_replies.length ? { quick_replies } : {}),
      };
    }
    case "image":
      return { type: "image", url: httpsUrl(b.url, `${where} picture`) };
    case "cards": {
      const cards = arr(b.cards, `${where} cards`);
      if (cards.length < 1 || cards.length > FLOW_LIMITS.cardsMax) {
        throw new InputError(`${where}: add 1 to ${FLOW_LIMITS.cardsMax} cards`);
      }
      return {
        type: "cards",
        cards: cards.map((c, i) => {
          const o = obj(c, `${where} card ${i + 1}`);
          const subtitle = text(o.subtitle, `${where} card ${i + 1} subtitle`, FLOW_LIMITS.cardSubtitleMax, false);
          const image_url = o.image_url ? httpsUrl(o.image_url, `${where} card ${i + 1} picture`) : undefined;
          const buttons = parseButtons(o.buttons, `${where} card ${i + 1}`);
          const title = text(o.title, `${where} card ${i + 1} title`, FLOW_LIMITS.cardTitleMax)!;
          fitsLetters(title, `${where} card ${i + 1} title`, FLOW_LIMITS.cardTitleMax);
          fitsLetters(subtitle, `${where} card ${i + 1} subtitle`, FLOW_LIMITS.cardSubtitleMax);
          return {
            title,
            ...(subtitle ? { subtitle } : {}),
            ...(image_url ? { image_url } : {}),
            ...(buttons ? { buttons } : {}),
          };
        }),
      };
    }
    case "pause": {
      const s = Number(b.seconds);
      if (!Number.isInteger(s) || s < 1 || s > FLOW_LIMITS.pauseMaxSeconds) {
        throw new InputError(`${where}: a pause is 1 to ${FLOW_LIMITS.pauseMaxSeconds} seconds`);
      }
      return { type: "pause", seconds: s };
    }
    default:
      throw new InputError(`${where} has an unknown message type`);
  }
}

function targetsOf(block: FlowBlock): string[] {
  const out: string[] = [];
  const fromButtons = (bs?: FlowButton[]) => bs?.forEach((b) => b.type === "step" && out.push(b.next));
  if (block.type === "text") {
    fromButtons(block.buttons);
    block.quick_replies?.forEach((q) => out.push(q.next));
  } else if (block.type === "cards") {
    block.cards.forEach((c) => fromButtons(c.buttons));
  }
  return out;
}

/** Checks a flow from the editor against Instagram's limits; throws InputError in plain words. */
export function parseFlow(raw: unknown): Flow {
  const f = obj(raw, "Conversation");
  const steps = arr(f.steps, "Conversation steps");
  if (steps.length === 0) throw new InputError("Add at least one step to the conversation");
  if (steps.length > FLOW_LIMITS.steps) throw new InputError(`A conversation can have up to ${FLOW_LIMITS.steps} steps`);

  const parsed: FlowStep[] = steps.map((s, i) => {
    const o = obj(s, `Step ${i + 1}`);
    const id = text(o.id, `Step ${i + 1} id`, FLOW_LIMITS.stepIdMax)!;
    if (!STEP_ID.test(id)) throw new InputError(`Step ${i + 1} id may use letters, numbers, - and _ only`);
    const name = text(o.name, `Step ${i + 1} name`, 60, false);
    const where = name ? `Step "${name}"` : `Step ${i + 1}`;
    const blocks = arr(o.blocks, `${where} messages`).map((b, j) => parseBlock(b, `${where}, message ${j + 1}`));
    if (blocks.filter((b) => b.type !== "pause").length === 0) throw new InputError(`${where} has no message`);
    if (blocks.length > FLOW_LIMITS.blocksPerStep) {
      throw new InputError(`${where} can have up to ${FLOW_LIMITS.blocksPerStep} messages and pauses`);
    }
    return { id, ...(name ? { name } : {}), blocks };
  });

  const ids = new Set<string>();
  for (const s of parsed) {
    if (ids.has(s.id)) throw new InputError(`Two steps share the id "${s.id}"`);
    ids.add(s.id);
  }
  const start = text(f.start, "First step", FLOW_LIMITS.stepIdMax, false) ?? parsed[0]!.id;
  if (!ids.has(start)) throw new InputError("The first step does not exist");

  const first = parsed.find((s) => s.id === start)!;
  if (first.blocks.length !== 1 || first.blocks[0]!.type === "pause") {
    throw new InputError(
      "The first step goes out as a reply to the comment, and Instagram allows only one message there. Keep it to one message, and put the rest in a step after a button."
    );
  }

  for (const s of parsed) {
    for (const b of s.blocks) {
      for (const t of targetsOf(b)) {
        if (!ids.has(t)) throw new InputError(`A button in step "${s.name ?? s.id}" goes to a step that does not exist`);
      }
    }
  }
  return { version: 1, start, steps: parsed };
}

/** Postback payload for a step button or quick reply. Meta echoes it back on a tap. */
export function stepPayload(ruleId: string, stepId: string): string {
  return `F:${ruleId}:${stepId}`;
}

export function parseStepPayload(payload: string | null | undefined): { ruleId: string; stepId: string } | null {
  if (!payload || !payload.startsWith("F:")) return null;
  const rest = payload.slice(2);
  const i = rest.indexOf(":");
  if (i <= 0) return null;
  const ruleId = rest.slice(0, i);
  const stepId = rest.slice(i + 1);
  if (!UUID.test(ruleId) || !STEP_ID.test(stepId)) return null;
  return { ruleId, stepId };
}

/**
 * Finds the step a tap points to when only the button's words are known (the DM inbox shows
 * a tap as a message with the button title). Only buttons and quick replies of the step the
 * person last received count, so a typed word can't jump around the conversation.
 */
export function stepForTapText(flow: Flow, lastStepId: string | null, typed: string): string | null {
  const step = flow.steps.find((s) => s.id === (lastStepId ?? flow.start));
  if (!step) return null;
  const want = typed.trim().toLowerCase();
  if (!want) return null;
  for (const b of step.blocks) {
    if (b.type === "text") {
      for (const btn of b.buttons ?? []) if (btn.type === "step" && btn.title.toLowerCase() === want) return btn.next;
      for (const q of b.quick_replies ?? []) if (q.title.toLowerCase() === want) return q.next;
    } else if (b.type === "cards") {
      for (const c of b.cards) {
        for (const btn of c.buttons ?? []) if (btn.type === "step" && btn.title.toLowerCase() === want) return btn.next;
      }
    }
  }
  return null;
}

export interface OutgoingMessage {
  /** The Meta message object, ready to send. */
  message: Record<string, unknown>;
  /** Seconds after the step starts that this message goes out (from pauses). */
  delaySeconds: number;
  /** Tracked links this message carries. */
  linkUrls: string[];
}

export interface BuildContext {
  ruleId: string;
  username: string | null;
  /** Makes a tracked link; url null means the campaign's own link. Returns the full /l/ URL or null. */
  makeLink: (url: string | null) => Promise<string | null>;
}

function fill(t: string, username: string | null): string {
  return t
    .replaceAll("{name}", username ? `@${username}` : "there")
    .replaceAll("{username}", username ?? "")
    .trim();
}

/** Turns one step into Meta message objects, in order, with tracked links in place. */
export async function buildStepMessages(flow: Flow, stepId: string, ctx: BuildContext): Promise<OutgoingMessage[]> {
  const step = flow.steps.find((s) => s.id === stepId);
  if (!step) throw new Error(`Step ${stepId} not found`);

  const out: OutgoingMessage[] = [];
  let delay = 0;
  let campaignLink: string | null | undefined;
  const campaignLinkOnce = async () => {
    if (campaignLink === undefined) campaignLink = await ctx.makeLink(null);
    return campaignLink;
  };

  const metaButtons = async (bs: FlowButton[] | undefined, tokens: string[]) => {
    const res: Record<string, unknown>[] = [];
    for (const b of bs ?? []) {
      if (b.type === "step") {
        res.push({ type: "postback", title: b.title, payload: stepPayload(ctx.ruleId, b.next) });
      } else {
        const url = b.url ? await ctx.makeLink(b.url) : await campaignLinkOnce();
        if (!url) continue; // no campaign link set: the button is left out rather than sent broken
        tokens.push(url);
        res.push({ type: "web_url", title: b.title, url });
      }
    }
    return res;
  };

  for (const b of step.blocks) {
    if (b.type === "pause") {
      delay += b.seconds;
      continue;
    }
    const tokens: string[] = [];
    let message: Record<string, unknown>;
    if (b.type === "text") {
      let body = fill(b.text, ctx.username);
      if (body.includes("{link}")) {
        const l = await campaignLinkOnce();
        body = body.replaceAll("{link}", l ?? "").trim();
        if (l) tokens.push(l);
      }
      const buttons = await metaButtons(b.buttons, tokens);
      if (buttons.length > 0) {
        message = {
          attachment: { type: "template", payload: { template_type: "button", text: body, buttons } },
        };
      } else if (b.quick_replies?.length) {
        message = {
          text: body,
          quick_replies: b.quick_replies.map((q) => ({
            content_type: "text",
            title: q.title,
            payload: stepPayload(ctx.ruleId, q.next),
          })),
        };
      } else {
        message = { text: body };
      }
    } else if (b.type === "image") {
      message = { attachment: { type: "image", payload: { url: b.url } } };
    } else {
      const elements = [];
      for (const c of b.cards) {
        const buttons = await metaButtons(c.buttons, tokens);
        elements.push({
          title: fill(c.title, ctx.username),
          ...(c.subtitle ? { subtitle: fill(c.subtitle, ctx.username) } : {}),
          ...(c.image_url ? { image_url: c.image_url } : {}),
          ...(buttons.length ? { buttons } : {}),
        });
      }
      message = { attachment: { type: "template", payload: { template_type: "generic", elements } } };
    }
    out.push({ message, delaySeconds: delay, linkUrls: tokens });
  }
  return out;
}

/** Plain-words summary of a message, for the admin's DM history. */
export function describeMessage(m: Record<string, unknown>): string {
  if (typeof m.text === "string") return m.text;
  const att = m.attachment as { type?: string; payload?: Record<string, unknown> } | undefined;
  if (att?.type === "image") return "[picture]";
  const p = att?.payload;
  if (p?.template_type === "button") return String(p.text ?? "");
  if (p?.template_type === "generic") {
    const els = (p.elements as { title?: string }[] | undefined) ?? [];
    return els.length === 1 ? `[card] ${els[0]?.title ?? ""}` : `[${els.length} cards] ${els.map((e) => e.title).join(", ")}`;
  }
  return "[message]";
}
