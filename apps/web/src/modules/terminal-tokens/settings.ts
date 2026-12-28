import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { projectDisplay, projectObject } from "@/modules/projects/display";
import { type Principal, requirePersonalWorkspaceOwner } from "@/modules/workspaces/authorization";
import { personalWorkspaceForMenu } from "@/modules/workspaces/queries";
import { MAX_LISTED_TOKENS, summary, type TokenSummary } from "./index";

type Row = TokenSummary & {
  active: boolean;
  project: {
    id: string;
    name: string;
    color: string | null;
    icon: string | null;
    archived?: boolean;
  };
};

export async function listPersonalTerminalTokens(
  principal: Principal,
  { includeArchiveStatus = false } = {},
) {
  if (principal.authMethod !== "session") throw new ApiError("FORBIDDEN");
  const personal = await personalWorkspaceForMenu(principal);
  if (!personal) return null;
  const { workspaceId, userId } = await requirePersonalWorkspaceOwner(principal, personal.id);
  const db = getDb();
  // Apply the limit after sorting across all projects, including archived projects.
  const [rows, projects] = await Promise.all([
    db.$queryRaw<Row[]>`
      SELECT t.id, t.purpose, t.control, t."createdAt", t."expiresAt", t."revokedAt",
        t."revokedAt" IS NULL AND t."expiresAt" > now() AS active,
        ${projectObject(Prisma.sql`p`, includeArchiveStatus)} AS project
      FROM "ProjectTerminalToken" t
      JOIN "Project" p ON p."workspaceId" = t."workspaceId" AND p.id = t."projectId"
      WHERE t."workspaceId" = ${workspaceId}::uuid AND t."userId" = ${userId}::uuid
      ORDER BY active DESC, t."createdAt" DESC, t.id DESC
      LIMIT ${MAX_LISTED_TOKENS + 1}`,
    db.project.findMany({
      where: { workspaceId, archivedAt: null },
      select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
  ]);
  return {
    workspaceId,
    projects,
    hasMore: rows.length > MAX_LISTED_TOKENS,
    tokens: rows.slice(0, MAX_LISTED_TOKENS).map((row) => ({
      ...summary(row),
      state: row.revokedAt ? "Revoked" : row.active ? "Active" : "Expired",
      project: {
        id: row.project.id,
        ...projectDisplay(row.project),
        ...(includeArchiveStatus && { archived: row.project.archived }),
      },
    })),
  };
}

export type PersonalTokens = NonNullable<Awaited<ReturnType<typeof listPersonalTerminalTokens>>>;
