import "server-only";
import { z } from "zod";
import { ApiError } from "@/lib/api/errors";

const uuid = z.uuid();

/** Makes an opaque pagination cursor from a record ID. */
export function encodeCursor(id: string): string {
  return Buffer.from(id, "utf8").toString("base64url");
}

/**
 * Returns the record ID of a cursor. A cursor that this server did not make (not a canonical
 * encoding of a lowercase UUID) gives VALIDATION_ERROR. The details do not contain the cursor.
 */
export function decodeCursor(cursor: string): string {
  const id = Buffer.from(cursor, "base64url").toString("utf8");
  if (!uuid.safeParse(id).success || id !== id.toLowerCase() || encodeCursor(id) !== cursor) {
    throw new ApiError("VALIDATION_ERROR", {
      details: [{ path: ["cursor"], code: "invalid_cursor" }],
    });
  }
  return id;
}
