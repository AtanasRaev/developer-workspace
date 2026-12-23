import { resolveRequestId } from "@/lib/request-context";
import { purgeExpiredFlows, redirect } from "@/modules/github-repositories/flow";

// Authentication, query validation and throttling can all end a request before
// the callback runs. Never leave the browser at a URL with OAuth parameters.
export function githubNavigation(
  handler: (request: Request) => Promise<Response>,
  callback = false,
) {
  return async (request: Request) => {
    let response: Response | undefined;
    try {
      if (callback) await purgeExpiredFlows();
      response = await handler(request);
      if (response.status === 303) return response;
    } catch {
      // A failure before apiHandler starts has the same destination.
    }
    const failed = redirect("/app?github=failed");
    failed.headers.set(
      "x-request-id",
      response?.headers.get("x-request-id") ?? resolveRequestId(request.headers),
    );
    for (const cookie of response?.headers.getSetCookie() ?? [])
      failed.headers.append("set-cookie", cookie);
    return failed;
  };
}
