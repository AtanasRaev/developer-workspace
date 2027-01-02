import { z } from "zod";
import { ProjectListItem } from "./projects";
import { SearchTasksInput } from "./task-search";

export const SearchProjectsInput = z.strictObject({
  archived: SearchTasksInput.shape.archived,
  text: SearchTasksInput.shape.text,
  filter: z.enum(["repository", "no-repository", "open-tasks", "budget"]).optional(),
  sort: z
    .enum([
      "newest",
      "oldest",
      "name",
      "-name",
      "updated",
      "repository",
      "-repository",
      "completion",
      "-completion",
    ])
    .default("newest"),
  limit: SearchTasksInput.shape.limit,
  cursor: z.base64url().min(1).max(2048).optional(),
});
export type SearchProjectsInput = z.infer<typeof SearchProjectsInput>;

export const ProjectSearch = z.object({
  items: z.array(ProjectListItem),
  nextCursor: z.string().nullable(),
  total: z.int().nonnegative().optional().describe("Number of matches on the first request only."),
});
export type ProjectSearch = z.infer<typeof ProjectSearch>;
