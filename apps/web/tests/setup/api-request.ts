import type { RouteContext } from "@/lib/api/handler";

export const API_BASE_URL = "http://localhost:3000/api/v1";

export interface ApiRequestOptions {
  method?: string;
  cookie?: string;
  headers?: Record<string, string>;
  body?: BodyInit;
  /** Route params, as Next.js passes them (a Promise). */
  params?: Record<string, string>;
}

type RouteHandler = (request: Request, context?: RouteContext) => Promise<Response>;

/** Calls an `/api/v1` route handler as Next.js does. `path` may have a query string. */
export function apiRequest(
  handler: RouteHandler,
  path: string,
  options: ApiRequestOptions = {},
): Promise<Response> {
  const headers = new Headers(options.headers);
  if (options.cookie !== undefined) headers.set("cookie", options.cookie);
  const request = new Request(`${API_BASE_URL}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body,
  });
  return handler(request, { params: Promise.resolve(options.params ?? {}) });
}
