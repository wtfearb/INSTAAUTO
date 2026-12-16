import crypto from "node:crypto";
import { env } from "@/lib/config";

const AES_ALGO = "aes-256-gcm";

function keyFrom(secret: string): Buffer {
  return crypto.createHash("sha256").update(secret).digest();
}

/**
 * Phase 0 fix: tokens are encrypted ONLY with TOKEN_ENCRYPTION_KEY. The old code silently
 * fell back to META_APP_SECRET / CRON_SECRET, so rotating either one could lock the stored
 * Instagram token. Legacy keys are tried for decryption only when ALLOW_LEGACY_TOKEN_KEY=1.
 */
function primaryKey(): Buffer {
  const secret = env("TOKEN_ENCRYPTION_KEY");
  if (!secret) {
    throw new Error("TOKEN_ENCRYPTION_KEY must be set to encrypt or decrypt tokens");
  }
  return keyFrom(secret);
}

function decryptionKeys(): Buffer[] {
  const keys = [primaryKey()];
  if (env("ALLOW_LEGACY_TOKEN_KEY") === "1") {
    for (const name of ["META_APP_SECRET", "CRON_SECRET"]) {
      const v = env(name);
      if (v) {
        keys.push(keyFrom(v));
      }
    }
  }
  return keys;
}

export function encryptToken(plainText: string): string {
  const key = primaryKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(AES_ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptToken(cipherText: string): string {
  const parts = cipherText.split(":");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted token format");
  }
  const [ivHex, tagHex, dataHex] = parts;
  if (!ivHex || !tagHex || !dataHex) {
    throw new Error("Malformed encrypted token segments");
  }
  let lastErr: unknown = null;
  for (const key of decryptionKeys()) {
    try {
      const decipher = crypto.createDecipheriv(AES_ALGO, key, Buffer.from(ivHex, "hex"));
      decipher.setAuthTag(Buffer.from(tagHex, "hex"));
      return Buffer.concat([
        decipher.update(Buffer.from(dataHex, "hex")),
        decipher.final(),
      ]).toString("utf8");
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    `Token decryption failed (${lastErr instanceof Error ? lastErr.message : "unknown"}); was TOKEN_ENCRYPTION_KEY changed?`
  );
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) {
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}

export function hmacHex(secret: string, data: string): string {
  return crypto.createHmac("sha256", secret).update(data, "utf8").digest("hex");
}

export function verifyMetaSignature(
  rawBody: string,
  signatureHeader: string | null,
  appSecret: string
): boolean {
  if (!signatureHeader || !appSecret) {
    return false;
  }
  return timingSafeEqualStr(signatureHeader, `sha256=${hmacHex(appSecret, rawBody)}`);
}

export function verifyCronAuth(request: Request): boolean {
  const cronSecret = env("CRON_SECRET");
  if (!cronSecret) {
    return false;
  }
  const authHeader = request.headers.get("authorization");
  const customHeader = request.headers.get("x-cron-secret");
  let candidate: string | null = null;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    candidate = authHeader.slice("Bearer ".length).trim();
  } else if (customHeader) {
    candidate = customHeader.trim();
  }
  return candidate ? timingSafeEqualStr(candidate, cronSecret) : false;
}

/** URL-safe random id, e.g. for tracked link tokens and order ids. */
export function randomId(length = 10): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += alphabet[bytes[i]! % alphabet.length];
  }
  return out;
}

// --- Signed OAuth state (Phase 0 fix for the unauthenticated login callback) ---

function stateSecret(): string {
  const s = env("TOKEN_ENCRYPTION_KEY") ?? env("ADMIN_PASSWORD");
  if (!s) {
    throw new Error("TOKEN_ENCRYPTION_KEY must be set to sign OAuth state");
  }
  return `oauth-state:${s}`;
}

export function createOAuthState(nonce: string, ttlSeconds = 600): string {
  const payload = Buffer.from(
    JSON.stringify({ n: nonce, e: Math.floor(Date.now() / 1000) + ttlSeconds })
  ).toString("base64url");
  return `${payload}.${hmacHex(stateSecret(), payload)}`;
}

/** The nonce inside a state we signed and that has not expired, or null. */
export function readOAuthState(state: string | null): string | null {
  if (!state) return null;
  const [payload, sig] = state.split(".");
  if (!payload || !sig || !timingSafeEqualStr(sig, hmacHex(stateSecret(), payload))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { n?: string; e?: number };
    if (!parsed.n || !parsed.e || parsed.e < Math.floor(Date.now() / 1000)) return null;
    return parsed.n;
  } catch {
    return null;
  }
}

export function verifyOAuthState(state: string | null, cookieNonce: string | null): boolean {
  if (!state || !cookieNonce) {
    return false;
  }
  const [payload, sig] = state.split(".");
  if (!payload || !sig || !timingSafeEqualStr(sig, hmacHex(stateSecret(), payload))) {
    return false;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      n?: string;
      e?: number;
    };
    if (!parsed.n || !parsed.e || parsed.e < Math.floor(Date.now() / 1000)) {
      return false;
    }
    return timingSafeEqualStr(parsed.n, cookieNonce);
  } catch {
    return false;
  }
}
