/**
 * Checks for conversation flows (no database, no Meta calls): npx tsx scripts/test-flow.ts
 */
import assert from "node:assert/strict";
import { buildStepMessages, describeMessage, parseFlow, parseStepPayload, stepForTapText, stepPayload } from "@/lib/flow";

let passed = 0;
function check(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve(fn()).then(
    () => {
      passed += 1;
    },
    (err) => {
      console.error(`FAIL ${name}:`, err instanceof Error ? err.message : err);
      process.exitCode = 1;
    }
  );
}

const RULE = "11111111-2222-3333-4444-555555555555";

const sample = {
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
      blocks: [
        { type: "text", text: "Here you go" },
        { type: "pause", seconds: 3 },
        {
          type: "cards",
          cards: [
            {
              title: "Small hamper",
              subtitle: "Rs 999",
              image_url: "https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg",
              buttons: [{ type: "link", title: "Buy", url: "https://example.com/small" }],
            },
            { title: "Big hamper", buttons: [{ type: "step", title: "Sizes", next: "sizes" }] },
          ],
        },
      ],
    },
    {
      id: "sizes",
      blocks: [
        {
          type: "text",
          text: "Pick one",
          quick_replies: [
            { title: "Small", next: "prices" },
            { title: "Big", next: "prices" },
          ],
        },
      ],
    },
  ],
};

