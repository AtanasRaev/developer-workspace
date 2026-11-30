import { describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { isUniqueViolation } from "@/lib/prisma-errors";

// Shape observed from Prisma 7.10.1 with @prisma/adapter-pg (see the integration test).
function adapterMeta(index: string): Record<string, unknown> {
  return {
    driverAdapterError: {
      name: "DriverAdapterError",
      cause: {
        originalCode: "23505",
        originalMessage: `duplicate key value violates unique constraint "${index}"`,
        kind: "UniqueConstraintViolation",
        constraint: { index },
        table: "Workspace",
      },
    },
    modelName: "Workspace",
  };
}

function knownError(code: string, meta?: Record<string, unknown>) {
  return new Prisma.PrismaClientKnownRequestError("test error", {
    code,
    clientVersion: "7.10.1",
    meta,
  });
}

describe("isUniqueViolation", () => {
  it("returns true for P2002 on the given constraint", () => {
    const error = knownError("P2002", adapterMeta("workspace_one_personal_per_owner"));
    expect(isUniqueViolation(error, "workspace_one_personal_per_owner")).toBe(true);
  });

  it("returns false for P2002 on a different constraint", () => {
    const error = knownError("P2002", adapterMeta("Workspace_slug_key"));
    expect(isUniqueViolation(error, "workspace_one_personal_per_owner")).toBe(false);
  });

  it("returns false for a different error code", () => {
    const error = knownError("P2003", adapterMeta("Workspace_slug_key"));
    expect(isUniqueViolation(error, "Workspace_slug_key")).toBe(false);
  });

  it("returns false when the cause is not a unique constraint violation", () => {
    const meta = adapterMeta("Workspace_slug_key");
    const cause = (meta.driverAdapterError as { cause: Record<string, unknown> }).cause;
    cause.kind = "ForeignKeyConstraintViolation";
    expect(isUniqueViolation(knownError("P2002", meta), "Workspace_slug_key")).toBe(false);
  });

  it.each([
    ["no meta", undefined],
    ["empty meta", {}],
    ["legacy target only", { target: ["slug"] }],
    ["legacy target with the name", { target: "Workspace_slug_key" }],
    ["driverAdapterError is null", { driverAdapterError: null }],
    ["driverAdapterError is a string", { driverAdapterError: "Workspace_slug_key" }],
    ["cause missing", { driverAdapterError: { name: "DriverAdapterError" } }],
    [
      "constraint missing",
      { driverAdapterError: { cause: { kind: "UniqueConstraintViolation" } } },
    ],
    [
      "constraint is a string",
      {
        driverAdapterError: {
          cause: { kind: "UniqueConstraintViolation", constraint: "Workspace_slug_key" },
        },
      },
    ],
    [
      "constraint with fields only",
      {
        driverAdapterError: {
          cause: { kind: "UniqueConstraintViolation", constraint: { fields: ["slug"] } },
        },
      },
    ],
  ])("returns false when meta is malformed (%s)", (_label, meta) => {
    expect(isUniqueViolation(knownError("P2002", meta), "Workspace_slug_key")).toBe(false);
  });

  it.each([
    ["a plain Error", new Error("Workspace_slug_key")],
    ["null", null],
    ["undefined", undefined],
    ["a string", "P2002"],
    ["a look-alike object", { code: "P2002", meta: adapterMeta("Workspace_slug_key") }],
  ])("returns false for %s", (_label, error) => {
    expect(isUniqueViolation(error, "Workspace_slug_key")).toBe(false);
  });
});
