"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { api, Card, ErrorLine, timeAgo, useNewest } from "./ui";

interface Health {
  account: { username: string };
  token: { status: string; daysLeft: number | null };
  selectedPosts: number;
  lastPolledAt: string | null;
  jobs: Record<string, number>;
  paused: boolean;
  warnings: string[];
}

interface Funnel {
  totals: Record<string, number>;
  revenue_paise: number;
  campaigns: Array<{
    rule_id: string;
    name: string;
    COMMENT: number;
    DM_SENT: number;
    LINK_CLICK: number;
    LEAD: number;
    CHECKOUT_STARTED: number;
    PAID: number;
    revenue_paise: number;
  }>;
  daily: Array<{ day: string; COMMENT: number; DM_SENT: number; LINK_CLICK: number; PAID: number }>;
}

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : "–");

export default function OverviewTab({ storeOn }: { storeOn: boolean }) {
  const [health, setHealth] = useState<Health | null>(null);
  const [funnel, setFunnel] = useState<Funnel | null>(null);
  const [days, setDays] = useState(7);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);

  const newest = useNewest();

  const load = useCallback(async () => {
    const isNewest = newest();
    try {
      const [h, f] = await Promise.all([
        api<Health>(`/api/admin/health`),
        api<Funnel>(`/api/admin/funnel?days=${days}`),
      ]);
      if (!isNewest()) return;
      setHealth(h);
      setFunnel(f);
      setError(null);
      setUpdatedAt(new Date().toISOString());
    } catch (e) {
      if (isNewest()) setError(e instanceof Error ? e.message : "Failed to load");
    }
  }, [days, newest]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, [load]);

  const t = funnel?.totals ?? {};
  const steps = [
    { label: "Comments", value: t.COMMENT ?? 0 },
    { label: "DMs sent", value: t.DM_SENT ?? 0 },
    { label: "Link clicks", value: t.LINK_CLICK ?? 0 },
    ...(storeOn
      ? [
          { label: "Checkouts", value: t.CHECKOUT_STARTED ?? 0 },
          { label: "Paid", value: t.PAID ?? 0 },
        ]
      : [{ label: "Sign-ups", value: t.LEAD ?? 0 }]),
  ];
  const maxDaily = Math.max(1, ...(funnel?.daily ?? []).map((d) => Math.max(d.COMMENT, d.DM_SENT)));

  return (
    <div className="space-y-4">
      <ErrorLine error={error} />
      {health && (
        <Card title="Status">
          {health.warnings.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-emerald-300">
              <CheckCircle2 className="h-4 w-4" /> Everything looks fine. @{health.account.username}, {health.selectedPosts} posts
              watched, last checked {timeAgo(health.lastPolledAt)}.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {health.warnings.map((w) => (
                <li key={w} className="flex items-start gap-2 text-sm text-amber-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 flex-none" />
                  <span>
                    {w}{" "}
                    {w.includes("in Settings") && (
                      <a href="#settings" className="underline hover:text-white">
                        Open Settings
                      </a>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      <Card
        title="Funnel"
        actions={
          <select
            aria-label="Period"
            className="rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-200"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            <option value={1}>Last 24 hours</option>
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
          </select>
        }
      >
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {steps.map((s, i) => (
            <div key={s.label} className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-3">
              <p className="text-[11px] text-zinc-500">{s.label}</p>
              <p className="text-xl font-semibold text-white">{s.value.toLocaleString("en-IN")}</p>
              {i > 0 && <p className="text-[11px] text-zinc-500">{pct(s.value, steps[i - 1]!.value)} of previous</p>}
            </div>
          ))}
          <div className="rounded-lg border border-emerald-800/60 bg-emerald-950/30 p-3">
            <p className="text-[11px] text-emerald-400">Revenue</p>
            <p className="text-xl font-semibold text-emerald-200">{rupees(funnel?.revenue_paise ?? 0)}</p>
          </div>
        </div>

        {funnel && funnel.daily.length > 0 && (
          <div className="mt-4">
            <p className="mb-2 text-[11px] text-zinc-500">Per day: comments (grey) and DMs sent (indigo)</p>
            <div className="flex h-28 items-end gap-1">
              {funnel.daily.map((d) => (
                <div key={d.day} className="flex flex-1 flex-col items-center gap-1" title={`${d.day}: ${d.COMMENT} comments, ${d.DM_SENT} DMs, ${d.LINK_CLICK} clicks, ${d.PAID} paid`}>
                  <div className="flex h-24 w-full items-end gap-0.5">
                    <div className="flex-1 rounded-t bg-zinc-600" style={{ height: `${(d.COMMENT / maxDaily) * 100}%` }} />
                    <div className="flex-1 rounded-t bg-indigo-500" style={{ height: `${(d.DM_SENT / maxDaily) * 100}%` }} />
                  </div>
                  <span className="text-[10px] text-zinc-500">{d.day.slice(5)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </Card>

      <Card title="By campaign">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-zinc-500">
              <tr>
                <th className="py-1.5 pr-3 font-medium">Campaign</th>
                <th className="py-1.5 pr-3 font-medium">Comments</th>
                <th className="py-1.5 pr-3 font-medium">DMs</th>
                <th className="py-1.5 pr-3 font-medium">Clicks</th>
                {storeOn ? (
                  <>
                    <th className="py-1.5 pr-3 font-medium">Paid</th>
                    <th className="py-1.5 font-medium">Revenue</th>
                  </>
                ) : (
                  <th className="py-1.5 font-medium">Sign-ups</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800 text-zinc-200">
              {(funnel?.campaigns ?? []).map((c) => (
                <tr key={c.rule_id}>
                  <td className="py-1.5 pr-3">{c.name}</td>
                  <td className="py-1.5 pr-3">{c.COMMENT}</td>
                  <td className="py-1.5 pr-3">{c.DM_SENT}</td>
                  <td className="py-1.5 pr-3">
                    {c.LINK_CLICK} <span className="text-zinc-500">({pct(c.LINK_CLICK, c.DM_SENT)})</span>
                  </td>
                  {storeOn ? (
                    <>
                      <td className="py-1.5 pr-3">
                        {c.PAID} <span className="text-zinc-500">({pct(c.PAID, c.LINK_CLICK)})</span>
                      </td>
                      <td className="py-1.5">{rupees(c.revenue_paise)}</td>
                    </>
                  ) : (
                    <td className="py-1.5">
                      {c.LEAD ?? 0} <span className="text-zinc-500">({pct(c.LEAD ?? 0, c.LINK_CLICK)})</span>
                    </td>
                  )}
                </tr>
              ))}
              {(funnel?.campaigns ?? []).length === 0 && (
                <tr>
                  <td colSpan={6} className="py-3 text-zinc-500">
                    No campaign activity in this period.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
      {updatedAt && <p className="text-[11px] text-zinc-600">Updates every 15 seconds. Last update {timeAgo(updatedAt)}.</p>}
    </div>
  );
}
