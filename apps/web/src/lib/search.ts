import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";

export type CursorKey = { instant: Date; id: string; flag: boolean };
type NameKey = { name: string; id: string };
const nameKey = z.tuple([
  z
    .string()
    .regex(/^[^\uD800-\uDFFF]*$/u)
    .refine((value) => !value.includes("\0")),
  z.uuid(),
  z.string(),
]);
type RankedKey = { instant: Date; id: string; rank: number };
const cursorKey = z.tuple([
  z.iso.datetime(),
  z.uuid(),
  z.union([z.boolean(), z.int32()]),
  z.string(),
]);

// The digest binds the key to the filters. Every page checks access independently.
export function cursorFor(scope: string, key: CursorKey | RankedKey | NameKey) {
  const values =
    "name" in key
      ? [key.name, key.id]
      : [key.instant.toISOString(), key.id, "rank" in key ? key.rank : key.flag];
  const digest = createHash("sha256")
    .update(scope)
    .update(JSON.stringify(values))
    .digest("base64url");
  return Buffer.from(JSON.stringify([...values, digest])).toString("base64url");
}

export function readCursor(scope: string, cursor: string): CursorKey;
export function readCursor(scope: string, cursor: string, kind: "rank"): RankedKey;
export function readCursor(scope: string, cursor: string, kind: "name"): NameKey;
export function readCursor(scope: string, cursor: string, kind?: "rank" | "name") {
  const error = new ApiError("VALIDATION_ERROR", {
    details: [{ path: ["cursor"], code: "invalid_cursor" }],
  });
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(cursor, "base64url").toString());
  } catch {
    throw error;
  }
  if (kind === "name") {
    const key = nameKey.safeParse(decoded);
    if (!key.success) throw error;
    const [name, id] = key.data;
    const boundary = { name, id };
    if (cursorFor(scope, boundary) !== cursor) throw error;
    return boundary;
  }
  const key = cursorKey.safeParse(decoded);
  if (!key.success) throw error;
  const [value, id, part] = key.data;
  if ((kind === "rank") !== (typeof part === "number")) throw error;
  const instant = new Date(value);
  const boundary =
    typeof part === "number" ? { instant, id, rank: part } : { instant, id, flag: part };
  if (cursorFor(scope, boundary) !== cursor) throw error;
  return boundary;
}

// Final sigma and medial sigma must match even when a search ends inside a word.
export function foldCase(value: Prisma.Sql) {
  return Prisma.sql`translate(lower(${value}::text COLLATE "und-x-icu"), 'ς', 'σ')`;
}
