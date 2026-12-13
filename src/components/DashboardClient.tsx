"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  CheckCircle2,
  FlaskConical,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Zap,
} from "lucide-react";
import type {
  AutomationRuleRow,
  MatchType,
  OutboundJobRow,
  WebhookEventRow,
} from "@/db/types";
import { evaluateRules } from "@/lib/rule-engine";

interface PublicTenant {
  id: string;
  ig_account_id: string;
  ig_username: string;
  token_status: "ACTIVE" | "EXPIRED" | "REVOKED";
  token_expires_at: string | null;
  rate_limit_per_min: number;
  created_at: string;
}

interface DashboardResponse {
  ok: boolean;
  error?: string;
  tenants: PublicTenant[];
  rules: AutomationRuleRow[];
  events: WebhookEventRow[];
  jobs: OutboundJobRow[];
  oauthConfig: {
    metaAppId: string;
    metaConfigId: string;
    redirectUri: string;
  };
}

const MATCH_TYPES: MatchType[] = [
  "CONTAINS",
  "EXACT",
  "STARTS_WITH",
  "REGEX",
  "ANY",
];

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    ACTIVE: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    SENT: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    PENDING: "bg-amber-500/15 text-amber-400 border-amber-500/30",
    PROCESSING: "bg-sky-500/15 text-sky-400 border-sky-500/30",
    EXPIRED: "bg-rose-500/15 text-rose-400 border-rose-500/30",
    REVOKED: "bg-rose-500/15 text-rose-400 border-rose-500/30",
    FAILED: "bg-rose-500/15 text-rose-400 border-rose-500/30",
    DEAD_LETTER: "bg-rose-900/40 text-rose-300 border-rose-500/40",
  };
  const cls =
    styles[status] ?? "bg-zinc-800 text-zinc-300 border-zinc-700";
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium ${cls}`}
    >
      {status}
    </span>
  );
}

export default function DashboardClient() {
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeLogTab, setActiveLogTab] = useState<"jobs" | "events">("jobs");

  // Rule form state
  const [keyword, setKeyword] = useState("");
  const [matchType, setMatchType] = useState<MatchType>("CONTAINS");
  const [mediaId, setMediaId] = useState("");
  const [dmText, setDmText] = useState("");
  const [quickReplyLabel, setQuickReplyLabel] = useState("");
  const [publicReplies, setPublicReplies] = useState("");
  const [submittingRule, setSubmittingRule] = useState(false);

  // Dry-run tester state
  const [testText, setTestText] = useState("Send me the link please!");
  const [testMediaId, setTestMediaId] = useState("");

  const fetchDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/dashboard", { cache: "no-store" });
      const json = (await res.json()) as DashboardResponse;
      if (!res.ok || !json.ok) {
        setError(json.error ?? "Failed to load dashboard data");
      } else {
        setData(json);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchDashboard();
  }, [fetchDashboard]);

  const primaryTenant = data?.tenants[0] ?? null;

  const unifiedLoginUrl = useMemo(() => {
    const cfg = data?.oauthConfig;
    if (!cfg?.metaAppId || !cfg.metaConfigId) {
      return null;
    }
    const params = new URLSearchParams({
      client_id: cfg.metaAppId,
      config_id: cfg.metaConfigId,
      redirect_uri: cfg.redirectUri,
      response_type: "code",
      prompt: "login",
    });
    return `https://www.facebook.com/v26.0/dialog/oauth?${params.toString()}`;
  }, [data?.oauthConfig]);

  const dryRunResult = useMemo(() => {
    if (!data?.rules.length || !testText.trim()) {
      return null;
    }
    return evaluateRules(data.rules, {
      text: testText,
      mediaId: testMediaId.trim() || null,
    });
  }, [data?.rules, testText, testMediaId]);

  async function handleCreateRule(e: React.FormEvent) {
    e.preventDefault();
    setSubmittingRule(true);
    setError(null);
    try {
      const variants = publicReplies
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);

      const res = await fetch("/api/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenant_id: primaryTenant?.id,
          trigger_keyword: keyword,
          match_type: matchType,
          media_id: mediaId.trim() || null,
          dm_text: dmText,
          quick_reply_label: quickReplyLabel.trim() || null,
          public_reply_variants: variants,
          is_active: true,
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(json.error ?? "Failed to create rule");
      } else {
        setKeyword("");
        setMediaId("");
        setDmText("");
        setQuickReplyLabel("");
        setPublicReplies("");
        await fetchDashboard();
      }
    } finally {
      setSubmittingRule(false);
    }
  }

  async function handleToggleRule(rule: AutomationRuleRow) {
    await fetch(`/api/rules/${rule.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_active: !rule.is_active }),
    });
    await fetchDashboard();
  }

  async function handleDeleteRule(id: string) {
    await fetch(`/api/rules/${id}`, { method: "DELETE" });
    await fetchDashboard();
  }

  async function handleRetryJob(id: string) {
    await fetch(`/api/jobs/${id}/retry`, { method: "POST" });
    await fetchDashboard();
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
          {error}
        </div>
      )}

      {/* 1. Account Status Card */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-medium text-zinc-400">
              <Zap className="h-4 w-4 text-indigo-400" />
              <span>Instagram Account Status</span>
            </div>
            {primaryTenant ? (
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <span className="text-lg font-semibold text-white">
                  @{primaryTenant.ig_username || primaryTenant.ig_account_id}
                </span>
                <StatusBadge status={primaryTenant.token_status} />
                <span className="text-xs text-zinc-400">
                  ID: <code>{primaryTenant.ig_account_id}</code> &bull; Rate cap:{" "}
                  {Math.min(primaryTenant.rate_limit_per_min, 12)}/min
                </span>
              </div>
            ) : (
              <p className="text-sm text-zinc-400">
                No Instagram Business Account connected yet. Connect via Meta
                Unified Login or set <code>IG_ACCOUNT_ID</code> &amp;{" "}
                <code>META_ACCESS_TOKEN</code>.
              </p>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchDashboard()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
              Refresh
            </button>
            {unifiedLoginUrl ? (
              <a
                href={unifiedLoginUrl}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500"
              >
                Connect Instagram (Unified Login)
              </a>
            ) : (
              <span className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-500">
                Set META_APP_ID &amp; META_CONFIG_ID for OAuth
              </span>
            )}
          </div>
        </div>
      </section>

      {/* 2. Keyword Rule CRUD & 3. Dry-Run Rule Tester */}
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Rule CRUD Form */}
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            <Plus className="h-4 w-4 text-indigo-400" />
            <h2>Create Automation Rule</h2>
          </div>

          <form onSubmit={handleCreateRule} className="space-y-3 text-sm">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-zinc-400">
                  Trigger Keyword
                </label>
                <input
                  type="text"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="e.g. LINK or PRICE"
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white placeholder-zinc-500 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-zinc-400">
                  Match Type
                </label>
                <select
                  value={matchType}
                  onChange={(e) => setMatchType(e.target.value as MatchType)}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
                >
                  {MATCH_TYPES.map((mt) => (
                    <option key={mt} value={mt}>
                      {mt}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-zinc-400">
                  Media ID (optional, blank = all posts)
                </label>
                <input
                  type="text"
                  value={mediaId}
                  onChange={(e) => setMediaId(e.target.value)}
                  placeholder="17900000000000000"
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white placeholder-zinc-500 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-zinc-400">
                  Quick Reply Button (optional, max 20 chars)
                </label>
                <input
                  type="text"
                  maxLength={20}
                  value={quickReplyLabel}
                  onChange={(e) => setQuickReplyLabel(e.target.value)}
                  placeholder="Send Guide"
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white placeholder-zinc-500 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                DM Reply Text
              </label>
              <textarea
                rows={3}
                required
                value={dmText}
                onChange={(e) => setDmText(e.target.value)}
                placeholder="Hey! Here is the link you requested: https://example.com"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white placeholder-zinc-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                Public Comment Reply Variants (optional, comma-separated)
              </label>
              <input
                type="text"
                value={publicReplies}
                onChange={(e) => setPublicReplies(e.target.value)}
                placeholder="Sent to your DMs!, Check your inbox!"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white placeholder-zinc-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={submittingRule}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              {submittingRule ? "Saving..." : "Save Rule"}
            </button>
          </form>
        </section>

        {/* Dry-Run Rule Tester */}
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            <FlaskConical className="h-4 w-4 text-emerald-400" />
            <h2>Dry-Run Rule Tester (Local — No Meta API Call)</h2>
          </div>

          <div className="space-y-3 text-sm">
            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                Simulated Comment or DM Text
              </label>
              <input
                type="text"
                value={testText}
                onChange={(e) => setTestText(e.target.value)}
                placeholder="Type a comment or DM..."
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white placeholder-zinc-500 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                Simulated Media ID (optional)
              </label>
              <input
                type="text"
                value={testMediaId}
                onChange={(e) => setTestMediaId(e.target.value)}
                placeholder="Leave blank for general/DM test"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white placeholder-zinc-500 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-4">
              {dryRunResult ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-xs font-medium text-emerald-400">
                    <CheckCircle2 className="h-4 w-4" />
                    <span>
                      Matched Rule: <code>{dryRunResult.rule.match_type}</code>{" "}
                      &ldquo;{dryRunResult.rule.trigger_keyword}&rdquo;
                    </span>
                  </div>
                  <div className="rounded bg-zinc-900 p-2.5 text-xs text-zinc-200">
                    <span className="block text-[10px] uppercase tracking-wider text-zinc-500">
                      Private Reply / DM
                    </span>
                    {dryRunResult.rule.dm_text}
                    {dryRunResult.rule.quick_reply_label && (
                      <div className="mt-2">
                        <span className="inline-block rounded-full border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-0.5 text-[11px] text-indigo-300">
                          {dryRunResult.rule.quick_reply_label}
                        </span>
                      </div>
                    )}
                  </div>
                  {dryRunResult.publicReplyText && (
                    <div className="rounded bg-zinc-900 p-2.5 text-xs text-zinc-300">
                      <span className="block text-[10px] uppercase tracking-wider text-zinc-500">
                        Public Comment Reply
                      </span>
                      {dryRunResult.publicReplyText}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-zinc-500">
                  No active rule matched this input.
                </p>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Existing Rules Table */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-3">
        <h2 className="text-sm font-medium text-white">
          Configured Rules ({data?.rules.length ?? 0})
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-400">
              <tr>
                <th className="py-2 pr-4">Keyword</th>
                <th className="py-2 pr-4">Match</th>
                <th className="py-2 pr-4">Media</th>
                <th className="py-2 pr-4">DM Text</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {(data?.rules ?? []).map((rule) => (
                <tr key={rule.id}>
                  <td className="py-2.5 pr-4 font-medium text-white">
                    <code>{rule.trigger_keyword}</code>
                  </td>
                  <td className="py-2.5 pr-4 text-zinc-300">
                    {rule.match_type}
                  </td>
                  <td className="py-2.5 pr-4 text-zinc-400">
                    {rule.media_id || "*"}
                  </td>
                  <td className="max-w-xs truncate py-2.5 pr-4 text-zinc-300">
                    {rule.dm_text}
                  </td>
                  <td className="py-2.5 pr-4">
                    <button
                      type="button"
                      onClick={() => void handleToggleRule(rule)}
                      className={`rounded border px-2 py-0.5 text-[11px] font-medium ${
                        rule.is_active
                          ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-400"
                          : "border-zinc-700 bg-zinc-800 text-zinc-400"
                      }`}
                    >
                      {rule.is_active ? "ACTIVE" : "PAUSED"}
                    </button>
                  </td>
                  <td className="py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => void handleDeleteRule(rule.id)}
                      className="inline-flex items-center gap-1 rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-rose-400"
                      title="Delete rule"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
              {(!data?.rules || data.rules.length === 0) && (
                <tr>
                  <td colSpan={6} className="py-4 text-center text-zinc-500">
                    No automation rules yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 4. Live Webhook & Job Queue Logs Table */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            <Activity className="h-4 w-4 text-indigo-400" />
            <h2>Live Webhook &amp; Job Queue Logs</h2>
          </div>
          <div className="flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setActiveLogTab("jobs")}
              className={`rounded-md px-3 py-1 font-medium ${
                activeLogTab === "jobs"
                  ? "bg-zinc-800 text-white"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              Outbound Jobs ({data?.jobs.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setActiveLogTab("events")}
              className={`rounded-md px-3 py-1 font-medium ${
                activeLogTab === "events"
                  ? "bg-zinc-800 text-white"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              Webhook Events ({data?.events.length ?? 0})
            </button>
          </div>
        </div>

        {activeLogTab === "jobs" ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800 text-zinc-400">
                <tr>
                  <th className="py-2 pr-4">Type</th>
                  <th className="py-2 pr-4">Recipient</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4">Attempts</th>
                  <th className="py-2 pr-4">Last Error</th>
                  <th className="py-2 text-right">Retry</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {(data?.jobs ?? []).map((job) => (
                  <tr key={job.id}>
                    <td className="py-2.5 pr-4 font-medium text-zinc-200">
                      {job.job_type}
                    </td>
                    <td className="py-2.5 pr-4 text-zinc-400">
                      <code>{job.recipient_ref}</code>
                    </td>
                    <td className="py-2.5 pr-4">
                      <StatusBadge status={job.status} />
                    </td>
                    <td className="py-2.5 pr-4 text-zinc-300">{job.attempts}</td>
                    <td className="max-w-xs truncate py-2.5 pr-4 text-rose-300/90">
                      {job.last_error || "—"}
                    </td>
                    <td className="py-2.5 text-right">
                      {(job.status === "FAILED" ||
                        job.status === "DEAD_LETTER") && (
                        <button
                          type="button"
                          onClick={() => void handleRetryJob(job.id)}
                          className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-[11px] font-medium text-zinc-200 hover:bg-zinc-700"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Retry
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {(!data?.jobs || data.jobs.length === 0) && (
                  <tr>
                    <td colSpan={6} className="py-4 text-center text-zinc-500">
                      No outbound jobs queued yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800 text-zinc-400">
                <tr>
                  <th className="py-2 pr-4">Event ID</th>
                  <th className="py-2 pr-4">Type</th>
                  <th className="py-2 pr-4">Processed At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {(data?.events ?? []).map((ev) => (
                  <tr key={ev.id}>
                    <td className="py-2.5 pr-4 text-zinc-200">
                      <code>{ev.event_id}</code>
                    </td>
                    <td className="py-2.5 pr-4 text-zinc-300">
                      {ev.event_type}
                    </td>
                    <td className="py-2.5 pr-4 text-zinc-400">
                      {new Date(ev.processed_at).toLocaleString()}
                    </td>
                  </tr>
                ))}
                {(!data?.events || data.events.length === 0) && (
                  <tr>
                    <td colSpan={3} className="py-4 text-center text-zinc-500">
                      No webhook events recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
