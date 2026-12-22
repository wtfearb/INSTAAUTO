"use client";

import { useCallback, useEffect, useState } from "react";
import { STATUS_LABEL, STEPS, type StepStatus } from "@/lib/client-steps";
import { api, Badge, Button, Card, ErrorLine, Field, inputCls, timeAgo } from "./ui";

interface Step {
  step: number;
  status: StepStatus;
  note: string | null;
  due_on: string | null;
}
interface Client {
  id: string;
  business_name: string;
  contact_name: string;
  email: string;
  phone: string | null;
  instagram_handle: string;
  sells: string;
  busiest_post_comments: number | null;
  destination: string | null;
  price_note: string | null;
  monthly_price_paise: number | null;
  next_bill_on: string | null;
  status: string;
  tenant_id: string | null;
  created_at: string;
  source: { username: string | null; rule_name: string | null; media_id: string | null } | null;
  steps: Step[];
}
interface Tenant {
  id: string;
  ig_username: string | null;
}

const CLIENT_STATUSES = ["REQUESTED", "ONBOARDING", "LIVE", "PAUSED", "CLOSED"];
const STEP_STATUSES: StepStatus[] = ["NOT_STARTED", "WAITING_ON_CLIENT", "WAITING_ON_US", "DONE"];

/** Admin view of client start requests and their setup trackers (what the client sees on /account). */
export default function ClientsTab() {
  const [clients, setClients] = useState<Client[]>([]);
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ clients: Client[]; tenants: Tenant[] }>(`/api/admin/clients`);
      setClients(r.clients);
      setTenants(r.tenants);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load clients");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** True when it was saved. */
  async function patchClient(id: string, body: Record<string, unknown>): Promise<boolean> {
    setError(null);
    try {
      await api(`/api/admin/clients/${id}`, { method: "PATCH", body: JSON.stringify(body) });
      await load();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
      return false;
    }
  }

  async function patchStep(id: string, step: number, body: Record<string, unknown>) {
    setError(null);
    try {
      await api(`/api/admin/clients/${id}/steps/${step}`, { method: "PATCH", body: JSON.stringify(body) });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    }
  }

  return (
    <div className="space-y-4">
      <ErrorLine error={error} />
      {clients.length === 0 && (
        <Card>
          <p className="text-sm text-zinc-400">No start requests yet. They arrive from the Ask to get started form on the public page.</p>
        </Card>
      )}
      {clients.map((c) => {
        const done = c.steps.filter((s) => s.status === "DONE").length;
        return (
          <Card
            key={c.id}
            title={`${c.business_name} (@${c.instagram_handle})`}
            actions={
              <div className="flex items-center gap-2">
                <Badge status={c.status} />
                <span className="text-xs text-zinc-400">{done}/7 steps</span>
                <Button onClick={() => setOpen(open === c.id ? null : c.id)}>{open === c.id ? "Close" : "Open"}</Button>
              </div>
            }
          >
            <p className="text-xs text-zinc-400">
              {c.contact_name} · {c.email}
              {c.phone ? ` · ${c.phone}` : ""} · sells {c.sells}
              {c.busiest_post_comments ? ` · about ${c.busiest_post_comments} comments on a busy post` : ""} · asked {timeAgo(c.created_at)}
            </p>
            {c.destination && <p className="mt-1 text-xs text-zinc-400">Buyers go to {c.destination}</p>}
            <p className="mt-1 text-xs text-zinc-400">
              {c.source
                ? `Came from an Instagram DM${c.source.username ? ` to @${c.source.username}` : ""}${c.source.rule_name ? `, campaign ${c.source.rule_name}` : ""}${c.source.media_id ? `, post ${c.source.media_id}` : ""}`
                : "Came directly, not from a DM link"}
            </p>
            {open === c.id && (
              <div className="mt-4 space-y-4">
                <ClientSettings client={c} tenants={tenants} onSave={(b) => patchClient(c.id, b)} />
                <div className="space-y-2">
                  {STEPS.map((def) => {
                    const s = c.steps.find((x) => x.step === def.step);
                    return (
                      <StepEditor
                        key={def.step}
                        title={`${def.step}. ${def.title}`}
                        step={s ?? { step: def.step, status: "NOT_STARTED", note: null, due_on: null }}
                        onSave={(b) => patchStep(c.id, def.step, b)}
                      />
                    );
                  })}
                </div>
              </div>
            )}
          </Card>
        );
      })}
    </div>
  );
}

