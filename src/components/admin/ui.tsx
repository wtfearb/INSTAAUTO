"use client";

import { useCallback, useRef, type ReactNode } from "react";

/** fetch wrapper for admin APIs: returns parsed JSON and throws the API's own error text. */
export async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    cache: "no-store",
    ...init,
    headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  if (res.status === 401) {
    // Signed out or the sign-in ran out: back to the login page, keeping the open tab.
    window.location.assign(`/admin/login${window.location.hash}`);
  }
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    /* not json */
  }
  if (!res.ok || (json && json.ok === false)) {
    throw new Error(json?.error ?? `Request failed (${res.status})`);
  }
  return json as T;
}

/**
 * For loading a list: call it when a request starts, and call what it returns when the answer is in.
 * False means a newer request has started since, so this older answer must not replace it.
 */
export function useNewest(): () => () => boolean {
  const last = useRef(0);
  return useCallback(() => {
    const mine = (last.current += 1);
    return () => mine === last.current;
  }, []);
}

const BADGE: Record<string, string> = {
  ACTIVE: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  SENT: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  PAID: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  QUEUED: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  PENDING: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  AWAITING_APPROVAL: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  PROCESSING: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  NEEDS_REVIEW: "bg-orange-500/15 text-orange-300 border-orange-500/30",
  FAILED: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  DEAD_LETTER: "bg-rose-900/40 text-rose-300 border-rose-500/40",
  EXPIRED: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  SKIPPED: "bg-zinc-800 text-zinc-400 border-zinc-700",
};

const LABEL: Record<string, string> = {
  AWAITING_APPROVAL: "Needs approval",
  NEEDS_REVIEW: "Check this",
  DEAD_LETTER: "Gave up",
};

export function Badge({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium ${
        BADGE[status] ?? "bg-zinc-800 text-zinc-300 border-zinc-700"
      }`}
    >
      {LABEL[status] ?? status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, " ")}
    </span>
  );
}

export function Card({ title, actions, children }: { title?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
      {(title || actions) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-sm font-semibold text-white">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Button({
  children,
  onClick,
  kind = "default",
  disabled,
  type = "button",
  label,
}: {
  children: ReactNode;
  onClick?: () => void;
  kind?: "default" | "primary" | "danger";
  disabled?: boolean;
  type?: "button" | "submit";
  /** What the button does, for a button that shows only a picture. */
  label?: string;
}) {
  const cls = {
    default: "border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-zinc-100",
    primary: "border-indigo-500 bg-indigo-600 hover:bg-indigo-500 text-white",
    danger: "border-rose-700 bg-rose-900/40 hover:bg-rose-900/70 text-rose-200",
  }[kind];
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium disabled:opacity-50 ${cls}`}
    >
      {children}
    </button>
  );
}

export const inputCls =
  "w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-indigo-500 focus:outline-none";

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-zinc-300">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-zinc-500">{hint}</span>}
    </label>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-200">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 accent-indigo-500" />
      {label}
    </label>
  );
}

export function ErrorLine({ error }: { error: string | null }) {
  if (!error) return null;
  return <p className="rounded-md border border-rose-800 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">{error}</p>;
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "never";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export function shortText(t: string | null | undefined, n = 80): string {
  if (!t) return "";
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}
