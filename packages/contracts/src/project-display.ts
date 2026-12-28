import { z } from "zod";
import { projectColors, projectIcons } from "./project-mark.ts";

export const ProjectDisplay = z.object({
  color: z.enum(projectColors).nullable(),
  icon: z.enum(projectIcons).nullable(),
});
export type ProjectDisplay = z.infer<typeof ProjectDisplay>;

export const FlatProjectDisplay = z.object({
  projectColor: ProjectDisplay.shape.color,
  projectIcon: ProjectDisplay.shape.icon,
});
export type FlatProjectDisplay = z.infer<typeof FlatProjectDisplay>;
