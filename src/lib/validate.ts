/** Small input validators (no extra dependencies). Each throws InputError with a readable message. */
export class InputError extends Error {}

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
  if (!/^[0-9a-f-]{36}$/i.test(s)) throw new InputError(`${field} is not a valid id`);
  return s;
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
