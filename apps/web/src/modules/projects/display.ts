import "server-only";
import { ProjectDisplay } from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";

export const projectDisplaySelect = { name: true, color: true, icon: true } as const;

type Selected = Prisma.ProjectGetPayload<{ select: typeof projectDisplaySelect }>;

export function projectDisplay(row: Selected) {
  return { name: row.name, ...ProjectDisplay.parse(row) };
}

export function flatProjectDisplay(row: Selected) {
  const { name, color, icon } = projectDisplay(row);
  return { projectName: name, projectColor: color, projectIcon: icon };
}

// Use the same joined project for the name and both saved values.
export function projectColumns(p: Prisma.Sql) {
  return Prisma.sql`${p}.name AS "projectName", ${p}.color AS "projectColor", ${p}.icon AS "projectIcon"`;
}

export function projectObject(p: Prisma.Sql, archived = false) {
  return Prisma.sql`jsonb_build_object('id', ${p}.id, 'name', ${p}.name,
    'color', ${p}.color, 'icon', ${p}.icon
    ${archived ? Prisma.sql`, 'archived', ${p}."archivedAt" IS NOT NULL` : Prisma.empty})`;
}
