import { NextRequest, NextResponse } from "next/server";

const BYPASS_PREFIXES = [
  "/api/webhooks/",
  "/api/auth/",
  "/api/worker/",
  "/api/cron/",
  "/privacy",
  "/data-deletion",
  "/_next/",
];

const PROTECTED_PREFIXES = [
  "/api/dashboard",
  "/api/rules",
  "/api/jobs",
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

function isProtectedPath(pathname: string): boolean {
  if (pathname === "/favicon.ico") {
    return false;
  }
  for (const prefix of BYPASS_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(prefix)) {
      return false;
    }
  }
  if (pathname === "/") {
    return true;
  }
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  if (!isProtectedPath(pathname)) {
    return NextResponse.next();
  }

  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminPassword) {
    if (process.env.NODE_ENV === "production") {
      return new NextResponse("ADMIN_PASSWORD is not configured", {
        status: 503,
      });
    }
    return NextResponse.next();
  }

  const authHeader = req.headers.get("authorization");
  if (authHeader && authHeader.startsWith("Basic ")) {
    const base64 = authHeader.slice("Basic ".length).trim();
    try {
      const decoded = atob(base64);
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
    headers: {
      "WWW-Authenticate": 'Basic realm="MetaAuto Admin"',
    },
  });
}

export const config = {
  matcher: [
    "/",
    "/api/dashboard/:path*",
    "/api/rules/:path*",
    "/api/jobs/:path*",
    "/api/webhooks/:path*",
    "/api/auth/:path*",
    "/api/worker/:path*",
    "/api/cron/:path*",
    "/privacy",
    "/data-deletion",
  ],
};

