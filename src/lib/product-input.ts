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

/** Validated product fields. partial=true for PATCH (only fields present in the body). */
export function parseProduct(b: Record<string, unknown>, partial: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const has = (k: string) => !partial || k in b;
  if (has("title")) out.title = str(b.title, "Title", { required: true, max: 120 });
  if (has("slug") || (!partial && !b.slug)) out.slug = slug(b.slug ?? b.title, "Link name");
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
  if (!partial && out.delivery_type === "DIGITAL" && !out.delivery_url) {
    throw new InputError("A digital product needs the download or access link buyers get after paying");
  }
  return out;
}
