import { githubNavigation } from "../navigation";
import { GitHubCallback } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { callback } from "@/modules/github-repositories/flow";

const route = "/api/v1/github/callback";
export const GET = githubNavigation(
  apiHandler({
    route,
    auth: true,
    logRequest: false,
    readOnlySession: true,
    query: GitHubCallback,
    async handle({ principal, query }) {
      return callback(principal, query);
    },
  }),
  true,
);
// A HEAD request must never consume the state.
export const { HEAD, OPTIONS, POST, PUT, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "GET, OPTIONS",
);
