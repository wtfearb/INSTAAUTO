import { bool, httpsUrl, InputError, slug, str } from "@/lib/validate";

/** Rupees as typed by the owner ("499" or "499.50") to paise. */
export function rupeesToPaise(v: unknown, field: string, required: boolean): number | null {
  if (v === undefined || v === null || v === "") {
    if (required) throw new InputError(`${field} is required`);
    return null;
  }
  const n = typeof v === "number" ? v : Number(String(v).replace(/[₹,\s]/g, ""));
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw new InputError(`${field} must be an amount in rupees`);
  return Math.round(n * 100);
}

/** The link name when the owner left it empty: made from the title. */
function slugFromTitle(title: unknown): string {
  const words = str(title, "Title", { required: true })!;
  const made = words.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60).replace(/^-+|-+$/g, "");
  if (!made) throw new InputError("Add a link name in English letters, since the title has none");
  return made;
}

export function checkDelivery(p: { delivery_type?: unknown; delivery_url?: unknown }): void {
  if (p.delivery_type === "DIGITAL" && !p.delivery_url) {
    throw new InputError("A digital product needs the download or access link buyers get after paying");
  }
}

/** Validated product fields. partial=true for PATCH (only fields present in the body). */
export function parseProduct(b: Record<string, unknown>, partial: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const has = (k: string) => !partial || k in b;
  if (has("title")) out.title = str(b.title, "Title", { required: true, max: 120 });
  if (has("slug")) out.slug = str(b.slug, "Link name") ? slug(b.slug, "Link name") : slugFromTitle(b.title);
  if (has("subtitle")) out.subtitle = str(b.subtitle, "Subtitle", { max: 200 }) ?? "";
  if (has("description")) out.description = str(b.description, "Description", { max: 5000 }) ?? "";
  if (has("image_url")) out.image_url = httpsUrl(b.image_url, "Image link");
  if (has("price")) {
    const p = rupeesToPaise(b.price, "Price", true)!;
    if (p < 100) throw new InputError("Price must be at least ₹1");
    out.price_paise = p;
  }
  if (has("compare_at")) out.compare_at_paise = rupeesToPaise(b.compare_at, "Original price", false);
  if (has("delivery_type")) {
    const d = str(b.delivery_type, "Delivery", { required: !partial }) ?? "DIGITAL";
    if (!["DIGITAL", "WHATSAPP", "MANUAL"].includes(d)) throw new InputError("Delivery must be DIGITAL, WHATSAPP or MANUAL");
    out.delivery_type = d;
  }
  if (has("delivery_url")) out.delivery_url = httpsUrl(b.delivery_url, "Download or access link");
  if (has("delivery_note")) out.delivery_note = str(b.delivery_note, "Note after payment", { max: 1000 }) ?? "";
  if (has("is_active")) out.is_active = bool(b.is_active, "Active") ?? true;
  if (!partial) checkDelivery(out);
  return out;
}
