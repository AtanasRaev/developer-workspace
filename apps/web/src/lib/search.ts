import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";

export type CursorKey = { instant: Date; id: string; flag: boolean };
const cursorKey = z.tuple([z.iso.datetime(), z.uuid(), z.boolean(), z.string()]);

// The digest binds the key to the filters. Every page checks access independently.
export function cursorFor(scope: string, key: CursorKey) {
  const values = [key.instant.toISOString(), key.id, key.flag];
  const digest = createHash("sha256")
    .update(scope)
    .update(JSON.stringify(values))
    .digest("base64url");
  return Buffer.from(JSON.stringify([...values, digest])).toString("base64url");
}

export function readCursor(scope: string, cursor: string): CursorKey {
  const error = new ApiError("VALIDATION_ERROR", {
    details: [{ path: ["cursor"], code: "invalid_cursor" }],
  });
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(cursor, "base64url").toString());
  } catch {
    throw error;
  }
  const key = cursorKey.safeParse(decoded);
  if (!key.success) throw error;
  const [value, id, flag] = key.data;
  const boundary = { instant: new Date(value), id, flag };
  if (cursorFor(scope, boundary) !== cursor) throw error;
  return boundary;
}

// Final sigma and medial sigma must match even when a search ends inside a word.
export function foldCase(value: Prisma.Sql) {
  return Prisma.sql`translate(lower(${value}::text COLLATE "und-x-icu"), 'ς', 'σ')`;
}
