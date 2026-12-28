import { TaskSearch, SearchTasksInput } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { searchTasks } from "@/modules/tasks/search";

const route = "/api/v1/tasks/search";

export const POST = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  body: SearchTasksInput,
  response: TaskSearch,
  async handle({ principal, body }) {
    return { data: await searchTasks(principal, body) };
  },
});

export const { GET, HEAD, OPTIONS, PUT, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "POST, OPTIONS",
);
