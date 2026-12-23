import { githubNavigation } from "../navigation";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { setup } from "@/modules/github-repositories/flow";

const route = "/api/v1/github/setup";
export const GET = githubNavigation(
  apiHandler({
    route,
    auth: true,
    logRequest: false,
    readOnlySession: true,
    async handle() {
      return setup();
    },
  }),
);
export const { HEAD, OPTIONS, POST, PUT, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "GET, OPTIONS",
);
