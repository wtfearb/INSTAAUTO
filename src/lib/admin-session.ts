/**
 * The admin's signed-in cookie: an end time plus a signature, so nothing is stored. The signing key
 * is made from ADMIN_PASSWORD and TOKEN_ENCRYPTION_KEY, so changing either one ends every sign-in.
 * Uses Web Crypto because the middleware runs where node:crypto is not available.
 */
export const ADMIN_COOKIE = "ia_admin";
export const ADMIN_SESSION_SECONDS = 7 * 24 * 60 * 60;

async function signingKey(password: string): Promise<CryptoKey> {
  const secret = `admin-session:${process.env.TOKEN_ENCRYPTION_KEY ?? ""}:${password}`;
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

export async function createAdminSession(now = Date.now()): Promise<string> {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) throw new Error("ADMIN_PASSWORD is not configured");
  const expires = String(Math.floor(now / 1000) + ADMIN_SESSION_SECONDS);
  const sig = await crypto.subtle.sign("HMAC", await signingKey(password), new TextEncoder().encode(expires));
  return `${expires}.${Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** True only for a cookie we signed with today's password that has not run out. */
export async function verifyAdminSession(token: string | undefined, now = Date.now()): Promise<boolean> {
  const password = process.env.ADMIN_PASSWORD;
  const m = /^(\d{1,12})\.([0-9a-f]{64})$/.exec(token ?? "");
  if (!password || !m) return false;
  const sig = Uint8Array.from(m[2]!.match(/../g)!, (h) => parseInt(h, 16));
  const signed = await crypto.subtle.verify("HMAC", await signingKey(password), sig, new TextEncoder().encode(m[1]!));
  return signed && Number(m[1]) * 1000 > now;
}
