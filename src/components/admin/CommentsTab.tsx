"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { campaignFor, type CampaignOption } from "@/lib/campaign-choice";
import { api, Badge, Button, Card, ErrorLine, inputCls, shortText, timeAgo, useNewest } from "./ui";

interface CommentItem {
  id: string;
  comment_id: string;
  media_id: string | null;
  username: string | null;
  text: string;
  commented_at: string | null;
  source: string;
  status: string;
  rule_id: string | null;
  rule_name: string | null;
  reason: string | null;
  post_caption: string | null;
}

interface Rule extends CampaignOption {
  name: string;
  trigger_keyword: string;
}

const FILTERS: Array<{ key: string; label: string }> = [
  { key: "AWAITING_APPROVAL", label: "Needs approval" },
  { key: "", label: "All" },
  { key: "QUEUED", label: "Queued" },
  { key: "SENT", label: "Sent" },
  { key: "SKIPPED", label: "Skipped" },
  { key: "FAILED", label: "Failed" },
];

/** "@riya, @tara and 3 more" */
function names(list: CommentItem[]): string {
  const shown = list.slice(0, 3).map((c) => `@${c.username ?? "unknown"}`).join(", ");
  return list.length > 3 ? `${shown} and ${list.length - 3} more` : shown;
}

const canAct = (c: CommentItem) => ["NEW", "AWAITING_APPROVAL", "SKIPPED"].includes(c.status);

