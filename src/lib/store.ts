import { query } from "@/db/client";
import type { ProductRow, TenantRow, TenantSettingsRow } from "@/db/types";
import { getPrimaryTenant, getSettings } from "@/lib/tenant";

export interface Store {
  tenant: TenantRow;
  settings: TenantSettingsRow;
}

/** The one store this deployment serves, or null before setup. */
export async function loadStore(): Promise<Store | null> {
  const tenant = await getPrimaryTenant();
  if (!tenant) return null;
  return { tenant, settings: await getSettings(tenant.id) };
}

export async function activeProductBySlug(tenantId: string, slug: string): Promise<ProductRow | null> {
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return null;
  const res = await query<ProductRow>(
    `SELECT * FROM products WHERE tenant_id = $1 AND slug = $2 AND is_active = TRUE`,
    [tenantId, slug]
  );
  return res.rows[0] ?? null;
}

export async function activeProducts(tenantId: string): Promise<ProductRow[]> {
  const res = await query<ProductRow>(
    `SELECT * FROM products WHERE tenant_id = $1 AND is_active = TRUE ORDER BY created_at DESC`,
    [tenantId]
  );
  return res.rows;
}

export function formatInr(paise: number): string {
  const rupees = paise / 100;
  return `₹${rupees.toLocaleString("en-IN", {
    minimumFractionDigits: Number.isInteger(rupees) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

/** Only a plain hex colour reaches inline styles. */
export function safeAccent(color: string | null | undefined): string {
  return color && /^#[0-9a-fA-F]{6}$/.test(color) ? color : "#4f46e5";
}

/** Link tokens are short random ids; anything else is ignored. */
export function cleanToken(t: string | null | undefined): string | null {
  return t && /^[A-Za-z0-9]{4,40}$/.test(t) ? t : null;
}

export function digitsOnly(phone: string | null | undefined): string {
  return (phone ?? "").replace(/\D/g, "");
}
