import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";
import { buildCsp, createNonce } from "@/lib/security/csp";

/**
 * Next.js proxy (Next.js 16 name of middleware). It does two things only:
 *
 * 1. An optimistic session check for `/app`: a request without a session cookie goes to
 *    `/sign-in`. The proxy does not read the database. The `(app)` layout does the real session
 *    check with `requireAuth`. The proxy never sends `/sign-in` or `/sign-up` to `/app`: a stale
 *    cookie would then cause a redirect loop.
 * 2. A Content Security Policy with a new nonce on each HTML page response.
 *
 * Do not import server-only, database or auth configuration modules here.
 */

export const SIGN_IN_PATH = "/sign-in";

export function isAppPath(pathname: string): boolean {
  return pathname === "/app" || pathname.startsWith("/app/");
}

export function proxy(request: NextRequest): NextResponse {
  if (isAppPath(request.nextUrl.pathname) && !getSessionCookie(request.headers)) {
    return NextResponse.redirect(new URL(SIGN_IN_PATH, request.url));
  }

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
  matcher: [
    /*
     * All paths except:
     * - /api and /api/... (API routes; they return JSON, not HTML). A page such as /api-docs is
     *   not excluded.
     * - _next/static, _next/image (static files and image optimization)
     * - favicon.ico
     * and except next/link prefetch requests (`next-router-prefetch`). Those return an RSC
     * payload, not an HTML document. A document request with a `purpose: prefetch` header still
     * gets the policy: a client header must not remove the CSP from an HTML response.
     */
    {
      source: "/((?!api(?:/|$)|_next/static|_next/image|favicon.ico).*)",
      missing: [{ type: "header", key: "next-router-prefetch" }],
    },
  ],
};
