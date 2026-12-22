"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Clock, Image as ImageIcon, LayoutGrid, MessageSquare, Plus, RotateCcw, Trash2 } from "lucide-react";
import type { Flow, FlowBlock, FlowButton, FlowCard, FlowStep, QuickReply } from "@/lib/flow";
import { inputCls } from "./ui";

/** Same numbers as the server check in lib/flow.ts (kept here so the client bundle stays small). */
const L = {
  text: 640,
  button: 20,
  buttons: 3,
  quickReplies: 13,
  quick: 20,
  cards: 10,
  cardTitle: 80,
  cardSubtitle: 80,
  blocks: 6,
  pause: 30,
  steps: 20,
};

// ---------- starting templates ----------

export type TemplateKind = "link" | "prices" | "carousel";

export const TEMPLATES: { kind: TemplateKind; title: string; about: string }[] = [
  { kind: "link", title: "Link in one tap", about: "A short hello and one button that opens your link." },
  { kind: "prices", title: "Price list with options", about: "They pick what they want, then get the right details." },
  { kind: "carousel", title: "Product carousel", about: "Swipeable cards with a picture, price and Buy button each." },
];

export function makeTemplate(kind: TemplateKind): Flow {
  if (kind === "link") {
    return {
      version: 1,
      start: "s1",
      steps: [
        {
          id: "s1",
          name: "Welcome",
          blocks: [
            {
              type: "text",
              text: "Hi {name}! Thanks for your comment. Tap below to see it 👇",
              buttons: [{ type: "link", title: "Open the link" }],
            },
          ],
        },
      ],
    };
  }
  if (kind === "prices") {
    return {
      version: 1,
      start: "s1",
      steps: [
        {
          id: "s1",
          name: "Welcome",
          blocks: [
            {
              type: "text",
              text: "Hi {name}! What would you like to know?",
              buttons: [
                { type: "step", title: "Prices", next: "s2" },
                { type: "step", title: "Delivery", next: "s3" },
                { type: "link", title: "Order now" },
              ],
            },
          ],
        },
        {
          id: "s2",
          name: "Prices",
          blocks: [
            { type: "text", text: "Small hamper: ₹999\nMedium hamper: ₹1,499\nLarge hamper: ₹1,999" },
            { type: "pause", seconds: 2 },
            { type: "text", text: "Want to order?", buttons: [{ type: "link", title: "Order now" }] },
          ],
        },
        {
          id: "s3",
          name: "Delivery",
          blocks: [
            {
              type: "text",
              text: "We deliver across India in 3 to 5 days. Same-day delivery in the city for orders before 2 PM.",
              buttons: [{ type: "link", title: "Order now" }],
            },
          ],
        },
      ],
    };
  }
  return {
    version: 1,
    start: "s1",
    steps: [
      {
        id: "s1",
        name: "Welcome",
        blocks: [
          {
            type: "text",
            text: "Hi {name}! Here are our best sellers. Tap to see them.",
            buttons: [{ type: "step", title: "Show me", next: "s2" }],
          },
        ],
      },
      {
        id: "s2",
        name: "Products",
        blocks: [
          {
            type: "cards",
            cards: [
              { title: "Product one", subtitle: "₹999", buttons: [{ type: "link", title: "Buy" }] },
              { title: "Product two", subtitle: "₹1,499", buttons: [{ type: "link", title: "Buy" }] },
              { title: "Product three", subtitle: "₹1,999", buttons: [{ type: "link", title: "Buy" }] },
            ],
          },
        ],
      },
    ],
  };
}

// ---------- helpers ----------

/** A step to create in the same change as the button that points to it. */
type NewStep = { id: string; name: string };

function newStepId(flow: Flow): string {
  let n = flow.steps.length + 1;
  while (flow.steps.some((s) => s.id === `s${n}`)) n += 1;
  return `s${n}`;
}

function stepLabel(s: FlowStep, i: number): string {
  return s.name?.trim() || `Step ${i + 1}`;
}

