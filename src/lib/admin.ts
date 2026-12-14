import { NextResponse } from "next/server";
import type { TenantRow } from "@/db/types";
import { getPrimaryTenant } from "@/lib/tenant";
import { errorResponse } from "@/lib/validate";

/** The connected account for admin APIs, or a 409 telling the owner to connect Instagram first. */
export async function requireTenant(): Promise<TenantRow | NextResponse> {
  const tenant = await getPrimaryTenant();
  if (!tenant) {
    return NextResponse.json(
      { ok: false, error: "Connect your Instagram account first (Settings, Connect Instagram)." },
      { status: 409 }
    );
  }
  return tenant;
}

export function fail(err: unknown): NextResponse {
  const { status, body } = errorResponse(err);
  return NextResponse.json(body, { status });
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
