import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import {
  HERDR_MAX_BODY_BYTES,
  HerdrCredential,
  HerdrSubmissionInput,
} from "@devws/contracts/herdr-values";
import { ApiError } from "@/lib/api/errors";
import { readBodyBytes } from "@/lib/api/mutation-body";
import { getDb } from "@/lib/db";
import { requireWorkspaceRole } from "@/modules/workspaces/authorization";

async function limit(key: string, maximum: number) {
  const rows = await getDb().$queryRaw<{ count: number }[]>`
    INSERT INTO "RateLimit" (id, key, count, "lastRequest")
    VALUES (gen_random_uuid(), ${key}, 1, (extract(epoch FROM statement_timestamp()) * 1000)::bigint)
    ON CONFLICT (key) DO UPDATE SET
      count = CASE
        WHEN "RateLimit"."lastRequest" / 60000 < excluded."lastRequest" / 60000 THEN 1
        ELSE least("RateLimit".count + 1, ${maximum + 1})
      END,
      "lastRequest" = greatest("RateLimit"."lastRequest", excluded."lastRequest")
    RETURNING count
  `;
  if (!rows[0] || rows[0].count > maximum) throw new ApiError("RATE_LIMITED");
}

async function parseSubmission(request: Request) {
  const contentType = request.headers.get("content-type");
  const length = request.headers.get("content-length");
  if (
    !contentType ||
    !/^application\/json(?:\s*;\s*charset=(?:utf-8|"utf-8"))?$/i.test(contentType) ||
    request.headers.has("content-encoding") ||
    new URL(request.url).search ||
    (length !== null && (!/^\d+$/.test(length) || Number(length) > HERDR_MAX_BODY_BYTES))
  ) {
    throw new ApiError("VALIDATION_ERROR");
  }
  try {
    const bytes = await readBodyBytes(request, HERDR_MAX_BODY_BYTES, 2_500);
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

export async function receiveHerdrSubmission(request: Request) {
  // A fixed bucket bounds unauthenticated work and cannot grow with attacker-chosen IDs.
  await limit("herdr:v1:ingress", 600);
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
  await limit(`herdr:v1:device:${deviceId}`, 90);
  const input = await parseSubmission(request);
  const contentDigest = createHash("sha256").update(JSON.stringify(input)).digest();

  await db.$transaction(async (tx) => {
    const [device] = await tx.$queryRaw<
      {
        workspaceId: string;
        userId: string;
        credentialDigest: Uint8Array;
        revokedAt: Date | null;
      }[]
    >`
      SELECT d."workspaceId", d."userId", d."credentialDigest", d."revokedAt"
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
    const saved = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO "HerdrSubmission" ("workspaceId", "deviceId", "submissionId", "streamId",
        "sequence", "kind", "sentAt", "digest", "observations", "gapBeforeBaseline")
      VALUES (${workspaceId}::uuid, ${deviceId}::uuid, ${input.submissionId}::uuid,
        ${input.streamId}::uuid, ${input.sequence}, ${input.kind}, ${new Date(input.sentAt)},
        ${contentDigest}, ${JSON.stringify("observations" in input ? input.observations : [])}::jsonb,
        ${input.kind === "baseline" && input.gapBeforeBaseline})
      RETURNING id
    `;
    if (!saved.length) throw new ApiError("CONFLICT");
  });
}
