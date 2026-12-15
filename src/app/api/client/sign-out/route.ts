import { NextRequest, NextResponse } from "next/server";
import { publicBaseUrl } from "@/lib/config";
import { endSession, SESSION_COOKIE } from "@/lib/clients";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  await endSession(req.cookies.get(SESSION_COOKIE)?.value);
  const res = NextResponse.redirect(`${publicBaseUrl(req.nextUrl.origin)}/account/sign-in`, 303);
  res.cookies.delete(SESSION_COOKIE);
  return res;
}
