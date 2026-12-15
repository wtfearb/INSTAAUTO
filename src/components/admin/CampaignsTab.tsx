"use client";

import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import type { AutomationRuleRow, MatchType } from "@/db/types";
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
  max_per_hour: string;
  starts_at: string;
  ends_at: string;
  is_active: boolean;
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
  max_per_hour: "",
  starts_at: "",
  ends_at: "",
  is_active: true,
};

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
    max_per_hour: r.max_per_hour ? String(r.max_per_hour) : "",
    starts_at: toLocalInput(r.starts_at),
    ends_at: toLocalInput(r.ends_at),
    is_active: r.is_active,
  };
}

export default function CampaignsTab({ storeOn }: { storeOn: boolean }) {
  const [rules, setRules] = useState<AutomationRuleRow[]>([]);
  const [posts, setPosts] = useState<Post[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [form, setForm] = useState<FormState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const [r, m] = await Promise.all([
        api<{ rules: AutomationRuleRow[] }>(`/api/rules`),
        api<{ media: Post[] }>(`/api/admin/media`).catch(() => ({ media: [] as Post[] })),
      ]);
      setRules(r.rules);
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
    setSaving(true);
    setError(null);
    const body = {
      name: form.name,
      media_id: form.media_id || null,
      match_type: form.match_type,
      trigger_keyword: form.match_type === "ANY" ? "*" : form.trigger_keyword,
      dm_text: form.dm_text,
      quick_reply_label: form.quick_reply_label || null,
      followup_text: form.followup_text || null,
      public_reply_variants: form.public_replies.split("\n").map((s) => s.trim()).filter(Boolean),
      product_id: storeOn ? form.product_id || null : null,
      destination_url: form.destination_url || null,
      auto_send: form.auto_send,
      once_per_user: form.once_per_user,
      max_per_hour: form.max_per_hour ? Number(form.max_per_hour) : null,
      starts_at: form.starts_at ? new Date(form.starts_at).toISOString() : null,
      ends_at: form.ends_at ? new Date(form.ends_at).toISOString() : null,
      is_active: form.is_active,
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
    try {
      await api(`/api/rules/${id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
    }
  }

  async function toggleActive(r: AutomationRuleRow) {
    try {
      await api(`/api/rules/${r.id}`, { method: "PATCH", body: JSON.stringify({ is_active: !r.is_active }) });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Update failed");
    }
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
              <Field label="Keyword" hint="Not case-sensitive. Separate several with commas if your pattern allows.">
                <input className={inputCls} value={form.trigger_keyword} onChange={(e) => set("trigger_keyword", e.target.value)} placeholder="link" />
              </Field>
            )}
            <div className="md:col-span-2">
              <Field label="First DM" hint="{name} is their username. {link} is the tracked link to where buyers go; it's added at the end if you leave it out.">
                <textarea rows={3} className={inputCls} value={form.dm_text} onChange={(e) => set("dm_text", e.target.value)} />
              </Field>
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
            <Field label="Button label (optional)" hint="Up to 20 characters. Needed if you add a follow-up.">
              <input className={inputCls} maxLength={20} value={form.quick_reply_label} onChange={(e) => set("quick_reply_label", e.target.value)} placeholder="Send details" />
            </Field>
            <div className="md:col-span-2">
              <Field label="Follow-up message (optional)" hint="Sent when they tap the button or reply yes.">
                <textarea rows={2} className={inputCls} value={form.followup_text} onChange={(e) => set("followup_text", e.target.value)} />
              </Field>
            </div>
            <div className="md:col-span-2">
              <Field label="Public replies under the comment" hint="One per line; one is picked at random. Leave empty for none.">
                <textarea rows={2} className={inputCls} value={form.public_replies} onChange={(e) => set("public_replies", e.target.value)} />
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
              <Toggle checked={form.once_per_user} onChange={(v) => set("once_per_user", v)} label="Only one DM per person for this campaign" />
              <Toggle checked={form.is_active} onChange={(v) => set("is_active", v)} label="Campaign is on" />
            </div>
          </div>
          <div className="mt-4 flex gap-2">
            <Button kind="primary" disabled={saving} onClick={() => void save()}>
              {saving ? "Saving…" : "Save campaign"}
            </Button>
            <Button onClick={() => setForm(null)}>Cancel</Button>
          </div>
        </Card>
      ) : (
        <Card
          title="Campaigns"
          actions={
            <Button kind="primary" onClick={() => setForm({ ...EMPTY })}>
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
                    {r.followup_text ? " · with follow-up" : ""}
                  </p>
                  <p className="text-xs text-zinc-500">{shortText(r.dm_text, 100)}</p>
                </div>
                <div className="flex flex-none gap-1.5">
                  <Button onClick={() => void toggleActive(r)}>{r.is_active ? "Turn off" : "Turn on"}</Button>
                  <Button onClick={() => setForm(fromRule(r))}>
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button kind="danger" onClick={() => void remove(r.id)}>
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
