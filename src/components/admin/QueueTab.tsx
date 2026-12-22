"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { OutboundJobRow } from "@/db/types";
import { api, Badge, Button, Card, ErrorLine, shortText, timeAgo, useNewest } from "./ui";

const TYPE_LABEL: Record<string, string> = {
  PRIVATE_REPLY: "First DM",
  DM_REPLY: "DM",
  PUBLIC_COMMENT_REPLY: "Public reply",
};

const FILTERS = ["", "NEEDS_REVIEW", "FAILED", "DEAD_LETTER", "PENDING", "SENT"];

export default function QueueTab() {
  const [filter, setFilter] = useState("");
  const [jobs, setJobs] = useState<OutboundJobRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const newest = useNewest();

  const load = useCallback(async () => {
    const isNewest = newest();
    setError(null);
    try {
      const r = await api<{ jobs: OutboundJobRow[] }>(`/api/admin/jobs?limit=100${filter ? `&status=${filter}` : ""}`);
      if (isNewest()) setJobs(r.jobs);
    } catch (e) {
      if (isNewest()) setError(e instanceof Error ? e.message : "Failed to load queue");
    }
  }, [filter, newest]);

  useEffect(() => {
    void load();
  }, [load]);

  /** One at a time: a second click would only be refused, because the first already changed the message. */
  async function run(path: string, body?: object) {
    setBusy(true);
    try {
      await api(path, { method: "POST", body: body && JSON.stringify(body) });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Update failed");
    } finally {
      setBusy(false);
    }
  }
  const retry = (id: string) => run(`/api/jobs/${id}/retry`);
  const settle = (id: string, action: "mark_sent" | "cancel") => run(`/api/admin/jobs/${id}`, { action });

  return (
    <Card
      title="Sending queue"
      actions={
        <Button onClick={() => void load()}>
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </Button>
      }
    >
      <p className="mb-3 text-xs text-zinc-400">
        &quot;Check this&quot; means Instagram didn&apos;t answer in time, so the message may or may not have gone out. Look on
        Instagram, then mark it sent, retry it, or cancel it.
      </p>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {FILTERS.map((f) => (
          <button
            key={f || "all"}
            onClick={() => setFilter(f)}
            className={`rounded-full border px-3 py-1 text-xs ${
              filter === f ? "border-indigo-500 bg-indigo-600 text-white" : "border-zinc-700 text-zinc-300 hover:bg-zinc-800"
            }`}
          >
            {f ? <Badge status={f} /> : "All"}
          </button>
        ))}
      </div>
      <ErrorLine error={error} />
      <div className="divide-y divide-zinc-800">
        {jobs.map((j) => {
          const text = (j.payload as { text?: string } | null)?.text ?? "";
          const canSettle = ["NEEDS_REVIEW", "FAILED", "DEAD_LETTER"].includes(j.status);
          return (
            <div key={j.id} className="flex items-start justify-between gap-3 py-2.5">
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-zinc-200">{TYPE_LABEL[j.job_type] ?? j.job_type}</span>
                  <Badge status={j.status} />
                  <span className="text-[11px] text-zinc-500">
                    {timeAgo(j.created_at)} · tries {j.attempts}
                  </span>
                </div>
                <p className="text-xs text-zinc-400">{shortText(text, 120)}</p>
                {j.last_error && <p className="text-[11px] text-rose-300">{shortText(j.last_error, 160)}</p>}
              </div>
              {canSettle && (
                <div className="flex flex-none gap-1.5">
                  {j.status === "NEEDS_REVIEW" && <Button disabled={busy} onClick={() => void settle(j.id, "mark_sent")}>It went out</Button>}
                  <Button disabled={busy} onClick={() => void retry(j.id)}>Retry</Button>
                  {j.status !== "DEAD_LETTER" && (
                    <Button kind="danger" disabled={busy} onClick={() => void settle(j.id, "cancel")}>
                      Cancel
                    </Button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {jobs.length === 0 && <p className="py-4 text-sm text-zinc-500">Nothing here.</p>}
      </div>
    </Card>
  );
}
