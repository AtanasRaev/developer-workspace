import { applyHsts } from "@/lib/security/hsts";

function fallback(request: Request, init: ResponseInit): Response {
  const response = new Response(null, init);
  applyHsts(request.headers, response.headers);
  return response;
}

function options(request: Request): Response {
  return fallback(request, { status: 204, headers: { Allow: "GET, HEAD, OPTIONS, POST" } });
}

function methodNotAllowed(request: Request): Response {
  return fallback(request, { status: 405 });
}

/** Returns the default Next.js responses for these methods with the trusted scheme check. */
export function getAuthFallbackHandlers() {
  return {
    OPTIONS: options,
    PUT: methodNotAllowed,
    PATCH: methodNotAllowed,
    DELETE: methodNotAllowed,
  };
}
