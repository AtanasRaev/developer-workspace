import { TimesheetCsvQuery, WorkspaceIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { exportTimesheetCsv } from "@/modules/time-tracking/timesheet-csv";

const route = "/api/v1/workspaces/[id]/timesheet.csv";

export const GET = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  query: TimesheetCsvQuery,
  async handle({ principal, params, query }) {
    const csv = await exportTimesheetCsv(principal, params.id, query);
    return new Response(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="timesheet-${query.start}-to-${query.end}.csv"`,
      },
    });
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
