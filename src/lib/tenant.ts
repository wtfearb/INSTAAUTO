import type { PoolClient } from "pg";
import { query } from "@/db/client";
import type { TenantRow, TenantSettingsRow } from "@/db/types";
import { pinnedIgAccountId } from "@/lib/config";
import { encryptToken } from "@/lib/crypto";
import { MetaApiError } from "@/lib/meta-api";

type Q = Pick<PoolClient, "query">;

/**
 * This deployment serves one Instagram account (white-label, one deployment per client).
 * If IG_ACCOUNT_ID is set, only that account is ever used; otherwise the oldest tenant.
 */
export async function getPrimaryTenant(db: Q = { query } as unknown as Q): Promise<TenantRow | null> {
  await ensureDefaultTenantSeeded();
  const pinned = pinnedIgAccountId();
  const res = pinned
    ? await db.query<TenantRow>(`SELECT * FROM tenants WHERE ig_account_id = $1 LIMIT 1`, [pinned])
    : await db.query<TenantRow>(`SELECT * FROM tenants ORDER BY created_at ASC LIMIT 1`);
  return res.rows[0] ?? null;
}

export async function getSettings(
  tenantId: string,
  db: Q = { query } as unknown as Q
): Promise<TenantSettingsRow> {
  await db.query(
    `INSERT INTO tenant_settings (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING`,
    [tenantId]
  );
  const res = await db.query<TenantSettingsRow>(
    `SELECT * FROM tenant_settings WHERE tenant_id = $1`,
    [tenantId]
  );
  return res.rows[0]!;
}

/**
 * Code 190 means Instagram ended the connection: mark it, so the admin page says to reconnect
 * (INC-03). Only for the token that failed, so a late answer can't undo a new connection.
 */
export async function markIfEnded(tenant: Pick<TenantRow, "id" | "access_token_enc">, err: unknown): Promise<void> {
  if (!(err instanceof MetaApiError) || err.code !== 190) return;
  await query(`UPDATE tenants SET token_status = 'EXPIRED', updated_at = NOW() WHERE id = $1 AND access_token_enc = $2`, [
    tenant.id,
    tenant.access_token_enc,
  ]);
}

/** True when the account id belongs to this deployment (or no pin is configured). */
export function isAllowedAccount(igAccountId: string): boolean {
  const pinned = pinnedIgAccountId();
  return !pinned || pinned === igAccountId;
}

/** Seeds the tenant from IG_ACCOUNT_ID + META_ACCESS_TOKEN on first run (manual-token setup). */
export async function ensureDefaultTenantSeeded(): Promise<void> {
  const igAccountId = process.env.IG_ACCOUNT_ID?.trim();
  const accessToken = process.env.META_ACCESS_TOKEN?.trim();
  if (!igAccountId || !accessToken) {
    return;
  }
  const existing = await query<{ id: string }>(
    `SELECT id FROM tenants WHERE ig_account_id = $1 LIMIT 1`,
    [igAccountId]
  );
  if (existing.rows.length > 0) {
    return;
  }
  await query(
    `INSERT INTO tenants (ig_account_id, ig_username, access_token_enc, token_status, rate_limit_per_min)
     VALUES ($1, $2, $3, 'ACTIVE', 12)
     ON CONFLICT (ig_account_id) DO NOTHING`,
    [igAccountId, process.env.IG_USERNAME?.trim() || "", encryptToken(accessToken)]
  );
}