function Counter({ value, max }: { value: string; max: number }) {
  const over = value.length > max;
  return (
    <span className={`text-[10px] tabular-nums ${over ? "font-semibold text-rose-400" : "text-zinc-500"}`}>
      {value.length}/{max}
    </span>
  );
}

function SmallBtn({ onClick, title, children, disabled }: { onClick: () => void; title: string; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
    >
      {children}
    </button>
  );
}

// ---------- editor ----------

export function FlowEditor({
  flow,
  onChange,
  hasCampaignLink,
}: {
  flow: Flow;
  onChange: (f: Flow) => void;
  hasCampaignLink: boolean;
}) {
  const update = (fn: (f: Flow) => void) => {
    const next = structuredClone(flow);
    fn(next);
    onChange(next);
  };

  const addStep = () => {
    const id = newStepId(flow);
    update((f) => {
      f.steps.push({ id, name: `Step ${f.steps.length + 1}`, blocks: [{ type: "text", text: "" }] });
    });
  };

  const removeStep = (id: string) =>
    update((f) => {
      f.steps = f.steps.filter((s) => s.id !== id);
      const strip = (bs?: FlowButton[]) => bs?.filter((b) => !(b.type === "step" && b.next === id));
      for (const s of f.steps) {
        for (const b of s.blocks) {
          if (b.type === "text") {
            b.buttons = strip(b.buttons);
            b.quick_replies = b.quick_replies?.filter((q) => q.next !== id);
          } else if (b.type === "cards") {
            b.cards.forEach((c) => (c.buttons = strip(c.buttons)));
          }
        }
      }
    });

  return (
    <div className="space-y-3">
      {flow.steps.map((step, si) => {
        const isFirst = step.id === flow.start;
        return (
          <div key={step.id} role="group" aria-label={`Step ${si + 1}`} className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
            <div className="mb-2 flex items-center gap-2">
              <span className="rounded bg-indigo-900/60 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-200">{si + 1}</span>
              <input
                className={`${inputCls} max-w-xs`}
                value={step.name ?? ""}
                placeholder={`Step ${si + 1}`}
                onChange={(e) => update((f) => (f.steps[si]!.name = e.target.value))}
              />
              {!isFirst && (
                <SmallBtn title="Delete this step" onClick={() => removeStep(step.id)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </SmallBtn>
              )}
            </div>
            {isFirst && (
              <p className="mb-2 text-[11px] text-amber-300/90">
                Sent as the reply to their comment. Instagram allows one message here, so put more in a step that a button opens.
              </p>
            )}
            <div className="space-y-2">
              {step.blocks.map((block, bi) => (
                <BlockEditor
                  key={bi}
                  block={block}
                  flow={flow}
                  hasCampaignLink={hasCampaignLink}
                  canMoveUp={bi > 0}
                  canMoveDown={bi < step.blocks.length - 1}
                  canDelete={step.blocks.length > 1}
                  onChange={(nb, add) =>
                    update((f) => {
                      f.steps[si]!.blocks[bi] = nb;
                      if (add) f.steps.push({ id: add.id, name: add.name, blocks: [{ type: "text", text: "" }] });
                    })
                  }
                  onMove={(d) =>
                    update((f) => {
                      const bs = f.steps[si]!.blocks;
                      const [x] = bs.splice(bi, 1);
                      bs.splice(bi + d, 0, x!);
                    })
                  }
                  onDelete={() => update((f) => f.steps[si]!.blocks.splice(bi, 1))}
                />
              ))}
            </div>
            {!isFirst && step.blocks.length < L.blocks && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                <AddBlock icon={<MessageSquare className="h-3 w-3" />} label="Text" onClick={() => update((f) => f.steps[si]!.blocks.push({ type: "text", text: "" }))} />
                <AddBlock icon={<ImageIcon className="h-3 w-3" />} label="Picture" onClick={() => update((f) => f.steps[si]!.blocks.push({ type: "image", url: "" }))} />
                <AddBlock
                  icon={<LayoutGrid className="h-3 w-3" />}
                  label="Cards"
                  onClick={() => update((f) => f.steps[si]!.blocks.push({ type: "cards", cards: [{ title: "", buttons: [{ type: "link", title: "Buy" }] }] }))}
                />
                <AddBlock icon={<Clock className="h-3 w-3" />} label="Pause" onClick={() => update((f) => f.steps[si]!.blocks.push({ type: "pause", seconds: 2 }))} />
              </div>
            )}
          </div>
        );
      })}
      {flow.steps.length < L.steps && (
        <button
          type="button"
          onClick={() => addStep()}
          className="inline-flex items-center gap-1 rounded-md border border-dashed border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:border-zinc-500"
        >
          <Plus className="h-3.5 w-3.5" /> Add a step
        </button>
      )}
    </div>
  );
}

