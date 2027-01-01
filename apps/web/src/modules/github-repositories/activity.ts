import "server-only";
import type { GitHubActivity, GitHubActivityQuery } from "@devws/contracts";
import { ApiError } from "@/lib/api/errors";
import { limitRequestsPerMinute } from "@/lib/api/rate-limit";
import { getDb } from "@/lib/db";
import {
  requirePersonalWorkspaceOwner,
  type Principal,
  type SessionPrincipal,
} from "@/modules/workspaces/authorization";
import { activityQuery } from "./activity-query";
import { hasPermission } from "./app-provider";
import { fresh, savedAccess } from "./flow";
import { ActivityBudget } from "./installation-limit";
import { readContext, savedColumns, savedJoins, type Saved } from "./read-context";
import { readSaved } from "./saved-read";

type Project = GitHubActivity["projects"][number];
type Row = Saved & {
  live: boolean;
  connectorOwner: boolean;
  started: Date;
  paused: boolean;
  reserved: boolean;
};
const loss = "github_activity_access_lost";

// Repeat the whole selection after the slowest read. An earlier success can
// lose access while another repository is still in flight.
async function snapshot(principal: SessionPrincipal, workspaceId: string) {
  const sent = performance.now();
  const rows = await getDb().$queryRaw<Row[]>`
    SELECT ${savedColumns}, statement_timestamp() AS started,
      connector."userId" IS NOT NULL AS "connectorOwner",
      EXISTS (SELECT FROM "Session" s WHERE s.id=${principal.sessionId}::uuid
        AND s."userId"=m."userId" AND s."expiresAt">statement_timestamp()) AS live,
      EXISTS (SELECT FROM "GitHubPause" r
        WHERE r.key=slot."appId"||'|'||slot."installationId"
          AND r.deadline>statement_timestamp()) AS paused,
      EXISTS (SELECT FROM "RateLimit" r
        WHERE r.key IN ('github|reserve|'||slot."appId"||'|'||slot."installationId",
                         'github|graphql|'||slot."appId"||'|'||slot."installationId")
          AND r."lastRequest">extract(epoch FROM statement_timestamp())*1000) AS reserved
    FROM "WorkspaceMember" m JOIN "Workspace" w ON w.id=m."workspaceId"
    LEFT JOIN "Project" p ON p."workspaceId"=w.id AND p."archivedAt" IS NULL
    ${savedJoins}
    WHERE w.id=${workspaceId}::uuid AND w.type='PERSONAL' AND m.role='OWNER'
      AND w."ownerId"=m."userId" AND m."userId"=${principal.userId}::uuid
    ORDER BY p."updatedAt" DESC,p.id`;
  if (!rows.length) throw new ApiError("WORKSPACE_NOT_FOUND");
  if (!rows[0]!.live) throw new ApiError("UNAUTHENTICATED");
  return { sent, rows: rows.filter((r) => r.binding === "app") };
}

async function readProject(
  principal: SessionPrincipal,
  row: Row,
  range: GitHubActivityQuery,
  budget: ActivityBudget,
): Promise<Project> {
  const { workspaceId, projectId } = row;
  const key = row.appId + "|" + row.installationId;
  const skipped = { projectId, status: "not_read" } as const;
  if (!row.connectorOwner) return { projectId, status: "needs_attention" };
  if (row.paused || row.reserved || budget.blocked(key)) return skipped;
  try {
    const context = await readContext(principal, workspaceId, projectId, { checkPause: true });
    if (context.paused || budget.blocked(key)) return skipped;
    if (context.slot?.revision !== row.revision || context.slot.connectionId !== row.connectionId)
      return { projectId, status: "needs_attention" };
    const access = savedAccess(context, loss);
    access.operation.activity = budget;
    return await readSaved(
      access,
      loss,
      "activity",
      (source) => activityQuery(source, access.target.githubUserId, range),
      (result): Project => {
        if (result.status === "permission_missing") return { projectId, status: "no_permission" };
        if (!result.activity)
          return budget.blocked(key) ? skipped : { projectId, status: "unavailable" };
        return { projectId, status: "read", ...result.activity };
      },
    ).finally(() => access.operation.report());
  } catch (error) {
    if (error instanceof ApiError && error.code === "CONFLICT")
      return { projectId, status: "needs_attention" };
    return budget.blocked(key) ? skipped : { projectId, status: "unavailable" };
  }
}

export async function readGitHubActivity(
  principal: Principal,
  id: string,
  range: GitHubActivityQuery,
  signal: AbortSignal,
): Promise<GitHubActivity> {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  const { workspaceId } = await requirePersonalWorkspaceOwner(principal, id);
  await limitRequestsPerMinute("github|activity|" + principal.userId, 3);
  const budget = new ActivityBudget(signal);
  const { rows } = await snapshot(principal, workspaceId);
  const queue = rows.filter((r) => !r.accessLost).slice(0, 20);
  const results = new Map<string, Project>();
  async function worker(user: SessionPrincipal) {
    while (!budget.deadline.aborted) {
      const row = queue.shift();
      if (!row) return;
      results.set(row.projectId, await readProject(user, row, range, budget));
    }
  }
  await Promise.all(Array.from({ length: 3 }, () => worker(principal)));
  const final = await snapshot(principal, workspaceId);
  const current = new Map(final.rows.map((r) => [r.projectId, r]));
  const projects: Project[] = [];
  for (const initial of rows) {
    const { projectId } = initial;
    const slot = current.get(projectId);
    if (!slot) continue;
    const result = results.get(projectId);
    if (
      slot.accessLost ||
      !slot.connectorOwner ||
      slot.connectionId !== initial.connectionId ||
      slot.revision !== initial.revision
    ) {
      projects.push({ projectId, status: "needs_attention" });
    } else if (!result || slot.paused) {
      projects.push({ projectId, status: "not_read" });
    } else if (
      result.status === "read" &&
      (!fresh({ slot, started: slot.started, sent: final.sent }) ||
        !hasPermission(slot.listPermissions!, "activity"))
    ) {
      projects.push({ projectId, status: "unavailable" });
    } else projects.push(result);
  }
  return { projects };
}
