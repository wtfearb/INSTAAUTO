"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { api, Button, Card, ErrorLine, shortText, timeAgo } from "./ui";

interface Post {
  media_id: string;
  caption: string | null;
  permalink: string | null;
  thumbnail_url: string | null;
  media_type: string | null;
  posted_at: string | null;
  is_selected: boolean;
  last_polled_at: string | null;
  comments_seen: number;
  dms_sent: number;
}

export default function PostsTab() {
  const [posts, setPosts] = useState<Post[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (refresh: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<{ media: Post[]; refreshError: string | null }>(
        `/api/admin/media${refresh ? "?refresh=1" : ""}`
      );
      setPosts(res.media);
      if (res.refreshError) setError(`Couldn't read new posts from Instagram: ${res.refreshError}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load posts");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(true);
  }, [load]);

  async function toggle(p: Post) {
    setError(null);
    try {
      await api(`/api/admin/media/${p.media_id}`, {
        method: "PATCH",
        body: JSON.stringify({ is_selected: !p.is_selected }),
      });
      setPosts((prev) => prev.map((x) => (x.media_id === p.media_id ? { ...x, is_selected: !x.is_selected } : x)));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update");
    }
  }

  return (
    <Card
      title="Posts to watch"
      actions={
        <Button onClick={() => void load(true)} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh from Instagram
        </Button>
      }
    >
      <p className="mb-3 text-xs text-zinc-400">
        Watched posts are checked for new comments every few minutes. A campaign can also name one post directly.
      </p>
      <ErrorLine error={error} />
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {posts.map((p) => (
          <div
            key={p.media_id}
            className={`flex gap-3 rounded-lg border p-3 ${
              p.is_selected ? "border-indigo-500/60 bg-indigo-950/20" : "border-zinc-800 bg-zinc-950/40"
            }`}
          >
            {p.thumbnail_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={p.thumbnail_url} alt="" className="h-20 w-20 flex-none rounded object-cover" />
            ) : (
              <div className="h-20 w-20 flex-none rounded bg-zinc-800" />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-xs text-zinc-200">{shortText(p.caption, 90) || "(no caption)"}</p>
              <p className="text-[11px] text-zinc-500">
                {p.media_type ?? "Post"} · {timeAgo(p.posted_at)} · checked {timeAgo(p.last_polled_at)}
              </p>
              <p className="text-[11px] text-zinc-400">
                {p.comments_seen} comments seen · {p.dms_sent} DMs sent
              </p>
              <div className="flex items-center gap-2 pt-1">
                <Button kind={p.is_selected ? "primary" : "default"} onClick={() => void toggle(p)}>
                  {p.is_selected ? "Watching" : "Watch"}
                </Button>
                {p.permalink && (
                  <a href={p.permalink} target="_blank" rel="noreferrer" className="text-[11px] text-indigo-300 hover:underline">
                    Open
                  </a>
                )}
              </div>
            </div>
          </div>
        ))}
        {posts.length === 0 && !loading && <p className="text-sm text-zinc-500">No posts yet.</p>}
      </div>
    </Card>
  );
}
