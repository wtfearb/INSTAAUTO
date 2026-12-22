"use client";

import { useState } from "react";
import { Button, ErrorLine, Field, inputCls } from "./ui";

export default function AdminLoginForm() {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/api/admin-session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    }).catch(() => null);
    const json = (await res?.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
    if (res?.ok && json?.ok) {
      // Keep the tab from a link such as /admin#clients.
      window.location.replace(`/admin${window.location.hash}`);
      return;
    }
    setBusy(false);
    setError(json?.error ?? "Something went wrong. Please try again.");
  }

  return (
    <form onSubmit={signIn} method="post" className="space-y-4">
      {/* Gives password managers a name to save the password under. */}
      <input type="text" name="username" value="admin" readOnly hidden autoComplete="username" />
      <Field label="Password">
        <input
          type="password"
          name="password"
          required
          autoFocus
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={inputCls}
        />
      </Field>
      <div role="alert">
        <ErrorLine error={error} />
      </div>
      <Button type="submit" kind="primary" disabled={busy}>
        {busy ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
