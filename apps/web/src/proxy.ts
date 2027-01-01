import { type NextRequest, NextResponse } from "next/server";
import { EXPECTED_USER_ID_HEADER } from "@/lib/api/expected-user";
import { getAuthEnv } from "@/lib/env/server";
import { ADMIN_DENIAL_HEADER } from "@/lib/security/admin-routing";
import { buildCsp, createNonce, RESTRICTIVE_CSP } from "@/lib/security/csp";
import { applyHsts } from "@/lib/security/hsts";
import { sessionCookieName } from "@/lib/security/session-cookie";

/**
 * Next.js proxy (Next.js 16 name of middleware). It applies these rules:
 *
 * 1. An optimistic session check for `/app`: a request without a session cookie goes to
 *    `/sign-in`. This check does not read the database. The `(app)` layout does the full session
 *    check with `requireAuth`. The proxy never sends `/sign-in` or `/sign-up` to `/app`: a stale
 *    cookie would then cause a redirect loop.
 * 2. A Content Security Policy with a new nonce on each HTML page response.
 * 3. Trailing-slash redirects with the security headers.
 * 4. Requests without platform access use unknown routes before admin pages or handlers run.
 * 5. HSTS when the trusted proxy reports a public HTTPS connection.
 *
 * Read the public origin from the environment.
 */

export const SIGN_IN_PATH = "/sign-in";

export function isAppPath(pathname: string): boolean {
  return pathname === "/app" || pathname.startsWith("/app/");
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const response = await routeRequest(request);
  applyHsts(request.headers, response.headers);
  return response;
}

async function routeRequest(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;
  if (pathname !== "/" && pathname.endsWith("/")) {
    const target = new URL(request.url);
    target.pathname = pathname.slice(0, -1);
    return NextResponse.redirect(target, {
      status: 308,
      headers: { "Content-Security-Policy": RESTRICTIVE_CSP },
    });
  }

  let requestHeaders: Headers | undefined;
  if (pathname === "/admin" || pathname.startsWith("/admin/")) {
    requestHeaders = new Headers(request.headers);
    requestHeaders.delete(ADMIN_DENIAL_HEADER);
    if (!(await hasPlatformAccess(request))) {
      // The internal rewrite runs after the proxy. The marker stays in the request.
      requestHeaders.set(ADMIN_DENIAL_HEADER, "1");
    }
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

  const response = htmlResponse(requestHeaders ?? new Headers(request.headers));
  const expected = request.headers.get(EXPECTED_USER_ID_HEADER);
  if (expected && (isAppPath(pathname) || requestHeaders)) {
    const { readPageSession } = await import("@/lib/page-session");
    const account = await readPageSession(request.headers, { readOnly: true });
    if (account && account.userId !== expected) response.headers.set("x-account-changed", "1");
  }
  return response;
}

async function hasPlatformAccess(request: NextRequest) {
  if (!request.headers.has("cookie")) return false;
  const { readPlatformAdmin } = await import("@/modules/plans/authorization");
  return (await readPlatformAdmin(request)) !== null;
}

function htmlResponse(requestHeaders: Headers): NextResponse {
  // A missing asset can render the same HTML 404 page as any other missing page.
  const nonce = createNonce();
  const csp = buildCsp(nonce, { dev: process.env.NODE_ENV === "development" });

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
