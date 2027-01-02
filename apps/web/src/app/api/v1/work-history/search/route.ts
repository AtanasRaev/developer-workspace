import { WorkHistoryResult, SearchAllWorkHistoryInput } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { searchAllWorkHistory } from "@/modules/time-tracking/work-history";

const route = "/api/v1/work-history/search";

export const POST = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  body: SearchAllWorkHistoryInput,
  response: WorkHistoryResult,
  async handle({ principal, body }) {
    return { data: await searchAllWorkHistory(principal, body) };
  },
});

export const { GET, HEAD, OPTIONS, PUT, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "POST, OPTIONS",
);
