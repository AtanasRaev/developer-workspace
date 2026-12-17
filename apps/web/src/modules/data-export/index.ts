import "server-only";
import { version as appVersion } from "../../../package.json";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { getLogger } from "@/lib/logger";
import { requireWorkspaceRole, type Principal } from "@/modules/workspaces/authorization";
import { writePersonalRows } from "./personal";
import { ExportRows } from "./rows";
import { exportJson } from "./serialization";
import { writeWorkspaceRows } from "./workspace";
import { ExportZip } from "./zip";

const EXPORTS_PER_MINUTE = 3;

export async function requireWorkspaceExportAccess(
  principal: Principal,
  requestedId: string,
  db: Prisma.TransactionClient = getDb(),
) {
  const access = await requireWorkspaceRole(principal, requestedId, ["OWNER", "ADMIN"], db);
  const workspace = await db.workspace.findFirst({
    where: {
      id: access.workspaceId,
      ...(access.role === "OWNER" ? { ownerId: access.userId } : {}),
    },
    select: { name: true, type: true },
  });
  if (!workspace) throw new ApiError("WORKSPACE_NOT_FOUND");
  return { ...access, ...workspace };
}

async function limitExport(userId: string, scope: "personal" | "workspace") {
  const key = `export|${scope}|${userId}`;
  const [row] = await getDb().$queryRaw<{ count: number }[]>`
    INSERT INTO "RateLimit" (id, key, count, "lastRequest")
    VALUES (gen_random_uuid(), ${key}, 1, (extract(epoch FROM statement_timestamp()) * 1000)::bigint)
    ON CONFLICT (key) DO UPDATE SET
      count = CASE
        WHEN "RateLimit"."lastRequest" / 60000 < excluded."lastRequest" / 60000 THEN 1
        ELSE least("RateLimit".count + 1, ${EXPORTS_PER_MINUTE + 1})
      END,
      "lastRequest" = greatest("RateLimit"."lastRequest", excluded."lastRequest")
    RETURNING count
  `;
  if (!row || row.count > EXPORTS_PER_MINUTE) throw new ApiError("RATE_LIMITED");
}

export async function downloadDataExport(
  request: Request,
  principal: Principal,
  requestedWorkspaceId?: string,
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  const scope = requestedWorkspaceId === undefined ? "personal" : "workspace";
  const headers = {
    "content-type": "application/zip",
    "content-disposition": `attachment; filename="devws-${scope}-export.zip"`,
  };
  if (requestedWorkspaceId !== undefined) {
    await requireWorkspaceExportAccess(principal, requestedWorkspaceId);
  }
  if (request.method === "HEAD") return new Response(null, { headers });
  await limitExport(principal.userId, scope);

  const zip = await ExportZip.create(request.signal);
  try {
    const rows = new ExportRows(zip);
    const exportedAt = new Date().toISOString();
    const workspaceId = await getDb().$transaction(
      async (db) => {
        if (requestedWorkspaceId === undefined) {
          await writePersonalRows(db, rows, principal.userId);
          return undefined;
        }
        const access = await requireWorkspaceExportAccess(principal, requestedWorkspaceId, db);
        await writeWorkspaceRows(db, rows, access.workspaceId, access.userId);
        return access.workspaceId;
      },
      { isolationLevel: "RepeatableRead", timeout: 20_000 },
    );
    await zip.add("manifest.json", [
      exportJson({
        schemaVersion: 1,
        exportedAt,
        appVersion,
        scope,
        counts: rows.counts,
      }) + "\n",
    ]);
    const bytes = await zip.finish();
    const response = new Response(zip.stream(), {
      headers: { ...headers, "content-length": String(bytes) },
    });
    getLogger().info(
      { event: "data_export.prepared", scope, workspaceId, exportedAt },
      "Data export prepared",
    );
    return response;
  } catch (error) {
    await zip.close();
    throw error;
  }
}
