import { getAuth } from "@/lib/auth";
import { withRequestContext } from "@/lib/request-context";

// The handler is resolved per request, so the build does not need authentication variables.
// Each request runs in a request context: the response gets `x-request-id`, and the
// authentication logs carry the same request ID. The Better Auth response is not changed.
export function GET(request: Request): Promise<Response> {
  return withRequestContext(request, () => getAuth().handler(request));
}

export function POST(request: Request): Promise<Response> {
  return withRequestContext(request, () => getAuth().handler(request));
}
