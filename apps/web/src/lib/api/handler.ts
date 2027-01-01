import "server-only";
import { EXPECTED_USER_ID_HEADER } from "./expected-user";
import { GitHubItemRights, type Pagination } from "@devws/contracts";
import { z } from "zod";
import { ApiError, errorResponse, validationError } from "@/lib/api/errors";
import { unknownV1Route } from "@/lib/api/fallback";
import { assertMutationOrigin, readBodyBytes, readMutationBody } from "@/lib/api/mutation-body";
import { getLogger, reduceLogArg } from "@/lib/logger";
import {
  REQUEST_ID_HEADER,
  resolveRequestId,
  runWithRequestContext,
  setRequestUserId,
} from "@/lib/request-context";
import {
  type Principal,
  type SessionPrincipal,
  type TerminalPrincipal,
  requireAuth,
  repairPersonalSetup,
} from "@/modules/workspaces/authorization";

/** The second argument of a Next.js route handler. `params` is a Promise in Next.js 16. */
export interface RouteContext {
  params: Promise<unknown>;
}

export interface ApiHandlerInput<P, Q, A extends boolean, B> {
  request: Request;
  params: P;
  query: Q;
  body: B;
  requestId: string;
  principal: A extends true ? Principal : undefined;
}

/** A result in the success envelope, or a complete response (for example the OpenAPI document). */
export type ApiResult =
  | {
      data: unknown;
      rights?: z.infer<typeof GitHubItemRights>;
      pagination?: Pagination;
      status?: 200 | 201 | 202;
      setCookie?: string;
    }
  | Response;

export interface ApiRouteConfig<P, Q, A extends boolean, B> {
  /** Fixed route pattern for the request log, for example `/api/v1/workspaces/[id]`. */
  route: string;
  /** If true, the handler requires an authenticated principal (401 before validation). */
  auth: A;
  /** Skip the request log and omit the principal from the context for a sensitive route. */
  logRequest?: false;
  /** Read the session without extending it when the browser polls for data. */
  refreshSession?: false;
  /** Read the session without a refresh or Personal setup repair. */
  readOnlySession?: true;
  /** Machine endpoint that authenticates a credential the browser cannot send automatically. */
  originExempt?: true;
  /** Explicit opt-in for project terminal credentials. The normal mode requires a session. */
  /** Optionally require a current server-side role before validating any inputs. */
  authenticateSession?: (
    request: Request,
    options?: { readOnly: true },
  ) => Promise<SessionPrincipal | null>;
  authenticateBearer?: (authorization: string) => Promise<TerminalPrincipal>;
  params?: z.ZodType<P>;
  query?: z.ZodType<Q>;
  /** Collect all values for this array field, even when the request has only one. */
  repeatableQueryKey?: keyof Q & string;
  body?: z.ZodType<B>;
  /** Override the JSON body limit, or cap an opaque body when no schema is set. */
  maxBodyBytes?: number;
  /** Schema of `data`. Unknown keys are removed. A mismatch gives 500. */
  response?: z.ZodType;
  successStatus?: 200 | 201;
  handle(input: ApiHandlerInput<P, Q, A, B>): Promise<ApiResult>;
}

/** Keys of a query schema. Only these keys can appear in `details.path`. */
function schemaKeys(schema: z.ZodType): ReadonlySet<string> {
  return new Set(schema instanceof z.ZodObject ? Object.keys(schema.shape) : []);
}

/**
 * Returns the query parameters as an object. Unless the route allows repetition, a duplicate key gives 400
 * VALIDATION_ERROR (`duplicate_parameter`), so `?limit=5&limit=500` cannot pass one value to
 * the check and another to a later reader. The detail path shows the key only when the query
 * schema of the route has that key. For other keys the path is empty, so the response does not
 * echo client text.
 */
function queryObject(url: string, knownKeys: ReadonlySet<string>, repeatableKey?: string) {
  const query: Record<string, string | string[]> = Object.create(null);
  const seen = new Set<string>();
  const params = new URL(url).searchParams;
  for (const [key, value] of params) {
    if (key === repeatableKey) {
      query[key] ??= params.getAll(key);
      continue;
    }
    if (seen.has(key)) {
      throw new ApiError("VALIDATION_ERROR", {
        details: [{ path: knownKeys.has(key) ? [key] : [], code: "duplicate_parameter" }],
      });
    }
    seen.add(key);
    query[key] = value;
  }
  return query;
}

function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw validationError(result.error.issues);
  }
  return result.data;
}

function accountChanged() {
  return new ApiError("UNAUTHENTICATED", { details: [{ path: [], code: "account_changed" }] });
}

/** Makes a reader for a route's query parameters. */
export function apiQuery<Q>(
  schema: z.ZodType<Q>,
  repeatableKey?: keyof Q & string,
): (request: Request) => Q {
  const keys = schemaKeys(schema);
  return (request) => parseOrThrow(schema, queryObject(request.url, keys, repeatableKey));
}

/**
 * Makes a Next.js route handler for `/api/v1`. For each request it:
 * 1. Makes a request context with the request ID.
 * 2. Checks the session if `auth` is true (401 comes before 400).
 * 3. Validates `params`, the query, and any same-origin JSON body.
 * 4. Returns `{ data }` (and `pagination`), or the error envelope with a fixed message.
 * Each response has `x-request-id` and `Cache-Control: no-store`. A session refresh cookie is
 * forwarded. A route can disable the `api.request` log line. Unknown errors give 500
 * INTERNAL_ERROR and are logged with the class name and safe code only.
 */