function ClientSettings({
  client,
  tenants,
  onSave,
}: {
  client: Client;
  tenants: Tenant[];
  onSave: (b: Record<string, unknown>) => Promise<boolean>;
}) {
  const [status, setStatus] = useState(client.status);
  const [price, setPrice] = useState(client.monthly_price_paise != null ? String(client.monthly_price_paise / 100) : "");
  const [note, setNote] = useState(client.price_note ?? "");
  const [bill, setBill] = useState(client.next_bill_on ?? "");
  const [tenant, setTenant] = useState(client.tenant_id ?? "");
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    setSaved(false);
    const ok = await onSave({
      status,
      tenant_id: tenant || null,
      monthly_price_paise: price === "" ? null : Math.round(Number(price) * 100),
      next_bill_on: bill || null,
      price_note: note || null,
    });
    setSaved(ok);
    setSaving(false);
  }

  return (
    <div onChange={() => setSaved(false)} className="grid gap-3 rounded-lg border border-zinc-800 p-3 md:grid-cols-2">
      <Field label="Client status">
        <select className={inputCls} value={status} onChange={(e) => setStatus(e.target.value)}>
          {CLIENT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.charAt(0) + s.slice(1).toLowerCase()}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Instagram account it runs on" hint="Link this once their Instagram is connected.">
        <select className={inputCls} value={tenant} onChange={(e) => setTenant(e.target.value)}>
          <option value="">Not linked yet</option>
          {tenants.map((t) => (
            <option key={t.id} value={t.id}>
              @{t.ig_username || t.id.slice(0, 8)}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Monthly price in ₹" hint="Leave empty while the price is agreed on a call.">
        <input type="number" min={0} className={inputCls} value={price} onChange={(e) => setPrice(e.target.value)} />
      </Field>
      <Field label="Next bill date">
        <input type="date" className={inputCls} value={bill} onChange={(e) => setBill(e.target.value)} />
      </Field>
      <div className="md:col-span-2">
        <Field label="Price note the client sees" hint="For example: free pilot until 15 January, then ₹749 a month.">
          <input className={inputCls} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      <div className="flex items-center gap-3">
        <Button kind="primary" disabled={saving} onClick={() => void save()}>
          Save client
        </Button>
        {saved && <span className="text-xs text-emerald-400">Saved</span>}
      </div>
    </div>
  );
}

function StepEditor({ title, step, onSave }: { title: string; step: Step; onSave: (b: Record<string, unknown>) => void }) {
  const [status, setStatus] = useState<StepStatus>(step.status);
  const [note, setNote] = useState(step.note ?? "");
  const [due, setDue] = useState(step.due_on ?? "");
  const changed = status !== step.status || note !== (step.note ?? "") || due !== (step.due_on ?? "");

  return (
    <div className="grid items-end gap-2 rounded-lg border border-zinc-800 p-3 md:grid-cols-[1.2fr_1fr_1.6fr_0.9fr_auto]">
      <p className="text-sm text-zinc-200">{title}</p>
      <select aria-label={`Status of step ${step.step}`} className={inputCls} value={status} onChange={(e) => setStatus(e.target.value as StepStatus)}>
        {STEP_STATUSES.map((s) => (
          <option key={s} value={s}>
            {STATUS_LABEL[s]}
          </option>
        ))}
      </select>
      <input className={inputCls} maxLength={300} placeholder="Note the client sees" value={note} onChange={(e) => setNote(e.target.value)} />
      <input type="date" aria-label={`Step ${step.step} done by`} className={inputCls} value={due} onChange={(e) => setDue(e.target.value)} />
      <Button disabled={!changed} onClick={() => onSave({ status, note: note || null, due_on: due || null })}>
        Save
      </Button>
    </div>
  );
}
