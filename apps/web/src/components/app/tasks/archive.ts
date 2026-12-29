export function archiveNotice(
  task: { id: string; revision: number; archivedAt?: string | null },
  data: unknown,
) {
  if (
    !data ||
    typeof data !== "object" ||
    !("id" in data) ||
    data.id !== task.id ||
    !("revision" in data) ||
    data.revision !== task.revision + 1 ||
    !("archivedAt" in data)
  )
    return;
  if (task.archivedAt) return data.archivedAt === null ? "Restored." : undefined;
  if (typeof data.archivedAt === "string" && Number.isFinite(Date.parse(data.archivedAt)))
    return "Archived. Find this task in Archived.";
}
