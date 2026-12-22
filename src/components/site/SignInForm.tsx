"use client";

import { useState } from "react";

const input = "w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base";

export default function SignInForm() {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [stage, setStage] = useState<"email" | "code">("email");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function post(path: string, body: unknown) {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    const json = (await res?.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
    return { ok: Boolean(res?.ok && json?.ok), error: json?.error ?? "Something went wrong. Please try again." };
  }

  async function sendCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await post("/api/client/code", { email });
    setBusy(false);
    if (r.ok) setStage("code");
    else setError(r.error);
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await post("/api/client/verify", { email, code });
    setBusy(false);
    if (r.ok) window.location.href = "/account";
    else setError(r.error);
  }

  if (stage === "email") {
    return (
      <form onSubmit={sendCode} className="space-y-3">
        <label className="block space-y-1">
          <span className="text-sm font-medium">Email</span>
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={input} autoComplete="email" />
        </label>
        {error && <p className="text-sm text-red-700">{error}</p>}
        <button disabled={busy} className="w-full rounded-lg bg-zinc-900 px-4 py-3 font-semibold text-white disabled:opacity-60">
          {busy ? "Sending…" : "Email me a code"}
        </button>
      </form>
    );
  }
  return (
    <form onSubmit={verify} className="space-y-3">
      <p className="text-sm text-zinc-700">
        If {email} has an INSTAAUTO account, a 6-digit code is on its way. It works for 10 minutes.
      </p>
      <label className="block space-y-1">
        <span className="text-sm font-medium">Code</span>
        <input
          required
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          className={`${input} tracking-widest`}
        />
      </label>
      {error && <p className="text-sm text-red-700">{error}</p>}
      <button disabled={busy} className="w-full rounded-lg bg-zinc-900 px-4 py-3 font-semibold text-white disabled:opacity-60">
        {busy ? "Checking…" : "Sign in"}
      </button>
      <button type="button" onClick={() => { setStage("email"); setCode(""); setError(null); }} className="w-full text-sm text-zinc-600 underline">
        Use another email or send a new code
      </button>
    </form>
  );
}
