import {
  CreateTimeEntryInput,
  ListTimeEntriesQuery,
  ProjectIdParams,
  TimeEntryItem,
  WrittenTimeEntry,
} from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { createTimeEntry, listTimeEntries } from "@/modules/time-tracking";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/time-entries";

export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: ProjectIdParams,
  query: ListTimeEntriesQuery,
  response: TimeEntryItem.array(),
  async handle({ principal, params, query }) {
    const { items, pagination } = await listTimeEntries(
      principal,
      params.id,
      params.projectId,
      query,
    );
    return { data: items, pagination };
  },
});

export const POST = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  body: CreateTimeEntryInput,
  response: WrittenTimeEntry,
  successStatus: 201,
  async handle({ principal, params, body }) {
    return { data: await createTimeEntry(principal, params.id, params.projectId, body) };
  },
});

export const { OPTIONS, PUT, PATCH, DELETE } = getRouteFallbackHandlers(route, "POST");
