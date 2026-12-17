import "server-only";
import { ApiError, errorResponse } from "@/lib/api/errors";
import { getLogger, reduceLogArg } from "@/lib/logger";
import {
  getRequestContext,
  REQUEST_ID_HEADER,
  resolveRequestId,
  runWithRequestContext,
} from "@/lib/request-context";

// Keep authentication and database imports out of this module. Admin routes supply their own guard.

type Authorize = (request: Request) => Promise<boolean>;

type FallbackHandler = (request: Request) => Promise<Response>;

/** `Allow` header value of a route that has only a `GET` handler. */
export const GET_ONLY_ALLOW = "GET, HEAD, OPTIONS";

/**
 * Makes a handler that runs in a request context, adds `x-request-id`, `Cache-Control: no-store`
 * and optionally `Allow`, and writes one `api.request` log line.
 */
function fixedResponse(
  route: string,
  respond: (requestId: string, request: Request) => Response | Promise<Response>,
  allow?: string,
  authorize?: Authorize,
): FallbackHandler {
  return async (request) => {
    const start = performance.now();
    const requestId = getRequestContext()?.requestId ?? resolveRequestId(request.headers);
    return runWithRequestContext({ requestId }, async () => {
      let response: Response;
      try {
        if (authorize && !(await authorize(request))) return unknownV1Route(request);
        response = await respond(requestId, request);
        if (allow !== undefined) response.headers.set("allow", allow);
      } catch (error) {
        if (error instanceof ApiError) {
          response = errorResponse(error.code, requestId, error.details);
        } else {
          getLogger().error(
            { event: "api.unhandled_error", route, error: reduceLogArg(error) },
            "Unhandled error",
          );
          response = errorResponse("INTERNAL_ERROR", requestId);
        }
      }
      response.headers.set(REQUEST_ID_HEADER, requestId);
      response.headers.set("cache-control", "no-store");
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
 * A route can supply an authorization check before the fixed response.
 */
export function getOnlyRouteHandlers(route: string, authorize?: Authorize) {
  return getRouteFallbackHandlers(route, undefined, authorize);
}

/** Gives an explicit `Allow` header for a route with GET and an optional write method. */
export function getRouteFallbackHandlers(
  route: string,
  writeMethod?: "POST" | "PATCH",
  authorize?: Authorize,
) {
  const allow = writeMethod ? `${GET_ONLY_ALLOW}, ${writeMethod}` : GET_ONLY_ALLOW;
  return getExplicitRouteFallbackHandlers(route, allow, authorize);
}

/** Gives an explicit `Allow` header for a route with its own method set. */
export function getExplicitRouteFallbackHandlers(
  route: string,
  allow: string,
  authorize?: Authorize,
) {
  const methodNotAllowed = fixedResponse(
    route,
    (requestId) => errorResponse("METHOD_NOT_ALLOWED", requestId),
    allow,
    authorize,
  );
  const options = fixedResponse(route, () => new Response(null, { status: 204 }), allow, authorize);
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

/** Returns the fixed 404 response after an optional access check. */
export function notFoundHandler(
  route: string,
  checkAccess?: (request: Request) => Promise<void>,
): FallbackHandler {
  return fixedResponse(route, async (requestId, request) => {
    await checkAccess?.(request);
    return errorResponse("NOT_FOUND", requestId);
  });
}

export const UNKNOWN_V1_ROUTE = "/api/v1/[[...path]]";
export const unknownV1Route = notFoundHandler(UNKNOWN_V1_ROUTE);
