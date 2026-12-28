import type { Metadata } from "next";
import { ProjectDirectory } from "@/components/app/projects/project-directory";
import { directoryControls, query } from "@/components/app/projects/directory";
import { searchProjects } from "@/modules/projects";
import { loadProjectPage } from "./page-data";
import { details, directoryWorkspace, readDetails } from "./directory-data";

export const metadata: Metadata = { title: "Projects · DevAxis" };

export default async function ProjectListPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ workspaceId }, paramsForList] = await Promise.all([params, searchParams]);
  const workspace = await loadProjectPage(() => directoryWorkspace(workspaceId));
  const { principal, id, team, owner, name } = workspace;
  const controls = directoryControls(paramsForList, owner);
  const [page, other] = await loadProjectPage(() =>
    Promise.all([
      searchProjects(principal, id, query(controls)),
      searchProjects(principal, id, {
        ...query({ ...controls, archived: !controls.archived }),
        limit: 1,
      }),
    ]),
  );
  const extra = await loadProjectPage(() =>
    details(
      workspace,
      page.items.map((p) => p.id),
    ),
  );
  return (
    <ProjectDirectory
      key={JSON.stringify([id, owner])}
      workspace={{ id, team, owner, name }}
      initial={controls}
      first={{
        items: page.items.map((p) => ({ ...p, ...extra[p.id] })),
        nextCursor: page.nextCursor,
        total: page.total!,
        other: other.total!,
      }}
      readDetails={readDetails.bind(null, id)}
    />
  );
}