async function main() {
  await check("valid flow parses", () => {
    const f = parseFlow(sample);
    assert.equal(f.start, "hi");
    assert.equal(f.steps.length, 3);
  });

  await check("first step must be one message", () => {
    const bad = structuredClone(sample);
    bad.steps[0]!.blocks.push({ type: "text", text: "second" } as never);
    assert.throws(() => parseFlow(bad), /only one message/);
  });

  await check("first step cannot start with a pause", () => {
    const bad = structuredClone(sample);
    bad.steps[0]!.blocks = [{ type: "pause", seconds: 2 } as never];
    assert.throws(() => parseFlow(bad));
  });

  await check("button to a missing step is refused", () => {
    const bad = structuredClone(sample);
    (bad.steps[0]!.blocks[0] as { buttons: { next?: string }[] }).buttons[0]!.next = "nope";
    assert.throws(() => parseFlow(bad), /does not exist/);
  });

  await check("more than 3 buttons refused", () => {
    const bad = structuredClone(sample);
    const b = bad.steps[0]!.blocks[0] as { buttons: unknown[] };
    b.buttons = [1, 2, 3, 4].map((i) => ({ type: "link", title: `B${i}` }));
    assert.throws(() => parseFlow(bad), /up to 3 buttons/);
  });

  await check("button label over 20 characters refused", () => {
    const bad = structuredClone(sample);
    (bad.steps[0]!.blocks[0] as { buttons: { title: string }[] }).buttons[0]!.title = "x".repeat(21);
    assert.throws(() => parseFlow(bad), /Instagram allows 20/);
  });

  await check("text over 640 refused", () => {
    const bad = structuredClone(sample);
    (bad.steps[0]!.blocks[0] as { text: string }).text = "x".repeat(641);
    assert.throws(() => parseFlow(bad), /640/);
  });

  await check("http picture refused", () => {
    const bad = structuredClone(sample);
    (bad.steps[1]!.blocks[2] as { cards: { image_url?: string }[] }).cards[0]!.image_url = "http://x.com/a.jpg";
    assert.throws(() => parseFlow(bad), /https/);
  });

  await check("javascript link refused", () => {
    const bad = structuredClone(sample);
    (bad.steps[0]!.blocks[0] as { buttons: { url?: string }[] }).buttons[1]!.url = "javascript:alert(1)";
    assert.throws(() => parseFlow(bad));
  });

  await check("buttons and quick replies together refused", () => {
    const bad = structuredClone(sample);
    (bad.steps[0]!.blocks[0] as Record<string, unknown>).quick_replies = [{ title: "a", next: "hi" }];
    assert.throws(() => parseFlow(bad), /not both/);
  });

  await check("duplicate step ids refused", () => {
    const bad = structuredClone(sample);
    bad.steps[2]!.id = "prices";
    assert.throws(() => parseFlow(bad), /share the id/);
  });

  await check("payload round trip", () => {
    const p = stepPayload(RULE, "prices");
    assert.deepEqual(parseStepPayload(p), { ruleId: RULE, stepId: "prices" });
    assert.equal(parseStepPayload("RULE:abc"), null);
    assert.equal(parseStepPayload("F:not-a-uuid:x"), null);
    assert.ok(p.length < 1000);
  });

  const flow = parseFlow(sample);

  await check("tap text matches only the last step's buttons", () => {
    assert.equal(stepForTapText(flow, "hi", "Yes please"), "prices");
    assert.equal(stepForTapText(flow, "hi", "yes PLEASE "), "prices");
    assert.equal(stepForTapText(flow, null, "Yes please"), "prices");
    assert.equal(stepForTapText(flow, "hi", "Sizes"), null);
    assert.equal(stepForTapText(flow, "prices", "Sizes"), "sizes");
    assert.equal(stepForTapText(flow, "sizes", "Big"), "prices");
    assert.equal(stepForTapText(flow, "hi", "Shop now"), null);
  });

  await check("first step builds a button template with tracked link", async () => {
    const made: (string | null)[] = [];
    const msgs = await buildStepMessages(flow, "hi", {
      ruleId: RULE,
      username: "asha",
      makeLink: async (u) => {
        made.push(u);
        return "https://site.test/l/TOKEN1";
      },
    });
    assert.equal(msgs.length, 1);
    const p = (msgs[0]!.message.attachment as { payload: Record<string, unknown> }).payload;
    assert.equal(p.template_type, "button");
    assert.equal(p.text, "Hi @asha! Want the price list?");
    const buttons = p.buttons as Record<string, string>[];
    assert.deepEqual(buttons[0], { type: "postback", title: "Yes please", payload: `F:${RULE}:prices` });
    assert.deepEqual(buttons[1], { type: "web_url", title: "Shop now", url: "https://site.test/l/TOKEN1" });
    assert.deepEqual(made, [null]);
  });

  await check("campaign with no link drops the link button, keeps the rest", async () => {
    const msgs = await buildStepMessages(flow, "hi", { ruleId: RULE, username: null, makeLink: async () => null });
    const p = (msgs[0]!.message.attachment as { payload: Record<string, unknown> }).payload;
    assert.equal((p.buttons as unknown[]).length, 1);
    assert.equal(p.text, "Hi there! Want the price list?");
  });

  await check("step with pause and carousel builds in order", async () => {
    const msgs = await buildStepMessages(flow, "prices", {
      ruleId: RULE,
      username: null,
      makeLink: async (u) => `https://site.test/l/${u ? "CUSTOM" : "CAMP"}`,
    });
    assert.equal(msgs.length, 2);
    assert.deepEqual(msgs[0]!.message, { text: "Here you go" });
    assert.equal(msgs[0]!.delaySeconds, 0);
    assert.equal(msgs[1]!.delaySeconds, 3);
    const els = ((msgs[1]!.message.attachment as { payload: { elements: Record<string, unknown>[] } }).payload).elements;
    assert.equal(els.length, 2);
    assert.equal(els[0]!.image_url, "https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg");
    assert.equal((els[0]!.buttons as Record<string, string>[])[0]!.url, "https://site.test/l/CUSTOM");
    assert.equal((els[1]!.buttons as Record<string, string>[])[0]!.payload, `F:${RULE}:sizes`);
    assert.equal(describeMessage(msgs[1]!.message), "[2 cards] Small hamper, Big hamper");
  });

  await check("quick replies build with step payloads", async () => {
    const msgs = await buildStepMessages(flow, "sizes", { ruleId: RULE, username: null, makeLink: async () => null });
    const qr = msgs[0]!.message.quick_replies as Record<string, string>[];
    assert.equal(qr.length, 2);
    assert.deepEqual(qr[0], { content_type: "text", title: "Small", payload: `F:${RULE}:prices` });
  });

  await check("{link} in text uses the campaign link once", async () => {
    const f = parseFlow({
      steps: [{ id: "a", blocks: [{ type: "text", text: "Here {link}", buttons: [{ type: "link", title: "Open" }] }] }],
    });
    let calls = 0;
    const msgs = await buildStepMessages(f, "a", {
      ruleId: RULE,
      username: null,
      makeLink: async () => {
        calls += 1;
        return "https://site.test/l/ONE";
      },
    });
    assert.equal(calls, 1);
    const p = (msgs[0]!.message.attachment as { payload: Record<string, unknown> }).payload;
    assert.equal(p.text, "Here https://site.test/l/ONE");
  });

  console.log(`${passed} checks passed${process.exitCode ? ", some FAILED" : ""}`);
}

void main();
