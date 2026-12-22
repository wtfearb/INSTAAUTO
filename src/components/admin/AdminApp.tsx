"use client";

import { useEffect, useState } from "react";
import CampaignsTab from "./CampaignsTab";
import ClientsTab from "./ClientsTab";
import CommentsTab from "./CommentsTab";
import OrdersTab from "./OrdersTab";
import OverviewTab from "./OverviewTab";
import PostsTab from "./PostsTab";
import ProductsTab from "./ProductsTab";
import QueueTab from "./QueueTab";
import SettingsTab from "./SettingsTab";
import { api } from "./ui";

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "posts", label: "Posts" },
  { key: "products", label: "Products" },
  { key: "campaigns", label: "Campaigns" },
  { key: "comments", label: "Comments" },
  { key: "orders", label: "Orders" },
  { key: "queue", label: "Queue" },
  { key: "clients", label: "Clients" },
  { key: "settings", label: "Settings" },
] as const;
type TabKey = (typeof TABS)[number]["key"];
const STORE_TABS: TabKey[] = ["products", "orders"];

export default function AdminApp({ notice, storeOn }: { notice: string | null; storeOn: boolean }) {
  const tabs = TABS.filter((t) => storeOn || !STORE_TABS.includes(t.key));
  const [tab, setTab] = useState<TabKey>("overview");
  const [account, setAccount] = useState<{ username: string; tokenStatus: string } | null>(null);
  const [connected, setConnected] = useState<boolean | null>(null);

  useEffect(() => {
    const openFromHash = () => {
      const fromHash = window.location.hash.replace("#", "") as TabKey;
      if (tabs.some((t) => t.key === fromHash)) setTab(fromHash);
    };
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    api<{ account: { username: string }; token: { status: string } }>(`/api/admin/health`)
      .then((h) => {
        setAccount({ username: h.account.username, tokenStatus: h.token.status });
        setConnected(true);
      })
      .catch(() => setConnected(false));
    return () => window.removeEventListener("hashchange", openFromHash);
  }, []);

  function go(k: TabKey) {
    setTab(k);
    window.history.replaceState(null, "", `#${k}`);
  }

  async function signOut() {
    await fetch("/api/admin-session", { method: "DELETE" }).catch(() => null);
    window.location.assign("/admin/login");
  }

  return (
    <div className="space-y-4">
      {notice && (
        <p className="rounded-md border border-indigo-700 bg-indigo-950/40 px-3 py-2 text-xs text-indigo-200">{notice}</p>
      )}
      {connected === false && tab !== "settings" && (
        <p className="rounded-md border border-amber-700 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
          No Instagram account is connected yet. Open Settings and press Connect Instagram.
        </p>
      )}
      <nav className="flex flex-wrap gap-1 border-b border-zinc-800">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => go(t.key)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${
              tab === t.key ? "border-indigo-500 text-white" : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {t.label}
          </button>
        ))}
        <button onClick={signOut} className="ml-auto px-3 py-2 text-sm text-zinc-400 hover:text-zinc-200">
          Sign out
        </button>
      </nav>
      {tab === "overview" && <OverviewTab storeOn={storeOn} />}
      {tab === "posts" && <PostsTab />}
      {storeOn && tab === "products" && <ProductsTab />}
      {tab === "campaigns" && <CampaignsTab storeOn={storeOn} />}
      {tab === "comments" && <CommentsTab />}
      {storeOn && tab === "orders" && <OrdersTab />}
      {tab === "queue" && <QueueTab />}
      {tab === "clients" && <ClientsTab />}
      {tab === "settings" && <SettingsTab account={account} />}
    </div>
  );
}
