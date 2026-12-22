"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { api, Badge, Button, Card, ErrorLine, timeAgo, useNewest } from "./ui";

type Order = {
  id: string;
  public_id: string;
  product_title: string;
  buyer_name: string;
  buyer_email: string;
  buyer_phone: string;
  amount_paise: number;
  gateway: string;
  gateway_payment_id: string | null;
  status: string;
  paid_at: string | null;
  created_at: string;
  ig_username: string | null;
  rule_name: string | null;
};

const FILTERS = [
  ["PAID", "Paid"],
  ["", "All"],
  ["CREATED", "Not finished"],
  ["FAILED", "Failed"],
] as const;

const inr = (p: number) => `₹${(p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export default function OrdersTab() {
  const [filter, setFilter] = useState<string>("PAID");
  const [orders, setOrders] = useState<Order[]>([]);
  const [error, setError] = useState<string | null>(null);

  const newest = useNewest();

  const load = useCallback(async () => {
    const isNewest = newest();
    setError(null);
    try {
      const r = await api<{ orders: Order[] }>(`/api/admin/orders?limit=100${filter ? `&status=${filter}` : ""}`);
      if (isNewest()) setOrders(r.orders);
    } catch (e) {
      if (isNewest()) setError(e instanceof Error ? e.message : "Failed to load orders");
    }
  }, [filter, newest]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card
      title="Orders"
      actions={
        <Button onClick={() => void load()}>
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </Button>
      }
    >
      <div className="mb-3 flex flex-wrap gap-1">
        {FILTERS.map(([k, label]) => (
          <button
            key={k}
            onClick={() => setFilter(k)}
            className={`rounded-md border px-2 py-1 text-xs ${filter === k ? "border-indigo-500 text-white" : "border-zinc-700 text-zinc-400"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <ErrorLine error={error} />
      {orders.length === 0 ? (
        <p className="text-sm text-zinc-400">No orders here yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-zinc-500">
              <tr>
                <th className="py-2 pr-3">When</th>
                <th className="py-2 pr-3">Buyer</th>
                <th className="py-2 pr-3">Product</th>
                <th className="py-2 pr-3">Amount</th>
                <th className="py-2 pr-3">From</th>
                <th className="py-2 pr-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800 text-zinc-200">
              {orders.map((o) => (
                <tr key={o.id}>
                  <td className="py-2 pr-3 text-zinc-400">{timeAgo(o.paid_at ?? o.created_at)}</td>
                  <td className="py-2 pr-3">
                    <p>{o.buyer_name}</p>
                    <p className="text-zinc-500">{o.buyer_email} · {o.buyer_phone}</p>
                  </td>
                  <td className="py-2 pr-3">
                    <p>{o.product_title}</p>
                    <p className="text-zinc-500">Order {o.public_id}{o.gateway_payment_id ? ` · ${o.gateway} ${o.gateway_payment_id}` : ""}</p>
                  </td>
                  <td className="py-2 pr-3">{inr(o.amount_paise)}</td>
                  <td className="py-2 pr-3 text-zinc-400">
                    {o.ig_username ? `@${o.ig_username}` : "Direct visit"}
                    {o.rule_name && <p>{o.rule_name}</p>}
                  </td>
                  <td className="py-2 pr-3"><Badge status={o.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
