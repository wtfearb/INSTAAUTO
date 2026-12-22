"use client";

import { useEffect, useState } from "react";
import type { TenantSettingsRow } from "@/db/types";
import { api, Button, Card, ErrorLine, Field, inputCls, Toggle } from "./ui";

export default function SettingsTab({ account }: { account: { username: string; tokenStatus: string } | null }) {
  const [s, setS] = useState<TenantSettingsRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api<{ settings: TenantSettingsRow }>(`/api/admin/settings`)
      .then((r) => setS(r.settings))
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load settings"));
  }, []);

  const set = <K extends keyof TenantSettingsRow>(k: K, v: TenantSettingsRow[K]) => {
    setSaved(false);
    setS((prev) => (prev ? { ...prev, [k]: v } : prev));
  };

  async function save() {
    if (!s) return;
    setSaving(true);
    setError(null);
    try {
      const r = await api<{ settings: TenantSettingsRow }>(`/api/admin/settings`, {
        method: "PATCH",
        body: JSON.stringify({
          paused: s.paused,
          pace_per_min: Number(s.pace_per_min),
          pace_per_hour: Number(s.pace_per_hour),
          public_reply_enabled: s.public_reply_enabled,
          store_name: s.store_name,
          store_tagline: s.store_tagline,
          logo_url: s.logo_url || null,
          accent_color: s.accent_color,
          support_email: s.support_email || null,
          whatsapp_number: s.whatsapp_number || null,
        }),
      });
      setS(r.settings);
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <Card title="Instagram account">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-zinc-300">
            {account ? (
              <>
                Connected as <span className="font-medium text-white">@{account.username}</span> ({account.tokenStatus.toLowerCase()})
              </>
            ) : (
              "Not connected yet."
            )}
          </p>
          <a
            href="/api/auth/meta/start"
            className="rounded-md border border-indigo-500 bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
          >
            {account ? "Reconnect Instagram" : "Connect Instagram"}
          </a>
        </div>
      </Card>

      <ErrorLine error={error} />
      {s && (
        <>
          <Card title="Sending">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="md:col-span-2 space-y-2">
                <Toggle checked={s.paused} onChange={(v) => set("paused", v)} label="Pause all sending (comments still get recorded)" />
                <Toggle checked={s.public_reply_enabled} onChange={(v) => set("public_reply_enabled", v)} label="Post a public reply under each comment" />
              </div>
              <Field label="DMs per minute" hint="1 to 12. Slower looks more natural.">
                <input type="number" min={1} max={12} className={inputCls} value={s.pace_per_min} onChange={(e) => set("pace_per_min", Number(e.target.value))} />
              </Field>
              <Field label="DMs to comments per hour" hint="90 is a careful start. The rest wait and go out as places free up, oldest first. Higher is faster, but Instagram may block DMs for a while; its own limit is 750. Replies after a button tap don't count.">
                <input type="number" min={1} max={750} className={inputCls} value={s.pace_per_hour} onChange={(e) => set("pace_per_hour", Number(e.target.value))} />
              </Field>
            </div>
          </Card>

          <Card title="Store">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Store name">
                <input className={inputCls} value={s.store_name} onChange={(e) => set("store_name", e.target.value)} />
              </Field>
              <Field label="Tagline">
                <input className={inputCls} value={s.store_tagline} onChange={(e) => set("store_tagline", e.target.value)} />
              </Field>
              <Field label="Logo link (https)">
                <input className={inputCls} value={s.logo_url ?? ""} onChange={(e) => set("logo_url", e.target.value)} />
              </Field>
              <Field label="Accent colour">
                <div className="flex gap-2">
                  <input type="color" value={s.accent_color} onChange={(e) => set("accent_color", e.target.value)} className="h-8 w-10 rounded border border-zinc-700 bg-zinc-950" />
                  <input className={inputCls} value={s.accent_color} onChange={(e) => set("accent_color", e.target.value)} />
                </div>
              </Field>
              <Field label="Support email" hint="Shown to buyers on the order page.">
                <input className={inputCls} value={s.support_email ?? ""} onChange={(e) => set("support_email", e.target.value)} />
              </Field>
              <Field label="WhatsApp number" hint="With country code, like 919876543210. Used for 'Chat on WhatsApp' buttons.">
                <input className={inputCls} value={s.whatsapp_number ?? ""} onChange={(e) => set("whatsapp_number", e.target.value)} />
              </Field>
            </div>
          </Card>

          <div className="flex items-center gap-3">
            <Button kind="primary" disabled={saving} onClick={() => void save()}>
              {saving ? "Saving…" : "Save settings"}
            </Button>
            {saved && <span className="text-xs text-emerald-400">Saved</span>}
          </div>
        </>
      )}
    </div>
  );
}
