"use client";
import { useRouter } from "next/navigation";
import { useRepository } from "@/lib/api/connection-status";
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
  workspaceId,
  projectId,
}: {
  initial: Repository;
  workspaceId: string;
  projectId?: string;
}) {
  const router = useRouter();
  useRepository(workspaceId, projectId, initial, () => router.refresh());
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
