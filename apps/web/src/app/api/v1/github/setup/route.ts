import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { setup } from "@/modules/github-repositories/flow";

const route = "/api/v1/github/setup";
export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  async handle() {
    return setup();
  },
});
export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
