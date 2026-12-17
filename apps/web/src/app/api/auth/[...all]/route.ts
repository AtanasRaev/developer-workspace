import { after } from "next/server";
import { getAuth, internalServerError } from "@/lib/auth";
import { MISSING_FORWARDED_FOR } from "@/lib/forwarded-for";
import { getLogger, reduceLogArg } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { applyHsts } from "@/lib/security/hsts";
import { getAuthFallbackHandlers } from "@/modules/identity/auth-fallback";

// The handler is resolved per request, so the build does not need authentication variables.
// Each request runs in a request context: the response gets `x-request-id`, and the
// authentication logs carry the same request ID. The Better Auth response is not changed.
//
// An error that escapes `getAuth()` or the handler (for example an environment validation
// error) does not go to Next.js, because Next.js logs its message and stack. The log line
// has only the class name and the code. The response is the fixed authentication 500 body.
type AuthRouteContext = { params: Promise<{ all: string[] }> };

async function handle(request: Request, context?: AuthRouteContext): Promise<Response> {
  try {
    const params = await context?.params;
    const missingForwardedFor = params?.all[0] === MISSING_FORWARDED_FOR;
    return await getAuth().handler(request, missingForwardedFor, after);
  } catch (error) {
    getLogger().error(
      { event: "auth.unhandled_error", error: reduceLogArg(error) },
      "Unhandled authentication error",
    );
    return internalServerError();
  }
}

async function dispatch(request: Request, context?: AuthRouteContext): Promise<Response> {
  const response = await withRequestContext(request, () => handle(request, context));
  applyHsts(request.headers, response.headers);
  return response;
}

export function GET(request: Request, context?: AuthRouteContext): Promise<Response> {
  return dispatch(request, context);
}

export function POST(request: Request, context?: AuthRouteContext): Promise<Response> {
  return dispatch(request, context);
}

export const { OPTIONS, PUT, PATCH, DELETE } = getAuthFallbackHandlers();
