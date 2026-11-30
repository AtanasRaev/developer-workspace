import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { decodeCursor, encodeCursor } from "@/lib/api/cursor";

const ID = "0189abcd-0000-7000-8000-00000000000a";

function expectInvalid(cursor: string) {
  try {
    decodeCursor(cursor);
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe("VALIDATION_ERROR");
    expect((error as ApiError).details).toEqual([{ path: ["cursor"], code: "invalid_cursor" }]);
    if (cursor) expect(JSON.stringify((error as ApiError).details)).not.toContain(cursor);
    return;
  }
  throw new Error("expected decodeCursor to throw");
}

describe("cursor", () => {
  it("encodes and decodes an ID", () => {
    const cursor = encodeCursor(ID);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(cursor)).toBe(ID);
  });

  it.each([
    ["not base64url", "!!!"],
    ["base64url of a non-UUID", Buffer.from("x").toString("base64url")],
    ["an upper-case UUID (not made by the server)", encodeCursor(ID.toUpperCase())],
    ["a non-canonical encoding", `${encodeCursor(ID)}=`],
    ["an empty value", ""],
  ])("rejects %s", (_label, cursor) => {
    expectInvalid(cursor);
  });
});