function AddBlock({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
    >
      <Plus className="h-3 w-3" />
      {icon}
      {label}
    </button>
  );
}

function BlockEditor(props: {
  block: FlowBlock;
  flow: Flow;
  hasCampaignLink: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  canDelete: boolean;
  onChange: (b: FlowBlock, addStep?: NewStep) => void;
  onMove: (d: -1 | 1) => void;
  onDelete: () => void;
}) {
  const { block, onChange } = props;
  const head = (label: string) => (
    <div className="mb-1.5 flex items-center justify-between">
      <span className="text-[11px] font-medium uppercase tracking-wide text-zinc-400">{label}</span>
      <div className="flex">
        <SmallBtn title="Move up" disabled={!props.canMoveUp} onClick={() => props.onMove(-1)}>
          <ArrowUp className="h-3 w-3" />
        </SmallBtn>
        <SmallBtn title="Move down" disabled={!props.canMoveDown} onClick={() => props.onMove(1)}>
          <ArrowDown className="h-3 w-3" />
        </SmallBtn>
        <SmallBtn title="Remove" disabled={!props.canDelete} onClick={props.onDelete}>
          <Trash2 className="h-3 w-3" />
        </SmallBtn>
      </div>
    </div>
  );

  if (block.type === "pause") {
    return (
      <div className="rounded-md border border-zinc-800 p-2">
        {head("Pause")}
        <label className="flex items-center gap-2 text-xs text-zinc-300">
          Wait
          <input
            type="number"
            min={1}
            max={L.pause}
            className={`${inputCls} w-20`}
            value={block.seconds}
            onChange={(e) => onChange({ type: "pause", seconds: Math.max(1, Math.min(L.pause, Number(e.target.value) || 1)) })}
          />
          seconds before the next message
        </label>
      </div>
    );
  }

  if (block.type === "image") {
    return (
      <div className="rounded-md border border-zinc-800 p-2">
        {head("Picture")}
        <input className={inputCls} value={block.url} placeholder="https://… link to a .jpg or .png" onChange={(e) => onChange({ type: "image", url: e.target.value })} />
        <p className="mt-1 text-[11px] text-zinc-500">Use a direct link to the picture file. Some picture sites are refused by Instagram; the preview shows if it loads.</p>
      </div>
    );
  }

  if (block.type === "cards") {
    const setCard = (i: number, c: FlowCard, add?: NewStep) =>
      onChange({ type: "cards", cards: block.cards.map((x, j) => (j === i ? c : x)) }, add);
    return (
      <div className="rounded-md border border-zinc-800 p-2">
        {head(block.cards.length > 1 ? `Carousel (${block.cards.length} cards)` : "Card")}
        <div className="space-y-2">
          {block.cards.map((c, i) => (
            <div key={i} className="rounded border border-zinc-800/80 bg-zinc-900/50 p-2">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[11px] text-zinc-400">Card {i + 1}</span>
                {block.cards.length > 1 && (
                  <SmallBtn title="Remove card" onClick={() => onChange({ type: "cards", cards: block.cards.filter((_, j) => j !== i) })}>
                    <Trash2 className="h-3 w-3" />
                  </SmallBtn>
                )}
              </div>
              <div className="grid gap-1.5 sm:grid-cols-2">
                <div>
                  <div className="flex justify-between">
                    <span className="text-[11px] text-zinc-400">Title</span>
                    <Counter value={c.title} max={L.cardTitle} />
                  </div>
                  <input className={inputCls} value={c.title} placeholder="Small hamper" onChange={(e) => setCard(i, { ...c, title: e.target.value })} />
                </div>
                <div>
                  <div className="flex justify-between">
                    <span className="text-[11px] text-zinc-400">Subtitle</span>
                    <Counter value={c.subtitle ?? ""} max={L.cardSubtitle} />
                  </div>
                  <input className={inputCls} value={c.subtitle ?? ""} placeholder="₹999, ships in 2 days" onChange={(e) => setCard(i, { ...c, subtitle: e.target.value })} />
                </div>
                <div className="sm:col-span-2">
                  <span className="text-[11px] text-zinc-400">Picture link (optional)</span>
                  <input className={inputCls} value={c.image_url ?? ""} placeholder="https://… .jpg or .png" onChange={(e) => setCard(i, { ...c, image_url: e.target.value })} />
                </div>
              </div>
              <ButtonsEditor
                buttons={c.buttons ?? []}
                flow={props.flow}
                hasCampaignLink={props.hasCampaignLink}
                onChange={(bs, add) => setCard(i, { ...c, buttons: bs }, add)}
              />
            </div>
          ))}
        </div>
        {block.cards.length < L.cards && (
          <button
            type="button"
            className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-indigo-300 hover:text-indigo-200"
            onClick={() => onChange({ type: "cards", cards: [...block.cards, { title: "", buttons: [{ type: "link", title: "Buy" }] }] })}
          >
            <Plus className="h-3 w-3" /> Add a card (swipeable carousel)
          </button>
        )}
      </div>
    );
  }

  // text
  const usesQuick = Boolean(block.quick_replies);
  return (
    <div className="rounded-md border border-zinc-800 p-2">
      {head("Text")}
      <div className="flex justify-end">
        <Counter value={block.text} max={L.text} />
      </div>
      <textarea
        rows={3}
        className={inputCls}
        value={block.text}
        placeholder="Hi {name}! …"
        onChange={(e) => onChange({ ...block, text: e.target.value })}
      />
      <p className="mt-0.5 text-[11px] text-zinc-500">{"{name}"} is their username. {"{link}"} puts your tracked link in the text.</p>
      <div className="mt-1.5 flex gap-3 text-[11px] text-zinc-300">
        <label className="flex items-center gap-1">
          <input type="radio" checked={!usesQuick} onChange={() => onChange({ type: "text", text: block.text, buttons: block.buttons ?? [] })} /> Buttons
        </label>
        <label className="flex items-center gap-1">
          <input
            type="radio"
            checked={usesQuick}
            onChange={() => onChange({ type: "text", text: block.text, quick_replies: block.quick_replies ?? [] })}
          />{" "}
          Quick replies
        </label>
      </div>
      {usesQuick ? (
        <QuickRepliesEditor
          items={block.quick_replies ?? []}
          flow={props.flow}
          onChange={(qs, add) => onChange({ type: "text", text: block.text, quick_replies: qs }, add)}
        />
      ) : (
        <ButtonsEditor
          buttons={block.buttons ?? []}
          flow={props.flow}
          hasCampaignLink={props.hasCampaignLink}
          onChange={(bs, add) => onChange({ type: "text", text: block.text, buttons: bs }, add)}
        />
      )}
    </div>
  );
}

