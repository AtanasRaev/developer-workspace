import { z } from "zod";

const bindingId = z.uuid().transform((id) => id.toLowerCase());

export const reportProjectSchema = z.object({
  workspaceId: bindingId,
  projectId: bindingId,
});

export type ReportProject = z.infer<typeof reportProjectSchema>;

export function reportProjectFromEnv(env: NodeJS.Dict<string>) {
  return {
    workspaceId: env.REPORT_INTAKE_WORKSPACE_ID,
    projectId: env.REPORT_INTAKE_PROJECT_ID,
  };
}
