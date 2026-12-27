import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import {
  HERDR_BASELINE_BOUND_HEADER,
  HERDR_MAX_BODY_BYTES,
  HerdrCredential,
  HerdrSubmissionInput,
} from "@devws/contracts/herdr-values";
import { after } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { readBodyBytes } from "@/lib/api/mutation-body";
import { limitRequestsPerMinute } from "@/lib/api/rate-limit";
import { getDb } from "@/lib/db";
import { getLogger } from "@/lib/logger";
import { requireWorkspaceRole } from "@/modules/workspaces/authorization";
import { saveFinishedDays } from "./history-store";

function scheduleHistory(deviceId: string, workspaceId: string) {
  const failed = () =>
    getLogger({ bindRequest: false }).error(
      { event: "HERDR_HISTORY_SAVE_FAILED" },
      "Could not save Herdr history",
    );
  try {
    after(async () => {
      await saveFinishedDays(deviceId, workspaceId).catch(failed);
    });
  } catch {
    // Registration can fail outside a Next.js request. Intake has committed.
    failed();
  }
}

async function parseSubmission(request: Request) {
  const contentType = request.headers.get("content-type");
  if (
    !contentType ||
    !/^application\/json(?:\s*;\s*charset=(?:utf-8|"utf-8"))?$/i.test(contentType) ||
    request.headers.has("content-encoding") ||
    new URL(request.url).search
  ) {
    throw new ApiError("VALIDATION_ERROR");
  }
  const bytes = await readBodyBytes(request, HERDR_MAX_BODY_BYTES);
  try {
    const input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
    return HerdrSubmissionInput.parse(input);
  } catch {
    throw new ApiError("VALIDATION_ERROR");
  }
}

function authenticated<T extends { credentialDigest: Uint8Array; revokedAt: Date | null }>(
  device: T | null | undefined,
  digest: Buffer,
): asserts device is T {
  const match = timingSafeEqual(digest, device?.credentialDigest ?? Buffer.alloc(32));
  if (!device || !match || device.revokedAt !== null) throw new ApiError("UNAUTHENTICATED");
}

export class HerdrBaselineConflict extends ApiError {
  constructor(readonly minimumBaselineAt: Date) {
    super("CONFLICT");
  }
}

