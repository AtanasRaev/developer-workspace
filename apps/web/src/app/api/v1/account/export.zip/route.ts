import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { downloadDataExport } from "@/modules/data-export";

const route = "/api/v1/account/export.zip";

export const GET = apiHandler({
  route,
  auth: true,
  refreshSession: false,
  handle({ request, principal }) {
    return downloadDataExport(request, principal);
  },
});

export const HEAD = GET;
export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
