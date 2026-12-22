"use client";

import { useState } from "react";

type Client =
  | { gateway: "stub" }
  | { gateway: "cashfree"; mode: "sandbox" | "production"; payment_session_id: string }
  | {
      gateway: "razorpay";
      key: string;
      order_id: string;
      amount: number;
      currency: string;
      name: string;
      description: string;
      prefill: Record<string, string>;
    };

type Started = { public_id: string; access_key: string; order_url: string; client: Client };

const SCRIPTS = {
  razorpay: "https://checkout.razorpay.com/v1/checkout.js",
  cashfree: "https://sdk.cashfree.com/js/v3/cashfree.js",
} as const;

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      s.remove(); // so the next try loads it again
      reject(new Error("The payment window couldn't load. Check your connection and try again."));
    };
    document.body.appendChild(s);
  });
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.ok === false) throw new Error(json.error ?? "Something went wrong. Please try again.");
  return json as T;
}

export default function CheckoutForm({
  slug,
  token,
  accent,
  priceLabel,
}: {
  slug: string;
  token: string | null;
  accent: string;
  priceLabel: string;
}) {
  const [form, setForm] = useState({ name: "", email: "", phone: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stubOrder, setStubOrder] = useState<Started | null>(null);

  async function openRazorpay(s: Started & { client: Extract<Client, { gateway: "razorpay" }> }) {
    await loadScript(SCRIPTS.razorpay);
    const c = s.client;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const Razorpay = (window as any).Razorpay;
    const rzp = new Razorpay({
      key: c.key,
      order_id: c.order_id,
      amount: c.amount,
      currency: c.currency,
      name: c.name,
      description: c.description,
      prefill: c.prefill,
      theme: { color: accent },
      handler: async (resp: Record<string, string>) => {
        try {
          await post(`/api/checkout/verify`, resp);
        } catch {
          // The webhook still confirms the payment; the order page checks again.
        }
        window.location.href = s.order_url;
      },
      modal: { ondismiss: () => setBusy(false) },
    });
    rzp.on("payment.failed", () => {
      setError("The payment didn't go through. You can try again.");
      setBusy(false);
    });
    rzp.open();
  }

  async function openCashfree(s: Started & { client: Extract<Client, { gateway: "cashfree" }> }) {
    await loadScript(SCRIPTS.cashfree);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cashfree = (window as any).Cashfree({ mode: s.client.mode });
    // Cashfree sends the buyer to the order page (return_url) when payment ends.
    await cashfree.checkout({ paymentSessionId: s.client.payment_session_id, redirectTarget: "_self" });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const s = await post<Started>(`/api/checkout`, { slug, t: token, ...form });
      if (s.client.gateway === "razorpay") return await openRazorpay(s as never);
      if (s.client.gateway === "cashfree") return await openCashfree(s as never);
      setStubOrder(s);
      setBusy(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      setBusy(false);
    }
  }

  async function stub(outcome: "paid" | "failed") {
    if (!stubOrder) return;
    setBusy(true);
    try {
      await post(`/api/checkout/stub`, { public_id: stubOrder.public_id, access_key: stubOrder.access_key, outcome });
      window.location.href = stubOrder.order_url;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Test payment failed");
      setBusy(false);
    }
  }

  const input = "w-full rounded-lg border border-zinc-300 bg-white px-3 py-2.5 text-base outline-none focus:border-zinc-500";

  if (stubOrder) {
    return (
      <div className="space-y-3">
        <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Test mode: no real money moves. Pick what should happen.
        </p>
        <button disabled={busy} onClick={() => stub("paid")} className="w-full rounded-lg px-4 py-3 font-semibold text-white" style={{ background: accent }}>
          Pay (test)
        </button>
        <button disabled={busy} onClick={() => stub("failed")} className="w-full rounded-lg border border-zinc-300 px-4 py-3 font-semibold">
          Fail (test)
        </button>
        {error && <p className="text-sm text-rose-600">{error}</p>}
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <label className="block space-y-1 text-sm">
        <span className="font-medium">Full name</span>
        <input className={input} required maxLength={80} autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
      </label>
      <label className="block space-y-1 text-sm">
        <span className="font-medium">Email</span>
        <input className={input} required type="email" maxLength={120} autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <span className="text-xs text-zinc-500">Your order details are sent here.</span>
      </label>
      <label className="block space-y-1 text-sm">
        <span className="font-medium">Mobile number</span>
        <div className="flex">
          <span className="rounded-l-lg border border-r-0 border-zinc-300 bg-zinc-100 px-3 py-2.5 text-base text-zinc-600">+91</span>
          <input
            className={`${input} rounded-l-none`}
            required
            inputMode="numeric"
            pattern="[0-9 ]{10,12}"
            maxLength={12}
            autoComplete="tel-national"
            value={form.phone}
            onChange={(e) => setForm({ ...form, phone: e.target.value })}
          />
        </div>
      </label>
      {error && <p className="text-sm text-rose-600">{error}</p>}
      <button
        type="submit"
        disabled={busy}
        className="w-full rounded-lg px-4 py-3 text-base font-semibold text-white disabled:opacity-60"
        style={{ background: accent }}
      >
        {busy ? "Opening payment…" : `Pay ${priceLabel}`}
      </button>
    </form>
  );
}