function StepPicker({ value, flow, onPick, label }: { value: string; flow: Flow; onPick: (id: string, add?: NewStep) => void; label: string }) {
  return (
    <select
      aria-label="Step it sends"
      className={`${inputCls} text-xs`}
      value={value}
      onChange={(e) => {
        if (e.target.value === "__new") {
          const id = newStepId(flow);
          onPick(id, { id, name: label || "New step" });
        } else onPick(e.target.value);
      }}
    >
      {flow.steps.map((s, i) => (
        <option key={s.id} value={s.id}>
          Go to: {stepLabel(s, i)}
        </option>
      ))}
      <option value="__new">+ Go to a new step</option>
    </select>
  );
}

function ButtonsEditor({
  buttons,
  flow,
  hasCampaignLink,
  onChange,
}: {
  buttons: FlowButton[];
  flow: Flow;
  hasCampaignLink: boolean;
  onChange: (b: FlowButton[], addStep?: NewStep) => void;
}) {
  const setAt = (i: number, b: FlowButton, add?: NewStep) => onChange(buttons.map((x, j) => (j === i ? b : x)), add);
  return (
    <div className="mt-1.5 space-y-1.5">
      {buttons.map((b, i) => {
        const action = b.type === "step" ? "step" : b.url !== undefined ? "url" : "campaign";
        return (
          <div key={i} className="grid grid-cols-[1fr_1.3fr_auto] items-start gap-1.5">
            <div>
              <input className={`${inputCls} text-xs`} value={b.title} placeholder="Button label" onChange={(e) => setAt(i, { ...b, title: e.target.value })} />
              <div className="text-right">
                <Counter value={b.title} max={L.button} />
              </div>
            </div>
            <div className="space-y-1">
              <select
                aria-label="What the button does"
                className={`${inputCls} text-xs`}
                value={action}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === "campaign") setAt(i, { type: "link", title: b.title });
                  else if (v === "url") setAt(i, { type: "link", title: b.title, url: "" });
                  else {
                    const existing = flow.steps.find((s) => s.id !== flow.start)?.id;
                    if (existing) setAt(i, { type: "step", title: b.title, next: existing });
                    else {
                      const id = newStepId(flow);
                      setAt(i, { type: "step", title: b.title, next: id }, { id, name: b.title || "Next step" });
                    }
                  }
                }}
              >
                <option value="campaign">Opens your campaign link</option>
                <option value="url">Opens another website</option>
                <option value="step">Sends another step</option>
              </select>
              {action === "campaign" && !hasCampaignLink && (
                <p className="text-[10px] text-amber-300">Set &quot;Where buyers go&quot; below, or this button is left out.</p>
              )}
              {b.type === "link" && b.url !== undefined && (
                <input className={`${inputCls} text-xs`} value={b.url} placeholder="https://…" onChange={(e) => setAt(i, { type: "link", title: b.title, url: e.target.value })} />
              )}
              {b.type === "step" && (
                <StepPicker value={b.next} flow={flow} label={b.title} onPick={(id, add) => setAt(i, { type: "step", title: b.title, next: id }, add)} />
              )}
            </div>
            <SmallBtn title="Remove button" onClick={() => onChange(buttons.filter((_, j) => j !== i))}>
              <Trash2 className="h-3 w-3" />
            </SmallBtn>
          </div>
        );
      })}
      {buttons.length < L.buttons && (
        <button type="button" className="inline-flex items-center gap-1 text-[11px] text-indigo-300 hover:text-indigo-200" onClick={() => onChange([...buttons, { type: "link", title: "" }])}>
          <Plus className="h-3 w-3" /> Add a button ({buttons.length}/{L.buttons})
        </button>
      )}
    </div>
  );
}

