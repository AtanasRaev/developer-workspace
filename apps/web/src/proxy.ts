import { type NextRequest, NextResponse } from "next/server";
import { getAuthEnv } from "@/lib/env/server";
import { buildCsp, createNonce, RESTRICTIVE_CSP } from "@/lib/security/csp";
import { applyHsts } from "@/lib/security/hsts";
import { sessionCookieName } from "@/lib/security/session-cookie";

/**
 * Next.js proxy (Next.js 16 name of middleware). It applies these rules:
 *
 * 1. An optimistic session check for `/app`: a request without a session cookie goes to
 *    `/sign-in`. The proxy does not read the database. The `(app)` layout does the real session
 *    check with `requireAuth`. The proxy never sends `/sign-in` or `/sign-up` to `/app`: a stale
 *    cookie would then cause a redirect loop.
 * 2. A Content Security Policy with a new nonce on each HTML page response.
 * 3. Trailing-slash redirects with the security headers.
 * 4. HSTS when the trusted proxy reports a public HTTPS connection.
 *
 * Read the public origin from the environment. Keep database and auth initialization out of the proxy.
 */

export const SIGN_IN_PATH = "/sign-in";

export function isAppPath(pathname: string): boolean {
  return pathname === "/app" || pathname.startsWith("/app/");
}

export function proxy(request: NextRequest): NextResponse {
  const response = routeRequest(request);
  applyHsts(request.headers, response.headers);
  return response;
}

function routeRequest(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  if (pathname !== "/" && pathname.endsWith("/")) {
    const target = new URL(request.url);
    target.pathname = pathname.slice(0, -1);
    return NextResponse.redirect(target, {
      status: 308,
      headers: { "Content-Security-Policy": RESTRICTIVE_CSP },
    });
  }

  if (isAppPath(pathname)) {
    const origin = getAuthEnv().BETTER_AUTH_URL;
    if (!request.cookies.get(sessionCookieName(origin))?.value) {
      return NextResponse.redirect(new URL(SIGN_IN_PATH, origin), {
        headers: { "Content-Security-Policy": RESTRICTIVE_CSP },
      });
    }
  }

  if (pathname === "/api" || pathname.startsWith("/api/")) {
    return NextResponse.next();
  }

  // A missing asset can render the same HTML 404 page as any other missing page.
  const nonce = createNonce();
  const csp = buildCsp(nonce, { dev: process.env.NODE_ENV === "development" });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  // Skip auth handlers so the rewrite can check the original forwarding header.
  // Trailing-slash redirects still run before routing.
  matcher: ["/:path+/", "/((?!api/auth/).*)"],
};
