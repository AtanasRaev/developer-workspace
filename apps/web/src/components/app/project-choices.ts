import "server-only";
import { searchProjects } from "@/modules/projects";
import type { Principal } from "@/modules/workspaces/authorization";
export async function collect<T>(
  read: (cursor?: string) => Promise<{ items: T[]; nextCursor: string | null }>,
) {
  const values: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    values.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return values;
}

export function projectChoices(principal: Principal, id: string, archived: "include" | "exclude") {
  return collect(async (cursor) => {
    const { items, nextCursor } = await searchProjects(principal, id, {
      archived,
      sort: "name",
      limit: 50,
      cursor,
    });
    return {
      items: items.map(({ id, name, createdAt, archivedAt, color, icon }) => ({
        id,
        name: archivedAt ? name + " (archived)" : name,
        createdAt,
        color,
        icon,
        archived: !!archivedAt,
      })),
      nextCursor,
    };
  });
}