export async function receiveHerdrSubmission(request: Request) {
  // A fixed bucket bounds unauthenticated work and cannot grow with attacker-chosen IDs.
  await limitRequestsPerMinute("herdr:v1:ingress", 600);
  const header = request.headers.get("authorization");
  if (!header?.startsWith("Bearer ") || request.headers.has("cookie")) {
    throw new ApiError("UNAUTHENTICATED");
  }
  const token = HerdrCredential.safeParse(header.slice(7));
  if (!token.success) throw new ApiError("UNAUTHENTICATED");
  const [, deviceId, secret] = token.data.split(".");
  const digest = createHash("sha256").update(secret!).digest();
  const db = getDb();
  const [candidate] = await db.$queryRaw<
    { credentialDigest: Uint8Array; revokedAt: Date | null }[]
  >`
    SELECT d."credentialDigest", d."revokedAt" FROM "HerdrDevice" d
    JOIN "User" u ON u.id = d."userId" AND u."emailVerified"
    WHERE d.id = ${deviceId}::uuid
  `;
  authenticated(candidate, digest);
  await limitRequestsPerMinute(`herdr:v1:device:${deviceId}`, 90);
  const input = await parseSubmission(request);
  const contentDigest = createHash("sha256").update(JSON.stringify(input)).digest();

  const accepted = await db.$transaction(async (tx) => {
    const [device] = await tx.$queryRaw<
      {
        workspaceId: string;
        userId: string;
        credentialDigest: Uint8Array;
        revokedAt: Date | null;
        streamId: string | null;
      }[]
    >`
      SELECT d."workspaceId", d."userId", d."credentialDigest", d."revokedAt", d."streamId"
      FROM "HerdrDevice" d JOIN "Workspace" w ON d."workspaceId" = w.id
      JOIN "User" u ON u.id = d."userId" AND u."emailVerified"
      WHERE d.id = ${deviceId}::uuid AND w.type = 'PERSONAL' AND w."ownerId" = d."userId"
      FOR UPDATE OF d
    `;
    authenticated(device, digest);
    const { workspaceId } = await requireWorkspaceRole(
      device,
      device.workspaceId,
      ["OWNER"],
      tx,
    ).catch((error: unknown) => {
      if (error instanceof ApiError) throw new ApiError("UNAUTHENTICATED");
      throw error;
    });
    const [receipt] = await tx.$queryRaw<{ digest: Uint8Array }[]>`
      SELECT digest FROM "HerdrSubmission"
      WHERE "workspaceId" = ${workspaceId}::uuid AND "deviceId" = ${deviceId}::uuid
        AND "submissionId" = ${input.submissionId}::uuid
    `;
    if (receipt) {
      if (!timingSafeEqual(contentDigest, receipt.digest)) throw new ApiError("CONFLICT");
      return;
    }
    if (
      input.kind === "baseline" &&
      device.streamId &&
      request.headers.get(HERDR_BASELINE_BOUND_HEADER) === "1"
    ) {
      // A new baseline must establish state at or after the previous coverage bound.
      // Read the previous receipt and coverage after taking the device lock.
      // For a clock rollback, test the proposed inventory at the high water
      // time itself. Reporting a conflicting tie would force another retry.
      const tie =
        input.durableSessions && !input.gapBeforeBaseline
          ? Prisma.sql`, (SELECT max(a."maxObservedAt") + interval '1 millisecond'
            FROM jsonb_array_elements(${JSON.stringify(input.observations)}::jsonb) r
            JOIN "HerdrAgentState" a ON a."agentSessionId" = r->>'agentSessionId'
            WHERE a."workspaceId" = c."workspaceId" AND a."deviceId" = c."deviceId"
              AND a."periodSequence" = c."periodSequence" AND c."heartbeatReceivedAt" IS NOT NULL
              AND a."latestReading" ? 'slotId' AND r->>'status' NOT IN ('unknown', a.status))`
          : Prisma.empty;
      const [bound] = await tx.$queryRaw<{ minimumBaselineAt: Date }[]>`
        SELECT greatest(b."sentAt" + interval '1 millisecond', c."deviceTimeHighWaterAt" ${tie}) AS "minimumBaselineAt"
        FROM "HerdrSubmission" b
        LEFT JOIN "HerdrCoverage" c ON c."workspaceId" = b."workspaceId" AND c."deviceId" = b."deviceId"
        WHERE b."workspaceId" = ${workspaceId}::uuid AND b."deviceId" = ${deviceId}::uuid
          AND b."streamId" = ${device.streamId}::uuid AND b.sequence = 0
      `;
      if (bound && Date.parse(input.sentAt) < bound.minimumBaselineAt.getTime()) {
        throw new HerdrBaselineConflict(bound.minimumBaselineAt);
      }
    }
    // The observation ID guard rejects a new receipt before the stream state changes.
    const durable = input.kind === "baseline" && input.durableSessions;
    const saved = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO "HerdrSubmission" ("workspaceId", "deviceId", "submissionId", "streamId",
        "sequence", "kind", "sentAt", "digest", "observations", "gapBeforeBaseline"
        ${durable ? Prisma.sql`, "durableSessions", "endedSessionIds"` : Prisma.empty})
      VALUES (${workspaceId}::uuid, ${deviceId}::uuid, ${input.submissionId}::uuid,
        ${input.streamId}::uuid, ${input.sequence}, ${input.kind}, ${new Date(input.sentAt)},
        ${contentDigest}, ${JSON.stringify("observations" in input ? input.observations : [])}::jsonb,
        ${input.kind === "baseline" && input.gapBeforeBaseline}
        ${durable ? Prisma.sql`, true, ${input.endedSessionIds ?? []}::uuid[]` : Prisma.empty})
      RETURNING id
    `;
    if (!saved.length) throw new ApiError("CONFLICT");
    return workspaceId;
  });
  if (accepted && input.kind === "baseline") scheduleHistory(deviceId!, accepted);
}
