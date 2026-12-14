"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { api, Badge, Button, Card, ErrorLine, inputCls, shortText, timeAgo } from "./ui";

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

interface Rule {
  id: string;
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

export default function CommentsTab() {
  const [filter, setFilter] = useState("AWAITING_APPROVAL");
  const [items, setItems] = useState<CommentItem[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [rules, setRules] = useState<Rule[]>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [ruleForSkipped, setRuleForSkipped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [c, r] = await Promise.all([
        api<{ comments: CommentItem[]; counts: Record<string, number> }>(
          `/api/admin/comments?limit=100${filter ? `&status=${filter}` : ""}`
        ),
        api<{ rules: Rule[] }>(`/api/rules`),
      ]);
      setItems(c.comments);
      setCounts(c.counts);
      setRules(r.rules);
      setChosen(new Set());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load comments");
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(action: "approve" | "skip", ids: string[]) {
    if (ids.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ done: number; failed: number; results: Array<{ ok: boolean; error?: string }> }>(
        `/api/admin/comments`,
        {
          method: "POST",
          body: JSON.stringify({ action, ids, rule_id: ruleForSkipped || undefined }),
        }
      );
      if (res.failed > 0) {
        const reasons = [...new Set(res.results.filter((r) => !r.ok).map((r) => r.error))].join("; ");
        setError(`${res.done} done, ${res.failed} not changed: ${reasons}`);
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed");
    } finally {
      setBusy(false);
    }
  }

  const selectable = items.filter((c) => ["NEW", "AWAITING_APPROVAL", "SKIPPED"].includes(c.status));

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
            onClick={() => setFilter(f.key)}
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
          Send DM to {chosen.size || ""} selected
        </Button>
        <Button disabled={busy || chosen.size === 0} onClick={() => void act("skip", [...chosen])}>
          Skip selected
        </Button>
        {(filter === "SKIPPED" || filter === "") && (
          <select className={`${inputCls} w-auto`} value={ruleForSkipped} onChange={(e) => setRuleForSkipped(e.target.value)}>
            <option value="">Campaign to send: the matched one</option>
            {rules.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name || r.trigger_keyword}
              </option>
            ))}
          </select>
        )}
      </div>
      <ErrorLine error={error} />

      <div className="mt-2 divide-y divide-zinc-800">
        {items.map((c) => {
          const canSelect = selectable.includes(c);
          return (
            <div key={c.id} className="flex items-start gap-3 py-2.5">
              <input
                type="checkbox"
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
                </p>
              </div>
              {canSelect && (
                <div className="flex flex-none gap-1.5">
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
