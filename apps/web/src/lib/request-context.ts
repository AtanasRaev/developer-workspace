import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import { uuidv7 } from "@/lib/uuidv7";

/** Data of one request that the logger adds to each log line. */
export interface RequestContext {
  requestId: string;
  /** Opaque user UUID. It is set after authentication. */
  userId?: string;
}

/** Header that carries the request ID in requests and responses. */
export const REQUEST_ID_HEADER = "x-request-id";

const storage = new AsyncLocalStorage<RequestContext>();
const requestIdSchema = z.uuid();

/**
 * Returns the request ID for a request. An incoming `x-request-id` is used only if it is a valid
 * UUID (in lowercase). Any other value is ignored and a new UUIDv7 is made. Thus a client cannot
 * put other text into the logs through this header.
 */
export function resolveRequestId(headers: Headers): string {
  const incoming = headers.get(REQUEST_ID_HEADER);
  if (incoming !== null && requestIdSchema.safeParse(incoming).success) {
    return incoming.toLowerCase();
  }
  return uuidv7();
}

/** Runs `fn` with its own request context. Concurrent requests do not share a context. */
export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run({ ...context }, fn);
}

/** Returns the context of the current request, or undefined outside a request. */
export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

/** Adds the user ID to the context of the current request. Outside a request it does nothing. */
export function setRequestUserId(userId: string): void {
  const store = storage.getStore();
  if (store) {
    store.userId = userId;
  }
}

/**
 * Sets a header on a response. If the headers are immutable (for example on
 * `Response.redirect()`), it returns a copy of the response with the header.
 */
export function setHeaderSafe(response: Response, name: string, value: string): Response {
  try {
    response.headers.set(name, value);
    return response;
  } catch {
    const copy = new Response(response.body, response);
    copy.headers.set(name, value);
    return copy;
  }
}

/**
 * Runs a route handler in a new request context and adds `x-request-id` to its response.
 * Used by routes that do not use the API handler (the Better Auth route).
 */
export async function withRequestContext(
  request: Request,
  fn: () => Promise<Response>,
): Promise<Response> {
  const requestId = resolveRequestId(request.headers);
  const response = await runWithRequestContext({ requestId }, fn);
  return setHeaderSafe(response, REQUEST_ID_HEADER, requestId);
}
