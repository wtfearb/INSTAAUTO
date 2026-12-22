/** Small input validators (no extra dependencies). Each throws InputError with a readable message. */
export class InputError extends Error {}

export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function str(v: unknown, field: string, opts: { max?: number; required?: boolean } = {}): string | null {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) {
    if (opts.required) throw new InputError(`${field} is required`);
    return null;
  }
  if (typeof v !== "string") throw new InputError(`${field} must be text`);
  const t = v.trim();
  if (opts.max && t.length > opts.max) throw new InputError(`${field} must be at most ${opts.max} characters`);
  return t;
}

export function int(v: unknown, field: string, min: number, max: number): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new InputError(`${field} must be a whole number from ${min} to ${max}`);
  }
  return n;
}

export function bool(v: unknown, field: string): boolean | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "boolean") throw new InputError(`${field} must be true or false`);
  return v;
}

export function isoDate(v: unknown, field: string): string | null {
  const s = str(v, field);
  if (!s) return null;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new InputError(`${field} must be a date`);
  return d.toISOString();
}

/** A calendar day such as 2026-12-31, that really exists. */
export function day(v: unknown, field: string): string | null {
  const s = str(v, field);
  if (!s) return null;
  const d = new Date(`${s}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    throw new InputError(`${field} must be a real date, like 2026-12-31`);
  }
  return s;
}

/** A phone number's digits for wa.me, or null when the country code is missing. */
export function whatsappDigits(s: string): string | null {
  const digits = s.replace(/\D/g, "");
  // An Indian mobile number on its own: wa.me would open a chat with another country's number.
  const noCountryCode = !s.trim().startsWith("+") && /^0?[6-9]\d{9}$/.test(digits);
  return digits.length < 10 || digits.length > 15 || noCountryCode ? null : digits;
}

export function httpsUrl(v: unknown, field: string): string | null {
  const s = str(v, field, { max: 2000 });
  if (!s) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new InputError(`${field} must be a full link starting with https://`);
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && u.hostname === "127.0.0.1")) {
    throw new InputError(`${field} must start with https://`);
  }
  return u.toString();
}

export function uuidOrNull(v: unknown, field: string): string | null {
  const s = str(v, field);
  if (!s) return null;
  if (!UUID.test(s)) throw new InputError(`${field} is not a valid id`);
  return s;
}

/** The id in an address like /api/rules/<id>. */
export function requireId(v: unknown): string {
  const id = uuidOrNull(v, "This");
  if (!id) throw new InputError("The id is missing");
  return id;
}

export function slug(v: unknown, field: string): string {
  const s = str(v, field, { required: true, max: 60 })!;
  const out = s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!out) throw new InputError(`${field} must contain letters or numbers`);
  return out;
}

export function errorResponse(err: unknown): { status: number; body: { ok: false; error: string } } {
  if (err instanceof InputError) return { status: 400, body: { ok: false, error: err.message } };
  const msg = err instanceof Error ? err.message : "Unexpected error";
  return { status: 500, body: { ok: false, error: msg } };
}

/**
 * Where a DM sends buyers when there is no store: the seller's website (https) or a WhatsApp
 * number, which becomes a wa.me link. Anything else is refused so a DM can never carry a
 * javascript:, data: or plain-http link.
 */
export function destination(v: unknown, field: string): string | null {
  const s = str(v, field, { max: 500 });
  if (!s) return null;
  if (/^\+?[\d\s()-]{8,20}$/.test(s)) {
    const digits = whatsappDigits(s);
    if (!digits) {
      throw new InputError(`${field}: a WhatsApp number needs its country code, like +91 98765 43210`);
    }
    return `https://wa.me/${digits}`;
  }
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new InputError(`${field} must be a website link starting with https://, or a WhatsApp number`);
  }
  if (u.protocol !== "https:") throw new InputError(`${field} must start with https://`);
  if (u.username || u.password) throw new InputError(`${field} must not contain a username or password`);
  return u.toString();
}

/** Re-checks a stored destination before redirecting to it. */
export function safeDestination(v: string | null | undefined): string | null {
  if (!v) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

export function email(v: unknown, field: string): string {
  const s = str(v, field, { required: true, max: 200 })!.toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) throw new InputError(`${field} doesn't look like an email address`);
  return s;
}
