import "server-only";
import { version as appVersion } from "../../../package.json";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { limitRequestsPerMinute } from "@/lib/api/rate-limit";
import { getDb } from "@/lib/db";
import { getLogger } from "@/lib/logger";
import { requireWorkspaceRole, type Principal } from "@/modules/workspaces/authorization";
import { writePersonalRows } from "./personal";
import { ExportRows } from "./rows";
import { exportJson } from "./serialization";
import { writeAttachmentRows, writeWorkspaceRows } from "./workspace";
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
    select: { id: true, type: true },
  });
  if (!workspace) throw new ApiError("WORKSPACE_NOT_FOUND");
  return { ...access, type: workspace.type };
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
  await limitRequestsPerMinute(`export|${scope}|${principal.userId}`, EXPORTS_PER_MINUTE);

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
        await writeWorkspaceRows(
          db,
          rows,
          access.workspaceId,
          access.userId,
          access.role === "OWNER",
        );
        if (access.type === "PERSONAL" && access.role === "OWNER") {
          await writeAttachmentRows(db, rows, access.workspaceId);
        }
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
