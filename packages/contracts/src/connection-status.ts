import { z } from "zod";
import { GitHubRepositoryName, GitHubRepositoryState } from "./github-repositories";
import { HerdrDeviceItem } from "./herdr-values";
import { ProjectResponseName, ProjectDisplay } from "./project-display";

const count = z.int().nonnegative();
const instant = z.iso.datetime();
export const GitHubActivityQuery = z
  .strictObject({ from: instant, to: instant })
  .refine(({ from, to }) => {
    const duration = Date.parse(to) - Date.parse(from);
    return duration > 0 && duration <= 25 * 3600000;
  });
export type GitHubActivityQuery = z.infer<typeof GitHubActivityQuery>;
const event = z.union([
  z.strictObject({
    type: z.literal("commit"),
    shortId: z.string().regex(/^[0-9a-f]{7}$/),
    subject: z.string().max(512),
    time: instant,
    url: z.url(),
  }),
  z.strictObject({
    type: z.enum(["opened", "merged"]),
    number: z.int().positive(),
    title: z.string().max(512),
    time: instant,
    url: z.url(),
  }),
]);
const project = z.strictObject({ projectId: z.uuid() });
export const GitHubActivity = z.object({
  projects: z.array(
    z.union([
      project.extend({
        status: z.literal("read"),
        openPullRequests: count,
        events: z.array(event),
        incomplete: z.array(z.enum(["branches", "history", "unlinked", "pull_requests"])),
      }),
      project.extend({
        status: z.enum(["needs_attention", "unavailable", "no_permission", "not_read"]),
      }),
    ]),
  ),
});
export type GitHubActivity = z.infer<typeof GitHubActivity>;
export const ConnectionStatusQuery = z.strictObject({ workspaceId: z.uuid().optional() });
export const CONNECTION_STATUS_LIMIT = 50;
export const ConnectionStatus = z.object({
  github: z.object({
    total: count,
    problems: count,
    unknown: count,
    checkableUnknown: count,
    oldestCheckAt: instant.nullable(),
    connections: z
      .array(
        z.object({
          workspaceId: z.uuid(),
          projectId: z.uuid(),
          name: ProjectResponseName,
          ...ProjectDisplay.shape,
          repositoryName: GitHubRepositoryName.optional(),
          canCheck: z.boolean(),
          state: z.enum(["works", "problem", "unknown"]),
          reason: z
            .union([
              GitHubRepositoryState.shape.lossReason.unwrap().unwrap(),
              z.enum(["binding_changed", "access_lost", "permission_missing"]),
            ])
            .nullable(),
          verifiedAt: instant.nullable(),
        }),
      )
      .max(CONNECTION_STATUS_LIMIT),
  }),
  herdr: z.object({
    total: count,
    online: count,
    devices: z
      .array(
        z.object({
          id: z.uuid(),
          name: HerdrDeviceItem.shape.name.unwrap(),
          online: z.boolean(),
          lastHeartbeatAt: instant.nullable(),
        }),
      )
      .max(CONNECTION_STATUS_LIMIT),
  }),
});
export type ConnectionStatus = z.infer<typeof ConnectionStatus>;
