"use client";

import { useState } from "react";

const input = "w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base";

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="block text-xs text-zinc-500">{hint}</span>}
    </label>
  );
}

export default function StartForm({ whatsapp }: { whatsapp?: string | null }) {
  const [state, setState] = useState<"idle" | "sending" | "done">("idle");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setState("sending");
    const data = Object.fromEntries(new FormData(e.currentTarget).entries());
    const res = await fetch("/api/client/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }).catch(() => null);
    const json = (await res?.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
    if (res?.ok && json?.ok) {
      setState("done");
    } else {
      setError(json?.error ?? "Something went wrong. Please try again.");
      setState("idle");
    }
  }

  if (state === "done") {
    return (
      <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50 p-5">
        <p className="font-semibold">Thanks, we have your request.</p>
        <p className="text-sm text-zinc-700">
          We have emailed you a confirmation. If it is not in your inbox in a few minutes, please check spam.
        </p>
        <p className="text-sm text-zinc-700">
          We reply within one working day to set up a short call. You can sign in with the same email any time to
          follow every setup step.
        </p>
        <div className="flex flex-wrap gap-2">
          <a href="/account/sign-in" className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white">
            Sign in to follow your setup
          </a>
          {whatsapp && (
            <a
              href={`https://wa.me/${whatsapp}`}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-lg border border-emerald-600 px-4 py-2 text-sm font-medium text-emerald-700"
            >
              Message us on WhatsApp
            </a>
          )}
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Your name">
        <input name="contact_name" required maxLength={80} className={input} autoComplete="name" />
      </Field>
      <Field label="Business name">
        <input name="business_name" required maxLength={80} className={input} />
      </Field>
      <Field label="Instagram handle">
        <input name="instagram_handle" required maxLength={31} className={input} placeholder="@yourshop" />
      </Field>
      <Field label="What you sell" hint="For example: gift hampers, handmade candles, kurtis.">
        <input name="sells" required maxLength={200} className={input} />
      </Field>
      <Field label="About how many comments does your busiest post get?" hint="A rough number is fine.">
        <input name="busiest_post_comments" type="number" min={0} inputMode="numeric" className={input} />
      </Field>
      <Field
        label="Where should buyers go after the DM?"
        hint="Your website link starting with https://, or your WhatsApp number with country code."
      >
        <input name="destination" maxLength={500} className={input} />
      </Field>
      <Field label="Email" hint="You sign in with a code sent here. We never ask for a password.">
        <input name="email" type="email" required maxLength={200} className={input} autoComplete="email" />
      </Field>
      <Field label="Phone or WhatsApp (optional)">
        <input name="phone" maxLength={20} className={input} autoComplete="tel" />
      </Field>
      <input name="website_check" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />
      {error && <p className="text-sm text-red-700">{error}</p>}
      <button
        disabled={state === "sending"}
        className="w-full rounded-lg bg-zinc-900 px-4 py-3 font-semibold text-white disabled:opacity-60"
      >
        {state === "sending" ? "Sending…" : "Send request"}
      </button>
      <p className="text-xs text-zinc-500">
        We use these details only to contact you about INSTAAUTO. Nothing is charged by sending this.
      </p>
    </form>
  );
}
