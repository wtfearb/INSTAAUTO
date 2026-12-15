import type { NextRequest } from "next/server";

/**
 * The caller's address for rate limits.
 *
 * The left of X-Forwarded-For is whatever the caller sent, so it can be faked. Each trusted proxy
 * appends the address it saw, so we count TRUSTED_PROXY_HOPS entries in from the right (default 1:
 * one proxy, such as CloudFront in front of Amplify). Check this against the real host in stage B.
 */
export function clientIp(req: NextRequest): string {
  const hops = Math.max(1, Math.min(5, Number(process.env.TRUSTED_PROXY_HOPS) || 1));
  const parts = (req.headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const fromProxy = parts.length ? parts[Math.max(0, parts.length - hops)] : "";
  return (fromProxy || req.headers.get("x-real-ip") || "unknown").slice(0, 64);
}
