import { redirect } from "next/navigation";
import { distinctNames, teamChoices } from "@/components/app/task-directory/choices";
import { TaskDirectory } from "@/components/app/task-directory/task-directory";
import {
  address,
  parse,
  uncheckedFilters,
  query,
  statuses,
  taskPage,
  type Params,
  type Scope,
} from "@/components/app/task-directory/query";
import { ApiError } from "@/lib/api/errors";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { collect, projectChoices } from "@/components/app/project-choices";
import { searchTasks } from "@/modules/tasks/search";
import { listTeamOverview } from "@/modules/workspaces/team-overview";
import { listWorkspacesForUser } from "@/modules/workspaces/queries";

export const metadata = { title: "Tasks · DevAxis" };

async function part<T>(request: Promise<T>) {
  try {
    return await request;
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === "UNAUTHENTICATED") redirect("/sign-in");
      if (error.code === "WORKSPACE_NOT_FOUND") redirect("/app/tasks");
    }
    return null;
  }
}

export default async function TasksPage({ searchParams }: { searchParams: Promise<Params> }) {
  const principal = await requirePageSession();
  const params = await searchParams;
  return withPageErrors(async () => {
    const spaces = await collect(async (after) => {
      const { items, pagination } = await listWorkspacesForUser(principal, { after, limit: 100 });
      return { items, nextCursor: pagination.nextCursor ? items.at(-1)!.id : null };
    });
    const personal = spaces.find((item) => item.type === "PERSONAL");
    if (!personal) throw new Error("Missing Personal workspace");
    const scope: Scope = {
      userId: principal.userId,
      personal: personal.id,
      teams: teamChoices(
        personal.id,
        spaces.filter((item) => item.type === "TEAM").map(({ id, name }) => ({ id, name })),
      ),
    };
    const { tab, team } = parse(params, scope);
    const workspace = tab === "personal" ? personal : spaces.find((item) => item.id === team);
    if (workspace || tab === "archived") {
      const sources = workspace ? [workspace] : spaces;
      [scope.projects, scope.members] = await Promise.all([
        part(
          Promise.all(
            sources.map(({ id }) =>
              projectChoices(principal, id, tab === "archived" ? "include" : "exclude").then(
                (items) => items.map((item) => ({ ...item, workspaceId: id })),
              ),
            ),
          ).then((lists) => {
            const projects = lists.flat();
            return distinctNames(projects).map((choice, i) => ({
              ...choice,
              workspaceId: projects[i]!.workspaceId,
              archived: projects[i]!.archived,
            }));
          }),
        ),
        tab === "team" && team && workspace?.type === "TEAM"
          ? part(
              collect(async (cursor) => {
                const { data: items, pagination } = await listTeamOverview(principal, team, {
                  cursor,
                  limit: 100,
                });
                return {
                  items: items
                    .filter((item) => item.userId !== principal.userId)
                    .map(({ userId, name, role }) => ({ id: userId, name, role })),
                  nextCursor: pagination.nextCursor,
                };
              }).then(distinctNames),
            )
          : undefined,
      ]);
    }
    scope.unchecked = uncheckedFilters(params, scope);
    const initial = parse(params, scope);
    if (params.tab === "team" && !initial.team) redirect(address(initial));
    const first = await Promise.all(
      (initial.view === "board" ? statuses : [undefined]).map((status) => {
        const input = query(initial, scope.personal, status);
        return part(searchTasks(principal, input).then((data) => taskPage(data, input)));
      }),
    );
    const memberships = spaces.map(({ id, type, role }) => ({ id, type, role }));
    return (
      <TaskDirectory
        userId={principal.userId}
        initial={initial}
        first={first}
        scope={scope}
        memberships={memberships}
      />
    );
  });
}
