import "server-only";
import { errorResponse } from "@/lib/api/errors";
import { getLogger } from "@/lib/logger";
import { REQUEST_ID_HEADER, resolveRequestId, runWithRequestContext } from "@/lib/request-context";

// This module must not import authentication, the database client or business logic. Its
// handlers answer a request before any of these runs.

type FallbackHandler = (request: Request) => Promise<Response>;

/** `Allow` header value of a route that has only a `GET` handler. */
export const GET_ONLY_ALLOW = "GET, HEAD, OPTIONS";

/**
 * Makes a handler that runs in a request context, adds `x-request-id`, `Cache-Control: no-store`
 * and optionally `Allow`, and writes one `api.request` log line.
 */
function fixedResponse(
  route: string,
  respond: (requestId: string) => Response,
  allow?: string,
): FallbackHandler {
  return async (request) => {
    const start = performance.now();
    const requestId = resolveRequestId(request.headers);
    return runWithRequestContext({ requestId }, () => {
      const response = respond(requestId);
      response.headers.set(REQUEST_ID_HEADER, requestId);
      response.headers.set("cache-control", "no-store");
      if (allow !== undefined) {
        response.headers.set("allow", allow);
      }
      getLogger().info(
        {
          event: "api.request",
          method: request.method,
          route,
          status: response.status,
          durationMs: Math.round((performance.now() - start) * 10) / 10,
        },
        "API request",
      );
      return response;
    });
  };
}

/**
 * Returns the handlers of the other methods of a route that has only `GET`:
 * - `POST`, `PUT`, `PATCH` and `DELETE` return 405 METHOD_NOT_ALLOWED.
 * - `OPTIONS` returns 204.
 * Each response has `Allow: GET, HEAD, OPTIONS`. An explicit `OPTIONS` handler is necessary:
 * the automatic `OPTIONS` answer of Next.js lists each exported method, also the 405 methods.
 * No handler checks the session or uses the database.
 */
export function getOnlyRouteHandlers(route: string) {
  return getRouteFallbackHandlers(route);
}

/** Gives an explicit `Allow` header for a route with GET and an optional write method. */
export function getRouteFallbackHandlers(route: string, writeMethod?: "POST" | "PATCH") {
  const allow = writeMethod ? `${GET_ONLY_ALLOW}, ${writeMethod}` : GET_ONLY_ALLOW;
  return getExplicitRouteFallbackHandlers(route, allow);
}

/** Gives an explicit `Allow` header for a route with its own method set. */
export function getExplicitRouteFallbackHandlers(route: string, allow: string) {
  const methodNotAllowed = fixedResponse(
    route,
    (requestId) => errorResponse("METHOD_NOT_ALLOWED", requestId),
    allow,
  );
  const options = fixedResponse(route, () => new Response(null, { status: 204 }), allow);
  return {
    OPTIONS: options,
    GET: methodNotAllowed,
    HEAD: methodNotAllowed,
    POST: methodNotAllowed,
    PUT: methodNotAllowed,
    PATCH: methodNotAllowed,
    DELETE: methodNotAllowed,
  };
}

/**
 * Handler for each method of an unknown `/api/v1` path. It returns 404 NOT_FOUND. It does not
 * check the session or use the database.
 */
export function notFoundHandler(route: string): FallbackHandler {
  return fixedResponse(route, (requestId) => errorResponse("NOT_FOUND", requestId));
}