function QuickRepliesEditor({
  items,
  flow,
  onChange,
}: {
  items: QuickReply[];
  flow: Flow;
  onChange: (q: QuickReply[], addStep?: NewStep) => void;
}) {
  return (
    <div className="mt-1.5 space-y-1.5">
      <p className="text-[11px] text-amber-300/90">Quick replies show in the Instagram phone app. On a computer people see only the text, so say what to type too.</p>
      {items.map((q, i) => (
        <div key={i} className="grid grid-cols-[1fr_1.3fr_auto] items-start gap-1.5">
          <div>
            <input className={`${inputCls} text-xs`} value={q.title} placeholder="Reply label" onChange={(e) => onChange(items.map((x, j) => (j === i ? { ...q, title: e.target.value } : x)))} />
            <div className="text-right">
              <Counter value={q.title} max={L.quick} />
            </div>
          </div>
          <StepPicker value={q.next} flow={flow} label={q.title} onPick={(id, add) => onChange(items.map((x, j) => (j === i ? { ...q, next: id } : x)), add)} />
          <SmallBtn title="Remove" onClick={() => onChange(items.filter((_, j) => j !== i))}>
            <Trash2 className="h-3 w-3" />
          </SmallBtn>
        </div>
      ))}
      {items.length < L.quickReplies && (
        <button
          type="button"
          className="inline-flex items-center gap-1 text-[11px] text-indigo-300 hover:text-indigo-200"
          onClick={() => {
            const existing = flow.steps.find((s) => s.id !== flow.start)?.id;
            if (existing) onChange([...items, { title: "", next: existing }]);
            else {
              const id = newStepId(flow);
              onChange([...items, { title: "", next: id }], { id, name: "New step" });
            }
          }}
        >
          <Plus className="h-3 w-3" /> Add a quick reply ({items.length}/{L.quickReplies})
        </button>
      )}
    </div>
  );
}