export default function CommentsTab() {
  const [filter, setFilter] = useState("AWAITING_APPROVAL");
  const [items, setItems] = useState<CommentItem[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [rules, setRules] = useState<Rule[]>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  /** Campaigns picked by hand, per comment. */
  const [picked, setPicked] = useState<Record<string, string>>({});
  /** Comments where Send was pressed before a campaign was chosen. */
  const [needsPick, setNeedsPick] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  /** What the last Send or Skip did. Stays through the reload that follows it. */
  const [result, setResult] = useState<{ done: string | null; problem: string | null }>({ done: null, problem: null });
  const [busy, setBusy] = useState(false);

  const newest = useNewest();

  const load = useCallback(async () => {
    const isNewest = newest();
    setError(null);
    try {
      const [c, r] = await Promise.all([
        api<{ comments: CommentItem[]; counts: Record<string, number> }>(
          `/api/admin/comments?limit=100${filter ? `&status=${filter}` : ""}`
        ),
        api<{ rules: Rule[] }>(`/api/rules`),
      ]);
      if (!isNewest()) return;
      setItems(c.comments);
      setCounts(c.counts);
      setRules(r.rules);
      const still = new Set(c.comments.filter(canAct).map((x) => x.id));
      setChosen((prev) => new Set([...prev].filter((id) => still.has(id))));
    } catch (e) {
      if (isNewest()) setError(e instanceof Error ? e.message : "Failed to load comments");
    }
  }, [filter, newest]);

  useEffect(() => {
    void load();
  }, [load]);

  const campaignOf = (c: CommentItem) => picked[c.id] ?? campaignFor(c, rules);

  async function act(action: "approve" | "skip", ids: string[]) {
    const wanted = items.filter((c) => ids.includes(c.id));
    const missing = action === "approve" ? wanted.filter((c) => !campaignOf(c)) : [];
    setNeedsPick(new Set(missing.map((c) => c.id)));
    setResult({ done: null, problem: missing.length > 0 ? `Choose a campaign for ${names(missing)} first, then press Send.` : null });
    const ready = wanted.filter((c) => !missing.includes(c));
    if (ready.length === 0) return;

    setBusy(true);
    const groups = new Map<string, string[]>();
    for (const c of ready) {
      const rule = action === "approve" ? campaignOf(c) : "";
      groups.set(rule, [...(groups.get(rule) ?? []), c.id]);
    }
    let done = 0;
    let waiting: string | null = null;
    const problems = missing.length > 0 ? [`Choose a campaign for ${names(missing)} first, then press Send.`] : [];
    try {
      for (const [rule, group] of groups) {
        const res = await api<{ done: number; waiting: string | null; results: Array<{ id: string; ok: boolean; error?: string }> }>(
          `/api/admin/comments`,
          { method: "POST", body: JSON.stringify({ action, ids: group, rule_id: rule || undefined }) }
        );
        done += res.done;
        waiting = res.waiting ?? waiting;
        for (const error of new Set(res.results.filter((r) => !r.ok).map((r) => r.error))) {
          problems.push(`${names(wanted.filter((c) => res.results.some((r) => r.id === c.id && r.error === error)))}: ${error}.`);
        }
      }
    } catch (e) {
      problems.push(e instanceof Error ? e.message : "Action failed");
    }
    const what = action === "skip" ? `Skipped ${done} comment${done === 1 ? "" : "s"}.` : `${done} DM${done === 1 ? "" : "s"} queued. ${waiting ?? "Sending now."}`;
    setResult({ done: done > 0 ? what : null, problem: problems.join(" ") || null });
    await load();
    setBusy(false);
  }

  function pick(ids: string[], rule: string) {
    setPicked((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, rule])) }));
    setNeedsPick((prev) => new Set([...prev].filter((id) => !ids.includes(id))));
  }

  const options = rules.map((r) => (
    <option key={r.id} value={r.id}>
      {r.name || r.trigger_keyword}
      {r.is_active ? "" : " (off)"}
    </option>
  ));

  return (
    <Card
      title="Comments"
      actions={
        <Button onClick={() => void load()}>
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </Button>
      }
    >
      <div className="mb-3 flex flex-wrap gap-1.5">
        {FILTERS.map((f) => (
          <button
            key={f.key || "all"}
            onClick={() => {
              setFilter(f.key);
              setChosen(new Set());
              setResult({ done: null, problem: null });
            }}
            className={`rounded-full border px-3 py-1 text-xs ${
              filter === f.key ? "border-indigo-500 bg-indigo-600 text-white" : "border-zinc-700 text-zinc-300 hover:bg-zinc-800"
            }`}
          >
            {f.label}
            {f.key && counts[f.key] ? ` (${counts[f.key]})` : ""}
          </button>
        ))}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button kind="primary" disabled={busy || chosen.size === 0} onClick={() => void act("approve", [...chosen])}>
          {chosen.size > 0 ? `Send DM to ${chosen.size} selected` : "Send DM to selected"}
        </Button>
        <Button disabled={busy || chosen.size === 0} onClick={() => void act("skip", [...chosen])}>
          Skip selected
        </Button>
        {chosen.size > 0 && (
          <select
            aria-label="Set campaign for selected"
            className={`${inputCls} max-w-xs`}
            value=""
            onChange={(e) => pick([...chosen], e.target.value)}
          >
            <option value="" disabled>
              Set campaign for selected…
            </option>
            {options}
          </select>
        )}
      </div>
      <div aria-live="polite" className="space-y-2">
        {result.done && (
          <p className="rounded-md border border-emerald-800 bg-emerald-950/40 px-3 py-2 text-xs text-emerald-200">{result.done}</p>
        )}
        <ErrorLine error={result.problem} />
        <ErrorLine error={error} />
      </div>

      <div className="mt-2 divide-y divide-zinc-800">
        {items.map((c) => {
          const canSelect = canAct(c);
          return (
            <div key={c.id} className="flex flex-wrap items-start gap-3 py-2.5 sm:flex-nowrap">
              <input
                type="checkbox"
                aria-label={`Select @${c.username ?? "unknown"}`}
                className="mt-1 h-4 w-4 accent-indigo-500"
                disabled={!canSelect}
                checked={chosen.has(c.id)}
                onChange={(e) => {
                  const next = new Set(chosen);
                  if (e.target.checked) next.add(c.id);
                  else next.delete(c.id);
                  setChosen(next);
                }}
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-zinc-100">@{c.username ?? "unknown"}</span>
                  <Badge status={c.status} />
                  <span className="text-[11px] text-zinc-500">
                    {timeAgo(c.commented_at)} · {c.source === "POLL" ? "found by check" : "live"}
                  </span>
                </div>
                <p className="text-sm text-zinc-300">{c.text}</p>
                <p className="text-[11px] text-zinc-500">
                  {c.rule_name ? `Campaign: ${c.rule_name}` : "No campaign"}
                  {c.post_caption ? ` · Post: ${shortText(c.post_caption, 50)}` : ""}
                  {c.reason ? ` · ${c.reason}` : ""}
                  {c.status === "FAILED" && (
                    <>
                      {" · "}
                      <a href="#queue" className="text-indigo-300 underline">
                        Try again in Queue
                      </a>
                    </>
                  )}
                </p>
              </div>
              {canSelect && (
                <div className="flex w-full flex-none flex-wrap items-center justify-end gap-1.5 sm:w-auto">
                  <select
                    aria-label={`Campaign to send to @${c.username ?? "unknown"}`}
                    className={`${inputCls} !w-44 ${needsPick.has(c.id) ? "!border-rose-500" : ""}`}
                    value={campaignOf(c)}
                    onChange={(e) => pick([c.id], e.target.value)}
                  >
                    <option value="" disabled>
                      {rules.length === 0 ? "No campaigns yet" : "Choose campaign"}
                    </option>
                    {options}
                  </select>
                  <Button kind="primary" disabled={busy} onClick={() => void act("approve", [c.id])}>
                    Send
                  </Button>
                  {c.status !== "SKIPPED" && (
                    <Button disabled={busy} onClick={() => void act("skip", [c.id])}>
                      Skip
                    </Button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {items.length === 0 && <p className="py-4 text-sm text-zinc-500">Nothing here.</p>}
      </div>
    </Card>
  );
}
