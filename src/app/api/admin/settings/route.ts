import { after, NextRequest, NextResponse } from "next/server";
import { query } from "@/db/client";
import type { TenantSettingsRow } from "@/db/types";
import { fail, readJson, requireTenant } from "@/lib/admin";
import { storeEnabled } from "@/lib/config";
import { getSettings } from "@/lib/tenant";
import { sendDueSoon, sendWindow } from "@/lib/worker";
import { bool, httpsUrl, InputError, int, str, whatsappDigits } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  try {
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;
    return NextResponse.json({ ok: true, settings: await getSettings(tenant.id) });
  } catch (err) {
    return fail(err);
  }
}

const REQUIRED = new Set(["paused", "pace_per_min", "pace_per_hour", "public_reply_enabled"]);

/** Only these fields can be changed; anything else in the body is ignored. */
const EDITABLE: Record<string, (v: unknown) => unknown> = {
  paused: (v) => bool(v, "Pause"),
  pace_per_min: (v) => int(v, "Messages per minute", 1, 12),
  pace_per_hour: (v) => int(v, "Messages per hour", 1, 750),
  public_reply_enabled: (v) => bool(v, "Public replies"),
  // The page sends every field. A new account has no store name yet, and without the store it needs none.
  store_name: (v) => str(v, "Store name", { max: 80, required: storeEnabled() }) ?? "",
  store_tagline: (v) => str(v, "Tagline", { max: 160 }) ?? "",
  logo_url: (v) => httpsUrl(v, "Logo link"),
  accent_color: (v) => {
    const s = str(v, "Accent colour", { required: true })!;
    if (!/^#[0-9a-fA-F]{6}$/.test(s)) throw new InputError("Accent colour must look like #1a2b3c");
    return s;
  },
  support_email: (v) => {
    const s = str(v, "Support email", { max: 200 });
    if (s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new InputError("Support email looks wrong");
    return s;
  },
  whatsapp_number: (v) => {
    const s = str(v, "WhatsApp number", { max: 20 });
    if (!s) return null;
    const digits = whatsappDigits(s);
    if (!digits) {
      throw new InputError("WhatsApp number must include the country code, like 919876543210");
    }
    return digits;
  },
};

export async function PATCH(req: NextRequest) {
  const deadline = sendWindow();
  try {
    const tenant = await requireTenant();
    if (tenant instanceof NextResponse) return tenant;
    await getSettings(tenant.id);
    const body = await readJson(req);
    const sets: string[] = [];
    const values: unknown[] = [tenant.id];
    for (const [key, parse] of Object.entries(EDITABLE)) {
      if (!(key in body)) continue;
      const value = parse(body[key]);
      if (value === null && REQUIRED.has(key)) throw new InputError(`${key} cannot be empty`);
      values.push(value);
      sets.push(`${key} = $${values.length}`);
    }
    if (sets.length === 0) throw new InputError("Nothing to change");
    const res = await query<TenantSettingsRow>(
      `UPDATE tenant_settings SET ${sets.join(", ")}, updated_at = NOW() WHERE tenant_id = $1 RETURNING *`,
      values
    );
    if (body.paused === false) {
      // Messages held back by the pause go out now instead of waiting out their delay.
      await query(
        `UPDATE outbound_jobs SET scheduled_for = NOW(), updated_at = NOW()
         WHERE tenant_id = $1 AND status = 'PENDING' AND last_error = 'Sending is paused in settings'`,
        [tenant.id]
      );
      after(() => sendDueSoon(deadline));
    }
    return NextResponse.json({ ok: true, settings: res.rows[0] });
  } catch (err) {
    return fail(err);
  }
}
