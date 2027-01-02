"use client";
import { useRouter } from "next/navigation";
import { useConnectionChange } from "@/lib/api/connection-status";
import { createContext, useContext } from "react";
import { status } from "@/components/app/github/status";
import type { GitHubRepositoryState, ProjectDetailItem } from "@devws/contracts";
import { ProjectMark } from "@/components/ui/project-mark";

export type Project = Pick<ProjectDetailItem, "id" | "name" | "icon" | "color" | "archivedAt">;
type Repository = Pick<GitHubRepositoryState, "name" | "status">;
export const CurrentProject = createContext<
  (Project & { clientLabel?: string; repository?: Repository }) | null
>(null);
export function OverviewRepository({
  initial,
  projectId,
}: {
  initial: Repository;
  projectId?: string;
}) {
  const router = useRouter();
  useConnectionChange("page", ({ projects }) => {
    if (projectId && projects.includes(projectId)) router.refresh();
  });
  const repo = useContext(CurrentProject)?.repository ?? initial;
  return (
    <>
      <bdi>{repo.name}</bdi>
      <span>GitHub · {status[repo.status]}</span>
    </>
  );
}
export function OverviewClient({ initial }: { initial: string }) {
  return <bdi>{useContext(CurrentProject)?.clientLabel ?? initial}</bdi>;
}
export function OverviewMark({ nameOnly = false }: { nameOnly?: boolean }) {
  const project = useContext(CurrentProject);
  return nameOnly ? project?.name : project && <ProjectMark {...project} />;
}
