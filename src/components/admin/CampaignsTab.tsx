"use client";

import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import type { AutomationRuleRow, MatchType } from "@/db/types";
import type { Flow } from "@/lib/flow";
import { FlowEditor, makeTemplate, PhonePreview, TEMPLATES } from "./FlowEditor";
import { api, Badge, Button, Card, ErrorLine, Field, inputCls, shortText, Toggle } from "./ui";

interface Post {
  media_id: string;
  caption: string | null;
}
interface Product {
  id: string;
  title: string;
  price_paise: number;
}

interface FormState {
  id: string | null;
  name: string;
  media_id: string;
  match_type: MatchType;
  trigger_keyword: string;
  dm_text: string;
  quick_reply_label: string;
  followup_text: string;
  public_replies: string;
  product_id: string;
  destination_url: string;
  auto_send: boolean;
  once_per_user: boolean;
  match_phrases: boolean;
  max_per_hour: string;
  starts_at: string;
  ends_at: string;
  is_active: boolean;
  order_text: string;
  reminder_text: string;
  reminder_minutes: string;
  /** Conversation steps; null is the plain first DM with an optional follow-up. */
  flow: Flow | null;
  /** True while choosing a starting template for a new conversation. */
  picking: boolean;
  /** The conversation, kept while looking at "Plain message", so going back doesn't lose it. */
  kept: Flow | null;
}

const EMPTY: FormState = {
  id: null,
  name: "",
  media_id: "",
  match_type: "CONTAINS",
  trigger_keyword: "",
  dm_text: "Hi {name}! Here's the link you asked for: {link}",
  quick_reply_label: "",
  followup_text: "",
  public_replies: "Sent you a DM!\nCheck your inbox 📩",
  product_id: "",
  destination_url: "",
  auto_send: true,
  once_per_user: true,
  match_phrases: true,
  max_per_hour: "",
  starts_at: "",
  ends_at: "",
  is_active: true,
  order_text: "",
  reminder_text: "",
  reminder_minutes: "60",
  flow: null,
  picking: false,
  kept: null,
};

/** The plain message shown as a one- or two-step chat, so the preview works for both styles. */
function plainAsFlow(f: FormState): Flow {
  const followup = f.followup_text.trim() && f.quick_reply_label.trim();
  const linkNote = f.destination_url.trim() || f.product_id ? (f.dm_text.includes("{link}") ? f.dm_text : `${f.dm_text.trimEnd()}\n\n{link}`) : f.dm_text;
  return {
    version: 1,
    start: "a",
    steps: [
      {
        id: "a",
        blocks: [
          followup
            ? { type: "text", text: linkNote, quick_replies: [{ title: f.quick_reply_label, next: "b" }] }
            : { type: "text", text: linkNote },
        ],
      },
      ...(followup ? [{ id: "b", blocks: [{ type: "text" as const, text: f.followup_text }] }] : []),
    ],
  };
}

function flowSummary(flow: Flow): string {
  const first = flow.steps.find((st) => st.id === flow.start)?.blocks[0];
  if (!first) return "Conversation";
  if (first.type === "text") return first.text.slice(0, 900) || "Conversation";
  if (first.type === "cards") return `[${first.cards.length === 1 ? "card" : `${first.cards.length} cards`}] ${first.cards.map((c) => c.title).join(", ")}`.slice(0, 900);
  return "[picture]";
}

function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromRule(r: AutomationRuleRow): FormState {
  return {
    id: r.id,
    name: r.name ?? "",
    media_id: r.media_id ?? "",
    match_type: r.match_type,
    trigger_keyword: r.trigger_keyword === "*" ? "" : r.trigger_keyword,
    dm_text: r.dm_text,
    quick_reply_label: r.quick_reply_label ?? "",
    followup_text: r.followup_text ?? "",
    public_replies: (r.public_reply_variants ?? []).join("\n"),
    product_id: r.product_id ?? "",
    destination_url: r.destination_url ?? "",
    auto_send: r.auto_send,
    once_per_user: r.once_per_user,
    match_phrases: r.match_phrases,
    max_per_hour: r.max_per_hour ? String(r.max_per_hour) : "",
    starts_at: toLocalInput(r.starts_at),
    ends_at: toLocalInput(r.ends_at),
    is_active: r.is_active,
    order_text: r.order_text ?? "",
    reminder_text: r.reminder_text ?? "",
    reminder_minutes: String(r.reminder_minutes),
    flow: r.flow ?? null,
    picking: false,
    kept: null,
  };
}

