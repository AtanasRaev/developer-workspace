import "server-only";
import { writableRepositoryOwner } from "@devws/contracts/github-repository-values";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getGitHubPilot } from "./provider";

export const slotSelect = {
  workspaceId: true,
  projectId: true,
  revision: true,
  binding: true,
  repositoryId: true,
  name: true,
  url: true,
  verifiedAt: true,
  accessLost: true,
  appId: true,
  lossReason: true,
  connectedBy: true,
  listPermissions: true,
  permissionsRevision: true,
} as const;

export type Slot = Prisma.ProjectGitHubRepositoryGetPayload<{ select: typeof slotSelect }>;
export type Connection = NonNullable<ReturnType<typeof getGitHubPilot>>;

type AppConfig = { appId: string } | null;
type Unavailable =
  | "wrong_workspace"
  | "disconnected"
  | "app_disabled"
  | "wrong_app"
  | "recheck_required"
  | "pilot_unavailable"
  | "binding_changed"
  | "access_lost";

export function parseGitHubAppConfig(value: string | undefined): AppConfig {
  if (!value || !/^[1-9][0-9]{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) {
    return null;
  }
  return { appId: value };
}

// This resolver supplies only pilot credentials. Saved lists use savedAccess.
export function resolveGitHubConnection(
  workspaceId: string,
  slot: Pick<Slot, "workspaceId" | "binding" | "repositoryId" | "appId" | "accessLost"> | null,
  {
    app = parseGitHubAppConfig(process.env.GITHUB_APP_ID),
    purpose = "read",
    diagnoseMissingKey = false,
  }: { app?: AppConfig; purpose?: "read" | "verify"; diagnoseMissingKey?: boolean } = {},
): { connection: Connection; reason: null } | { connection: null; reason: Unavailable } {
  if (slot && slot.workspaceId !== workspaceId)
    return { connection: null, reason: "wrong_workspace" };
  if (slot && (slot.appId !== null || slot.binding === "app")) {
    if (!app) return { connection: null, reason: "app_disabled" };
    if (slot.appId !== app.appId) return { connection: null, reason: "wrong_app" };
    return { connection: null, reason: "recheck_required" };
  }
  if (purpose === "read" && !slot?.binding) return { connection: null, reason: "disconnected" };
  const pilot = getGitHubPilot(workspaceId, { diagnoseMissingKey });
  if (!pilot) return { connection: null, reason: "pilot_unavailable" };
  if (slot?.binding && slot.binding !== pilot.fingerprint) {
    return { connection: null, reason: "binding_changed" };
  }
  if (purpose === "read") {
    if (slot?.repositoryId !== String(pilot.binding.repositoryId)) {
      return { connection: null, reason: "binding_changed" };
    }
    if (slot.accessLost) return { connection: null, reason: "access_lost" };
  }
  return { connection: pilot, reason: null };
}

// G1 validates every saved link and attachment when it reads a list.
export function requireWritableRepositoryOwner(name: string) {
  if (!writableRepositoryOwner(name))
    throw new ApiError("CONFLICT", { details: [{ path: [], code: "github_owner_unsupported" }] });
}