export function apiHandler<P = undefined, Q = undefined, A extends boolean = false, B = undefined>(
  config: ApiRouteConfig<P, Q, A, B>,
): (request: Request, context?: RouteContext) => Promise<Response> {
  const readQuery = config.query && apiQuery(config.query, config.repeatableQueryKey);
  return async (request, context) => {
    const start = performance.now();
    const requestId = resolveRequestId(request.headers);
    return runWithRequestContext({ requestId }, async () => {
      const responseHeaders = new Headers();
      let response: Response;
      try {
        let principal: Principal | undefined;
        if (config.auth) {
          const expected = request.headers.get(EXPECTED_USER_ID_HEADER);
          const authorization = request.headers.get("authorization");
          // Check roles before the account, and the account before renewal or setup repair.
          if (expected !== null && (config.authenticateSession || authorization === null)) {
            const renew =
              !config.authenticateSession &&
              !config.readOnlySession &&
              config.refreshSession !== false;
            const initial = config.authenticateSession
              ? await config.authenticateSession(request, { readOnly: true })
              : await requireAuth(
                  request.headers,
                  renew && request.headers.has("cookie")
                    ? { readOnly: true, deferRefresh: true }
                    : { readOnly: true },
                );
            if (!initial) return unknownV1Route(request);
            if (initial.userId !== expected) throw accountChanged();
            // Admin routes never renew. A normal renewal must go through Better Auth again.
            if (!renew || initial.needsRefresh === false) {
              if (!config.readOnlySession) await repairPersonalSetup(initial.userId);
              principal = initial;
            }
          }
          if (!principal) {
            if (config.authenticateSession) {
              const session = await config.authenticateSession(request);
              if (!session) return unknownV1Route(request);
              principal = session;
            } else if (authorization === null) {
              principal = await requireAuth(request.headers, {
                responseHeaders,
                refresh: config.refreshSession,
                readOnly: config.readOnlySession,
              });
            } else {
              if (request.headers.has("cookie")) {
                throw new ApiError("VALIDATION_ERROR", {
                  details: [{ path: [], code: "mixed_credentials" }],
                });
              }
              if (!config.authenticateBearer) throw new ApiError("UNAUTHENTICATED");
              principal = await config.authenticateBearer(authorization);
            }
          }
          if (expected !== null && expected !== principal.userId) {
            responseHeaders.delete("set-cookie");
            throw accountChanged();
          }
          if (config.logRequest !== false) setRequestUserId(principal.userId);
        }
        const params = config.params
          ? parseOrThrow(config.params, await (context?.params ?? Promise.resolve({})))
          : (undefined as P);
        const query = readQuery ? readQuery(request) : (undefined as Q);
        if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
          if (config.originExempt) {
            if (request.headers.has("cookie")) throw new ApiError("UNAUTHENTICATED");
          } else if (principal?.authMethod !== "token") {
            assertMutationOrigin(request);
          }
        }
        if (!config.body && config.maxBodyBytes !== undefined) {
          await readBodyBytes(request, config.maxBodyBytes);
        }
        const body = config.body
          ? parseOrThrow(config.body, await readMutationBody(request, config.maxBodyBytes))
          : (undefined as B);
        const result = await config.handle({
          request,
          params,
          query,
          body,
          requestId,
          principal: principal as A extends true ? Principal : undefined,
        });
        if (result instanceof Response) {
          response = result;
        } else {
          const data = config.response ? config.response.parse(result.data) : result.data;
          response = Response.json(
            {
              data,
              pagination: result.pagination,
              rights: result.rights && GitHubItemRights.parse(result.rights),
            },
            { status: result.status ?? config.successStatus ?? 200 },
          );
          if (result.setCookie) response.headers.append("set-cookie", result.setCookie);
        }
      } catch (error) {
        if (error instanceof ApiError) {
          response = errorResponse(error.code, requestId, error.details);
        } else {
          getLogger().error(
            { event: "api.unhandled_error", route: config.route, error: reduceLogArg(error) },
            "Unhandled error",
          );
          response = errorResponse("INTERNAL_ERROR", requestId);
        }
      }
      response = finalizeResponse(response, requestId, responseHeaders);
      if (config.logRequest !== false) {
        getLogger().info(
          {
            event: "api.request",
            method: request.method,
            route: config.route,
            status: response.status,
            durationMs: Math.round((performance.now() - start) * 10) / 10,
          },
          "API request",
        );
      }
      return response;
    });
  };
}

function finalizeResponse(response: Response, requestId: string, extra: Headers): Response {
  let target = response;
  try {
    target.headers.set(REQUEST_ID_HEADER, requestId);
  } catch {
    // Immutable headers (for example Response.redirect): copy the response.
    target = new Response(response.body, response);
    target.headers.set(REQUEST_ID_HEADER, requestId);
  }
  target.headers.set("cache-control", "no-store");
  for (const cookie of extra.getSetCookie()) {
    target.headers.append("set-cookie", cookie);
  }
  return target;
}