export default function CampaignsTab({ storeOn }: { storeOn: boolean }) {
  const [rules, setRules] = useState<AutomationRuleRow[]>([]);
  const [posts, setPosts] = useState<Post[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [form, setForm] = useState<FormState | null>(null);
  const [ordersConnected, setOrdersConnected] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const [r, m] = await Promise.all([
        api<{ rules: AutomationRuleRow[]; ordersConnected: boolean }>(`/api/rules`),
        api<{ media: Post[] }>(`/api/admin/media`).catch(() => ({ media: [] as Post[] })),
      ]);
      setRules(r.rules);
      setOrdersConnected(r.ordersConnected);
      setPosts(m.media);
      const p = await api<{ products: Product[] }>(`/api/admin/products`).catch(() => ({ products: [] as Product[] }));
      setProducts(p.products);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load campaigns");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  async function save() {
    if (!form) return;
    if (form.picking) {
      setError("Pick a template for the conversation first, or choose Plain message.");
      return;
    }
    setSaving(true);
    setError(null);
    const body = {
      name: form.name,
      media_id: form.media_id || null,
      match_type: form.match_type,
      trigger_keyword: form.match_type === "ANY" ? "*" : form.trigger_keyword,
      dm_text: form.flow ? flowSummary(form.flow) : form.dm_text,
      quick_reply_label: form.flow ? null : form.quick_reply_label || null,
      followup_text: form.flow ? null : form.followup_text || null,
      flow: form.flow,
      public_reply_variants: form.public_replies.split("\n").map((s) => s.trim()).filter(Boolean),
      product_id: storeOn ? form.product_id || null : null,
      destination_url: form.destination_url || null,
      auto_send: form.auto_send,
      once_per_user: form.once_per_user,
      match_phrases: form.match_phrases,
      max_per_hour: form.max_per_hour ? Number(form.max_per_hour) : null,
      starts_at: form.starts_at ? new Date(form.starts_at).toISOString() : null,
      ends_at: form.ends_at ? new Date(form.ends_at).toISOString() : null,
      is_active: form.is_active,
      order_text: form.order_text || null,
      reminder_text: form.reminder_text || null,
      reminder_minutes: form.reminder_minutes ? Number(form.reminder_minutes) : null,
    };
    try {
      if (form.id) {
        await api(`/api/rules/${form.id}`, { method: "PATCH", body: JSON.stringify(body) });
      } else {
        await api(`/api/rules`, { method: "POST", body: JSON.stringify(body) });
      }
      setForm(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: string) {
    if (!window.confirm("Delete this campaign? Comments already sent stay in the history.")) return;
    setError(null);
    try {
      await api(`/api/rules/${id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
    }
  }

  async function toggleActive(r: AutomationRuleRow) {
    setError(null);
    try {
      await api(`/api/rules/${r.id}`, { method: "PATCH", body: JSON.stringify({ is_active: !r.is_active }) });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Update failed");
    }
  }

  /** Opens or closes the form; what was wrong before has nothing to do with what comes next. */
  function show(next: FormState | null) {
    setError(null);
    setForm(next);
  }

  const postLabel = (id: string | null) => {
    if (!id) return "All watched posts";
    const p = posts.find((x) => x.media_id === id);
    return p ? shortText(p.caption, 40) || id : id;
  };

  return (
    <div className="space-y-4">
      <ErrorLine error={error} />
      {form ? (
        <Card title={form.id ? "Edit campaign" : "New campaign"}>
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Name">
              <input className={inputCls} value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="Diwali guide" />
            </Field>
            <Field label="Post">
              <select className={inputCls} value={form.media_id} onChange={(e) => set("media_id", e.target.value)}>
                <option value="">All watched posts</option>
                {posts.map((p) => (
                  <option key={p.media_id} value={p.media_id}>
                    {shortText(p.caption, 60) || p.media_id}
                  </option>
                ))}
                {/* An older post, or one deleted on Instagram: still this campaign's post. */}
                {form.media_id && !posts.some((p) => p.media_id === form.media_id) && (
                  <option value={form.media_id}>Post {form.media_id}</option>
                )}
              </select>
            </Field>
            <Field label="When a comment">
              <select className={inputCls} value={form.match_type} onChange={(e) => set("match_type", e.target.value as MatchType)}>
                <option value="CONTAINS">contains the word</option>
                <option value="EXACT">is exactly</option>
                <option value="STARTS_WITH">starts with</option>
                <option value="ANY">is anything (every comment)</option>
                <option value="REGEX">matches a pattern (advanced)</option>
              </select>
            </Field>
            {form.match_type !== "ANY" && (
              <Field label="Keyword" hint="Whole words. Capitals, emoji and small slips like lnik don't matter. For several, put commas between them: link, price">
                <input className={inputCls} value={form.trigger_keyword} onChange={(e) => set("trigger_keyword", e.target.value)} placeholder="link" />
              </Field>
            )}
            <div className="md:col-span-2">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-zinc-300">DM style</span>
                <button
                  type="button"
                  onClick={() => setForm((f) => (f ? { ...f, flow: null, picking: false, kept: f.flow ?? f.kept } : f))}
                  className={`rounded-full border px-3 py-1 text-xs ${!form.flow && !form.picking ? "border-indigo-500 bg-indigo-600/30 text-white" : "border-zinc-700 text-zinc-300"}`}
                >
                  Plain message
                </button>
                <button
                  type="button"
                  onClick={() => setForm((f) => (f ? { ...f, flow: f.flow ?? f.kept, picking: !f.flow && !f.kept } : f))}
                  className={`rounded-full border px-3 py-1 text-xs ${form.flow || form.picking ? "border-indigo-500 bg-indigo-600/30 text-white" : "border-zinc-700 text-zinc-300"}`}
                >
                  Conversation (buttons, cards, steps)
                </button>
              </div>
              {form.picking && !form.flow && (
                <div className="mb-3 grid gap-2 sm:grid-cols-3">
                  {TEMPLATES.map((t) => (
                    <button
                      key={t.kind}
                      type="button"
                      onClick={() => {
                        setError(null);
                        setForm((f) => (f ? { ...f, flow: makeTemplate(t.kind), picking: false } : f));
                      }}
                      className="rounded-lg border border-zinc-700 bg-zinc-900 p-3 text-left hover:border-indigo-500"
                    >
                      <div className="text-sm font-medium text-white">{t.title}</div>
                      <div className="mt-0.5 text-[11px] text-zinc-400">{t.about}</div>
                    </button>
                  ))}
                </div>
              )}
              <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
                <div className="space-y-4">
                  {form.flow ? (
                    <FlowEditor
                      flow={form.flow}
                      onChange={(fl) => set("flow", fl)}
                      hasCampaignLink={Boolean(form.destination_url.trim() || (storeOn && form.product_id))}
                    />
                  ) : (
                    !form.picking && (
                      <div className="grid gap-4 md:grid-cols-2">
                        <div className="md:col-span-2">
              <Field label="First DM" hint="{name} is their username. {link} is the tracked link to where buyers go; it's added at the end if you leave it out.">
                <textarea rows={3} className={inputCls} value={form.dm_text} onChange={(e) => set("dm_text", e.target.value)} />
              </Field>
            </div>
            <Field label="Button label (optional)" hint="Up to 20 characters. Needed if you add a follow-up.">
              <input className={inputCls} maxLength={20} value={form.quick_reply_label} onChange={(e) => set("quick_reply_label", e.target.value)} placeholder="Send details" />
            </Field>
            <div className="md:col-span-2">
              <Field label="Follow-up message (optional)" hint="Sent when they tap the button or reply yes.">
                <textarea rows={2} className={inputCls} value={form.followup_text} onChange={(e) => set("followup_text", e.target.value)} />
              </Field>
            </div>
                      </div>
                    )
                  )}
                </div>
                {!form.picking && (
                  <div className="lg:sticky lg:top-4 lg:self-start">
                    <p className="mb-1.5 text-center text-[11px] text-zinc-400">How the DM will look</p>
                    <PhonePreview flow={form.flow ?? plainAsFlow(form)} keyword={form.match_type === "ANY" ? "" : form.trigger_keyword} />
                  </div>
                )}
              </div>
            </div>
            <Field label="Where buyers go" hint="Your website page, or a WhatsApp number like 919876543210. The DM link opens it, and clicks are counted.">
              <input className={inputCls} value={form.destination_url} onChange={(e) => set("destination_url", e.target.value)} placeholder="https://yourshop.in/hampers or 919876543210" />
            </Field>
            {storeOn && (
            <Field label="Product to link" hint={products.length ? "A product link is used instead of the page above." : "Add products in the Products tab."}>
              <select className={inputCls} value={form.product_id} onChange={(e) => set("product_id", e.target.value)}>
                <option value="">No product link</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} (₹{(p.price_paise / 100).toFixed(0)})
                  </option>
                ))}
              </select>
            </Field>
            )}
            <div className="md:col-span-2">
              <Field label="Public replies under the comment" hint="One per line; one is picked at random. Leave empty for none.">
                <textarea rows={2} className={inputCls} value={form.public_replies} onChange={(e) => set("public_replies", e.target.value)} />
              </Field>
            </div>
            <div className="space-y-3 rounded-lg border border-zinc-800 p-3 md:col-span-2">
              <div>
                <p className="text-sm font-medium text-white">After they open your website</p>
                <p className="text-[11px] text-zinc-500">
                  Instagram allows these only if the person tapped a button like “See details” or wrote to you in the last 24 hours. They don&apos;t work with a WhatsApp link.
                </p>
                {!ordersConnected && (
                  <p className="mt-1 text-xs text-amber-300">Your website isn&apos;t connected yet, so these messages won&apos;t be sent. ORDER_API_SECRET is missing in Vercel.</p>
                )}
              </div>
              <Field label="Thank-you after an order" hint="Sent once per order. {name} is their username, {items} what they bought, {order} the order number. Leave empty for none.">
                <textarea rows={2} className={inputCls} value={form.order_text} onChange={(e) => set("order_text", e.target.value)} placeholder="Thank you for your order, {name}! 🙏 {items} is confirmed. Order no. {order}." />
              </Field>
              <Field label="Reminder if they didn’t order" hint="Sent once, with a “Complete my order” button back to the same page. Leave empty for none.">
                <textarea rows={2} className={inputCls} value={form.reminder_text} onChange={(e) => set("reminder_text", e.target.value)} placeholder="Hi {name}, you haven't completed your purchase yet." />
              </Field>
              <Field label="Minutes to wait before the reminder" hint="Counted from when they last opened the link. 1 to 1380 (23 hours).">
                <input type="number" min={1} max={1380} className={inputCls} value={form.reminder_minutes} onChange={(e) => set("reminder_minutes", e.target.value)} />
              </Field>
            </div>
            <Field label="Most DMs per hour for this campaign" hint="Empty means the account limit in Settings.">
              <input type="number" min={1} max={750} className={inputCls} value={form.max_per_hour} onChange={(e) => set("max_per_hour", e.target.value)} />
            </Field>
            <div />
            <Field label="Starts (optional)">
              <input type="datetime-local" className={inputCls} value={form.starts_at} onChange={(e) => set("starts_at", e.target.value)} />
            </Field>
            <Field label="Ends (optional)">
              <input type="datetime-local" className={inputCls} value={form.ends_at} onChange={(e) => set("ends_at", e.target.value)} />
            </Field>
            <div className="space-y-2 md:col-span-2">
              <Toggle checked={form.auto_send} onChange={(v) => set("auto_send", v)} label="Send automatically (off: comments wait for your approval)" />
              {form.match_type !== "ANY" && (
                <Toggle checked={form.match_phrases} onChange={(v) => set("match_phrases", v)} label="Also answer comments that ask for it in other words, like “i want it”, “send me” or “kaha milega”" />
              )}
              <Toggle checked={form.once_per_user} onChange={(v) => set("once_per_user", v)} label="Only one DM per person for this campaign" />
              <Toggle checked={form.is_active} onChange={(v) => set("is_active", v)} label="Campaign is on" />
            </div>
          </div>
          <div className="mt-4 flex gap-2">
            <Button kind="primary" disabled={saving} onClick={() => void save()}>
              {saving ? "Saving…" : "Save campaign"}
            </Button>
            <Button onClick={() => show(null)}>Cancel</Button>
          </div>
        </Card>
      ) : (
        <Card
          title="Campaigns"
          actions={
            <Button kind="primary" onClick={() => show({ ...EMPTY })}>
              <Plus className="h-3.5 w-3.5" /> New campaign
            </Button>
          }
        >
          <div className="divide-y divide-zinc-800">
            {rules.map((r) => (
              <div key={r.id} className="flex items-start justify-between gap-3 py-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-white">{r.name || r.trigger_keyword}</span>
                    <Badge status={r.is_active ? "ACTIVE" : "SKIPPED"} />
                    {!r.auto_send && <Badge status="AWAITING_APPROVAL" />}
                  </div>
                  <p className="text-xs text-zinc-400">
                    {r.match_type === "ANY" ? "Any comment" : `${r.match_type.toLowerCase().replace("_", " ")} "${r.trigger_keyword}"`} on{" "}
                    {postLabel(r.media_id)}
                    {r.product_id ? " · with product link" : r.destination_url ? " · with link" : ""}
                    {r.flow ? ` · conversation, ${r.flow.steps.length} step${r.flow.steps.length === 1 ? "" : "s"}` : r.followup_text ? " · with follow-up" : ""}
                    {r.order_text ? " · thank-you after an order" : ""}
                    {r.reminder_text ? ` · reminder after ${r.reminder_minutes} min` : ""}
                  </p>
                  <p className="text-xs text-zinc-500">{shortText(r.dm_text, 100)}</p>
                </div>
                <div className="flex flex-none gap-1.5">
                  <Button onClick={() => void toggleActive(r)}>{r.is_active ? "Turn off" : "Turn on"}</Button>
                  <Button label="Edit" onClick={() => show(fromRule(r))}>
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button label="Delete" kind="danger" onClick={() => void remove(r.id)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))}
            {rules.length === 0 && <p className="py-4 text-sm text-zinc-500">No campaigns yet.</p>}
          </div>
        </Card>
      )}
    </div>
  );
}