// ---------- phone preview ----------

type Shown = { kind: "step"; stepId: string } | { kind: "tap"; label: string };

function fillName(t: string, username: string): string {
  return t.replaceAll("{name}", `@${username}`).replaceAll("{username}", username).replaceAll("{link}", "instaauto.link/abc123");
}

export function PhonePreview({ flow, keyword, username = "your_buyer" }: { flow: Flow; keyword: string; username?: string }) {
  const [shown, setShown] = useState<Shown[]>([{ kind: "step", stepId: flow.start }]);
  const startKey = useMemo(() => flow.steps.map((s) => s.id).join(","), [flow.steps]);

  // A step that was deleted, or a new first step, starts the preview over.
  useEffect(() => {
    setShown((cur) => {
      const ok = cur.every((s) => s.kind === "tap" || flow.steps.some((st) => st.id === s.stepId));
      return ok && cur[0]?.kind === "step" && cur[0].stepId === flow.start ? cur : [{ kind: "step", stepId: flow.start }];
    });
  }, [startKey, flow.start, flow.steps]);

  const tap = (label: string, next: string) => setShown((cur) => [...cur, { kind: "tap", label: label || "…" }, { kind: "step", stepId: next }]);
  const lastStepIndex = shown.reduce((acc, s, i) => (s.kind === "step" ? i : acc), 0);

  return (
    <div className="mx-auto w-[300px] rounded-[2rem] border-4 border-zinc-700 bg-black p-2 shadow-xl">
      <div className="flex items-center justify-between border-b border-zinc-800 px-2 pb-2 pt-1">
        <div className="flex items-center gap-2">
          <div className="h-7 w-7 rounded-full bg-gradient-to-tr from-amber-400 via-pink-500 to-purple-600" />
          <div className="leading-tight">
            <div className="text-xs font-semibold text-white">your_shop</div>
            <div className="text-[10px] text-zinc-500">Business chat</div>
          </div>
        </div>
        <button type="button" title="Start the preview over" onClick={() => setShown([{ kind: "step", stepId: flow.start }])} className="text-zinc-500 hover:text-zinc-200">
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="h-[460px] space-y-2 overflow-y-auto px-1 py-2">
        <div className="text-center text-[10px] text-zinc-500">
          @{username} commented &quot;{keyword || "link"}&quot; on your post
        </div>
        {shown.map((s, i) => {
          if (s.kind === "tap") {
            return (
              <div key={i} className="flex justify-end">
                <div className="max-w-[75%] rounded-2xl bg-[#3797f0] px-3 py-1.5 text-xs text-white">{s.label}</div>
              </div>
            );
          }
          const step = flow.steps.find((x) => x.id === s.stepId);
          if (!step) return null;
          return (
            <div key={i} className="space-y-2">
              {i === 0 && <div className="pl-1 text-[10px] text-zinc-500">Replied to your comment</div>}
              {step.blocks.map((b, bi) => (
                <PreviewBlock key={bi} block={b} username={username} interactive={i === lastStepIndex} onTap={tap} isLastBlock={bi === step.blocks.length - 1} />
              ))}
            </div>
          );
        })}
      </div>
      <div className="mx-1 mb-1 rounded-full border border-zinc-800 px-3 py-1.5 text-[11px] text-zinc-600">Message…</div>
      <p className="px-2 pb-1 text-center text-[10px] text-zinc-500">Tap the buttons here to walk through the chat.</p>
    </div>
  );
}

