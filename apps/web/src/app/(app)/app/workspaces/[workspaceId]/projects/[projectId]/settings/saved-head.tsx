"use client";
import type { ProjectItem } from "@devws/contracts";
import { createContext, useContext } from "react";
import { ProjectMark } from "@/components/ui/project-mark";

export const SavedHead = createContext<{ project: ProjectItem; client?: string } | null>(null);

export function SettingsTitle({ client, nameOnly }: { client?: boolean; nameOnly?: boolean }) {
  const saved = useContext(SavedHead)!;
  return nameOnly ? (
    saved.project.name
  ) : client ? (
    <bdi>{saved.client ?? "No client"}</bdi>
  ) : (
    <ProjectMark {...saved.project} />
  );
}
