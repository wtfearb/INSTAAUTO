"use client";

import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Plus } from "lucide-react";
import { api, Button, Card, ErrorLine, Field, inputCls, Toggle } from "./ui";

type Product = {
  id: string;
  slug: string;
  title: string;
  subtitle: string;
  description: string;
  image_url: string | null;
  price_paise: number;
  compare_at_paise: number | null;
  delivery_type: "DIGITAL" | "WHATSAPP" | "MANUAL";
  delivery_url: string | null;
  delivery_note: string;
  is_active: boolean;
  orders_paid: number;
  revenue_paise: number;
};

type Form = {
  title: string;
  slug: string;
  subtitle: string;
  description: string;
  image_url: string;
  price: string;
  compare_at: string;
  delivery_type: Product["delivery_type"];
  delivery_url: string;
  delivery_note: string;
  is_active: boolean;
};

const EMPTY: Form = {
  title: "",
  slug: "",
  subtitle: "",
  description: "",
  image_url: "",
  price: "",
  compare_at: "",
  delivery_type: "DIGITAL",
  delivery_url: "",
  delivery_note: "",
  is_active: true,
};

const rupees = (p: number | null) => (p == null ? "" : String(p / 100));
export const inr = (p: number) => `₹${(p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

function toForm(p: Product): Form {
  return {
    title: p.title,
    slug: p.slug,
    subtitle: p.subtitle,
    description: p.description,
    image_url: p.image_url ?? "",
    price: rupees(p.price_paise),
    compare_at: rupees(p.compare_at_paise),
    delivery_type: p.delivery_type,
    delivery_url: p.delivery_url ?? "",
    delivery_note: p.delivery_note,
    is_active: p.is_active,
  };
}

export default function ProductsTab() {
  const [products, setProducts] = useState<Product[]>([]);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api<{ products: Product[] }>(`/api/admin/products`);
      setProducts(r.products);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load products");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const body = { ...form, image_url: form.image_url || null, delivery_url: form.delivery_url || null, compare_at: form.compare_at || null };
      if (editing === "new") await api(`/api/admin/products`, { method: "POST", body: JSON.stringify(body) });
      else await api(`/api/admin/products/${editing}`, { method: "PATCH", body: JSON.stringify(body) });
      setEditing(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function remove(p: Product) {
    if (!confirm(`Remove "${p.title}"? Products with orders are hidden instead, so your order history stays.`)) return;
    setError(null);
    try {
      await api(`/api/admin/products/${p.id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Remove failed");
    }
  }

  return (
    <div className="space-y-4">
      <ErrorLine error={error} />
      {editing && (
        <Card title={editing === "new" ? "New product" : "Edit product"}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Title">
              <input className={inputCls} value={form.title} onChange={(e) => set("title", e.target.value)} />
            </Field>
            <Field label="Link name" hint="Shown in the address, like /p/reels-course. Leave empty to make one from the title.">
              <input className={inputCls} value={form.slug} onChange={(e) => set("slug", e.target.value)} />
            </Field>
            <Field label="Price (₹)">
              <input className={inputCls} inputMode="decimal" value={form.price} onChange={(e) => set("price", e.target.value)} />
            </Field>
            <Field label="Original price (₹)" hint="Optional. Shown crossed out with the discount.">
              <input className={inputCls} inputMode="decimal" value={form.compare_at} onChange={(e) => set("compare_at", e.target.value)} />
            </Field>
            <Field label="Short line under the title">
              <input className={inputCls} value={form.subtitle} onChange={(e) => set("subtitle", e.target.value)} />
            </Field>
            <Field label="Image link" hint="Optional, starting with https://">
              <input className={inputCls} value={form.image_url} onChange={(e) => set("image_url", e.target.value)} />
            </Field>
          </div>
          <div className="mt-3 space-y-3">
            <Field label="Description">
              <textarea className={`${inputCls} min-h-24`} value={form.description} onChange={(e) => set("description", e.target.value)} />
            </Field>
            <Field label="How buyers get it">
              <select className={inputCls} value={form.delivery_type} onChange={(e) => set("delivery_type", e.target.value as Form["delivery_type"])}>
                <option value="DIGITAL">Link shown right after payment (course, ebook, file)</option>
                <option value="WHATSAPP">On WhatsApp (buyer taps to message you)</option>
                <option value="MANUAL">I&apos;ll contact them (physical items, sessions)</option>
              </select>
            </Field>
            {form.delivery_type === "DIGITAL" && (
              <Field label="Download or access link" hint="Only shown to buyers after their payment is confirmed.">
                <input className={inputCls} value={form.delivery_url} onChange={(e) => set("delivery_url", e.target.value)} />
              </Field>
            )}
            <Field label="Note after payment" hint="Optional, e.g. 'Delivery in 3 to 5 days'.">
              <textarea className={inputCls} value={form.delivery_note} onChange={(e) => set("delivery_note", e.target.value)} />
            </Field>
            <Toggle checked={form.is_active} onChange={(v) => set("is_active", v)} label="On sale" />
            <div className="flex gap-2">
              <Button kind="primary" disabled={busy} onClick={() => void save()}>Save</Button>
              <Button onClick={() => { setError(null); setEditing(null); }}>Cancel</Button>
            </div>
          </div>
        </Card>
      )}
      <Card
        title="Products"
        actions={
          !editing && (
            <Button kind="primary" onClick={() => { setForm(EMPTY); setEditing("new"); }}>
              <Plus className="h-3.5 w-3.5" /> Add product
            </Button>
          )
        }
      >
        {products.length === 0 ? (
          <p className="text-sm text-zinc-400">No products yet. Add one, then pick it in a campaign so the first DM carries its link.</p>
        ) : (
          <ul className="divide-y divide-zinc-800">
            {products.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-white">
                    {p.title} {!p.is_active && <span className="text-xs text-zinc-500">(hidden)</span>}
                  </p>
                  <p className="text-xs text-zinc-400">
                    {inr(p.price_paise)} · {p.orders_paid} paid · {inr(p.revenue_paise)} earned · /p/{p.slug}
                  </p>
                </div>
                <a className="text-xs text-indigo-300 underline" href={`/p/${p.slug}`} target="_blank" rel="noreferrer">
                  <ExternalLink className="inline h-3 w-3" /> View
                </a>
                <Button onClick={() => { setForm(toForm(p)); setEditing(p.id); }}>Edit</Button>
                <Button kind="danger" onClick={() => void remove(p)}>Remove</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
