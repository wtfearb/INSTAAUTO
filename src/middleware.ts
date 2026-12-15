import { NextRequest, NextResponse } from "next/server";

/**
 * Admin pages and APIs need the admin password (HTTP Basic Auth). Everything else is public:
 * the storefront (/, /p, /l, /checkout, /order), webhooks (signed), cron and worker
 * (CRON_SECRET), the Meta login callback (signed state) and the privacy pages.
 */
const PROTECTED_PREFIXES = [
  "/admin",
  "/api/admin",
  "/api/dashboard",
  "/api/rules",
  "/api/jobs",
  "/api/auth/meta/start",
];

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** Store routes (PRD D34: off until Phase 4). They answer 404 unless STORE_ENABLED=1. */
const STORE_PREFIXES = [
  "/shop",
  "/p",
  "/checkout",
  "/order",
  "/api/checkout",
  "/api/payments",
  "/api/admin/products",
  "/api/admin/orders",
];

export function isStorePath(pathname: string): boolean {
  return STORE_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (isStorePath(pathname) && process.env.STORE_ENABLED !== "1") {
    return new NextResponse("Not found", { status: 404 });
  }
  if (!isProtectedPath(pathname)) {
    return NextResponse.next();
  }

  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminPassword) {
    if (process.env.NODE_ENV === "production") {
      return new NextResponse("ADMIN_PASSWORD is not configured", { status: 503 });
    }
    return NextResponse.next();
  }

  const authHeader = req.headers.get("authorization");
  if (authHeader && authHeader.startsWith("Basic ")) {
    try {
      const decoded = atob(authHeader.slice("Basic ".length).trim());
      const colonIdx = decoded.indexOf(":");
      const password = colonIdx >= 0 ? decoded.slice(colonIdx + 1) : "";
      if (constantTimeEqual(password, adminPassword)) {
        return NextResponse.next();
      }
    } catch {
      // Invalid base64 falls through to 401
    }
  }

  return new NextResponse("Unauthorized", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="INSTAAUTO Admin"' },
  });
}

export const config = {
  matcher: [
    "/shop",
    "/p/:path*",
    "/checkout/:path*",
    "/order/:path*",
    "/api/checkout/:path*",
    "/api/payments/:path*",
    "/admin",
    "/admin/:path*",
    "/api/admin/:path*",
    "/api/dashboard/:path*",
    "/api/rules/:path*",
    "/api/jobs/:path*",
    "/api/auth/meta/start",
  ],
};
