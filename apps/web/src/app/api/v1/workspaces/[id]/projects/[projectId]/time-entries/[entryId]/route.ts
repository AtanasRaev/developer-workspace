import {
  TimeEntryIdParams,
  TimeEntryItem,
  WrittenTimeEntry,
  UpdateTimeEntryInput,
} from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getTimeEntry, updateTimeEntry } from "@/modules/time-tracking";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/time-entries/[entryId]";

export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: TimeEntryIdParams,
  response: TimeEntryItem,
  async handle({ principal, params }) {
    return { data: await getTimeEntry(principal, params.id, params.projectId, params.entryId) };
  },
});

export const PATCH = apiHandler({
  route,
  auth: true,
  params: TimeEntryIdParams,
  body: UpdateTimeEntryInput,
  response: WrittenTimeEntry,
  async handle({ principal, params, body }) {
    return {
      data: await updateTimeEntry(principal, params.id, params.projectId, params.entryId, body),
    };
  },
});

export const { OPTIONS, POST, PUT, DELETE } = getRouteFallbackHandlers(route, "PATCH");