function PreviewButtons({ buttons, interactive, onTap }: { buttons: FlowButton[]; interactive: boolean; onTap: (label: string, next: string) => void }) {
  return (
    <div className="divide-y divide-zinc-700 border-t border-zinc-700">
      {buttons.map((b, i) => (
        <button
          key={i}
          type="button"
          disabled={!interactive && b.type === "step"}
          onClick={() => b.type === "step" && onTap(b.title, b.next)}
          className="block w-full px-3 py-1.5 text-center text-xs font-medium text-[#3797f0] hover:bg-zinc-800 disabled:cursor-default"
          title={b.type === "step" ? "Sends the next step" : b.url ? `Opens ${b.url} (counted)` : "Opens your campaign link (counted)"}
        >
          {b.title || "Button"}
        </button>
      ))}
    </div>
  );
}

function PreviewImage({ url, className }: { url: string; className: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  if (!url) return <div className={`${className} flex items-center justify-center bg-zinc-800 text-[10px] text-zinc-500`}>No picture</div>;
  if (failed || !url.startsWith("https://")) {
    return (
      <div className={`${className} flex items-center justify-center bg-rose-950/50 px-2 text-center text-[10px] text-rose-300`}>
        Picture didn&apos;t load. Instagram won&apos;t show it either.
      </div>
    );
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt="" className={`${className} object-cover`} onError={() => setFailed(true)} />;
}

function PreviewBlock({
  block,
  username,
  interactive,
  onTap,
  isLastBlock,
}: {
  block: FlowBlock;
  username: string;
  interactive: boolean;
  onTap: (label: string, next: string) => void;
  isLastBlock: boolean;
}) {
  if (block.type === "pause") {
    return <div className="pl-2 text-[10px] italic text-zinc-600">typing… {block.seconds}s</div>;
  }
  if (block.type === "image") {
    return <PreviewImage url={block.url} className="h-40 w-48 rounded-2xl" />;
  }
  if (block.type === "cards") {
    return (
      <div className="flex snap-x gap-2 overflow-x-auto pb-1">
        {block.cards.map((c, i) => (
          <div key={i} className="w-48 flex-none snap-start overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900">
            {c.image_url !== undefined && c.image_url !== "" ? <PreviewImage url={c.image_url} className="h-28 w-full" /> : null}
            <div className="px-3 py-2">
              <div className="text-xs font-semibold text-white">{fillName(c.title, username) || "Card title"}</div>
              {c.subtitle && <div className="text-[11px] text-zinc-400">{fillName(c.subtitle, username)}</div>}
            </div>
            {c.buttons && c.buttons.length > 0 && <PreviewButtons buttons={c.buttons} interactive={interactive} onTap={onTap} />}
          </div>
        ))}
      </div>
    );
  }
  const text = fillName(block.text, username);
  const hasButtons = Boolean(block.buttons?.length);
  return (
    <div className="space-y-1.5">
      <div className={`max-w-[85%] overflow-hidden rounded-2xl bg-zinc-800 ${hasButtons ? "" : ""}`}>
        <div className="whitespace-pre-wrap px-3 py-1.5 text-xs text-zinc-100">{text || <span className="text-zinc-500">Your message</span>}</div>
        {hasButtons && <PreviewButtons buttons={block.buttons!} interactive={interactive} onTap={onTap} />}
      </div>
      {block.quick_replies && block.quick_replies.length > 0 && interactive && isLastBlock && (
        <div className="flex flex-wrap justify-end gap-1">
          {block.quick_replies.map((q, i) => (
            <button
              key={i}
              type="button"
              onClick={() => onTap(q.title, q.next)}
              className="rounded-full border border-[#3797f0] px-2.5 py-1 text-[11px] text-[#3797f0] hover:bg-[#3797f0]/10"
            >
              {q.title || "Reply"}
            </button>
          ))}
          <span className="w-full text-right text-[9px] text-zinc-600">Phone app only</span>
        </div>
      )}
    </div>
  );
}
