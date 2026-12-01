import { getAuth, internalServerError } from "@/lib/auth";
import { getLogger, reduceLogArg } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

// The handler is resolved per request, so the build does not need authentication variables.
// Each request runs in a request context: the response gets `x-request-id`, and the
// authentication logs carry the same request ID. The Better Auth response is not changed.
//
// An error that escapes `getAuth()` or the handler (for example an environment validation
// error) does not go to Next.js, because Next.js logs its message and stack. The log line
// has only the class name and the code. The response is the fixed authentication 500 body.
async function handle(request: Request): Promise<Response> {
  try {
    return await getAuth().handler(request);
  } catch (error) {
    getLogger().error(
      { event: "auth.unhandled_error", error: reduceLogArg(error) },
      "Unhandled authentication error",
    );
    return internalServerError();
  }
}

export function GET(request: Request): Promise<Response> {
  return withRequestContext(request, () => handle(request));
}

export function POST(request: Request): Promise<Response> {
  return withRequestContext(request, () => handle(request));
}
