import {
  ERROR_MESSAGES,
  ERROR_STATUS,
  ErrorCode,
  ListWorkspacesQuery,
  WorkspaceIdParams,
  buildOpenApiDocument,
} from "@devws/contracts";
import { describe, expect, it } from "vitest";

describe("error codes", () => {
  it("has the 9 codes of the plan and METHOD_NOT_ALLOWED, with their HTTP status", () => {
    expect(ERROR_STATUS).toEqual({
      VALIDATION_ERROR: 400,
      UNAUTHENTICATED: 401,
      FORBIDDEN: 403,
      WORKSPACE_NOT_FOUND: 404,
      NOT_FOUND: 404,
      METHOD_NOT_ALLOWED: 405,
      CONFLICT: 409,
      RATE_LIMITED: 429,
      INTERNAL_ERROR: 500,
      SERVICE_UNAVAILABLE: 503,
    });
    expect(ErrorCode.options).toHaveLength(10);
  });

  it("has a fixed message for each code", () => {
    for (const code of ErrorCode.options) {
      expect(ERROR_MESSAGES[code]).toMatch(/\S/);
    }
  });
});

describe("ListWorkspacesQuery", () => {
  it.each(["0", "101", "abc", "1e1", "-1", "", "1000", " 5"])("rejects limit %j", (limit) => {
    expect(ListWorkspacesQuery.safeParse({ limit }).success).toBe(false);
  });

  it.each([
    ["1", 1],
    ["20", 20],
    ["100", 100],
  ])("accepts limit %j", (limit, expected) => {
    expect(ListWorkspacesQuery.parse({ limit })).toEqual({ limit: expected });
  });

  it("accepts a missing limit and cursor", () => {
    expect(ListWorkspacesQuery.parse({})).toEqual({});
  });

  it("rejects a cursor that is not base64url or is too long", () => {
    expect(ListWorkspacesQuery.safeParse({ cursor: "!!!" }).success).toBe(false);
    expect(ListWorkspacesQuery.safeParse({ cursor: "a".repeat(65) }).success).toBe(false);
  });

  it("ignores unknown keys", () => {
    expect(ListWorkspacesQuery.parse({ other: "x" })).toEqual({});
  });
});

describe("WorkspaceIdParams", () => {
  it("rejects a value that is not a UUID", () => {
    expect(WorkspaceIdParams.safeParse({ id: "not-a-uuid" }).success).toBe(false);
  });

  it("accepts a UUID", () => {
    const id = "01937a3c-0000-7000-8000-000000000001";
    expect(WorkspaceIdParams.parse({ id })).toEqual({ id });
  });
});

function collectRefs(value: unknown, refs: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectRefs(item, refs);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key === "$ref" && typeof item === "string") refs.push(item);
      else collectRefs(item, refs);
    }
  }
  return refs;
}

describe("buildOpenApiDocument", () => {
  const doc = buildOpenApiDocument();

  it("is OpenAPI 3.1 with the 6 routes, GET only", () => {
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths).sort()).toEqual([
      "/api/v1/health",
      "/api/v1/me",
      "/api/v1/openapi.json",
      "/api/v1/ready",
      "/api/v1/workspaces",
      "/api/v1/workspaces/{id}",
    ]);
    for (const operations of Object.values(doc.paths)) {
      expect(Object.keys(operations)).toEqual(["get"]);
    }
  });

  it("describes the 404 and 405 answers and lists METHOD_NOT_ALLOWED as an error code", () => {
    expect(doc.info.description).toContain("METHOD_NOT_ALLOWED");
    expect(doc.info.description).toContain("NOT_FOUND");
    const errorCode = doc.components.schemas.ErrorCode as { enum: string[] };
    expect(errorCode.enum).toContain("METHOD_NOT_ALLOWED");
  });

  it("resolves every $ref to a component schema", () => {
    const refs = collectRefs(doc);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref).toMatch(/^#\/components\/schemas\//);
      const name = ref.slice("#/components/schemas/".length);
      expect(doc.components.schemas).toHaveProperty(name);
    }
    expect(JSON.stringify(doc)).not.toContain("#/$defs");
  });

  it("has no $schema or $id keys inside components", () => {
    const text = JSON.stringify(doc.components);
    expect(text).not.toContain('"$schema"');
    expect(text).not.toContain('"$id"');
  });

  type Operation = {
    security?: unknown;
    responses: Record<string, { headers?: Record<string, unknown> }>;
  };
  const operations = () =>
    Object.entries(doc.paths).map(
      ([path, ops]) => [path, (ops as { get: Operation }).get] as const,
    );

  it("declares the session cookie and uses it on the authenticated routes only", () => {
    expect(doc.components.securitySchemes).toEqual({
      sessionCookie: expect.objectContaining({
        type: "apiKey",
        in: "cookie",
        name: "better-auth.session_token",
      }),
    });
    const authenticated = ["/api/v1/me", "/api/v1/workspaces", "/api/v1/workspaces/{id}"];
    for (const [path, operation] of operations()) {
      if (authenticated.includes(path)) {
        expect(operation.security).toEqual([{ sessionCookie: [] }]);
      } else {
        expect(operation.security).toBeUndefined();
      }
    }
  });

  it("has the x-request-id header and a 500 response on every operation", () => {
    for (const [, operation] of operations()) {
      expect(operation.responses).toHaveProperty("500");
      for (const response of Object.values(operation.responses)) {
        expect(response.headers).toHaveProperty("x-request-id");
      }
    }
  });

  it("does not forbid unknown keys in response schemas", () => {
    expect(JSON.stringify(doc.components.schemas)).not.toContain('"additionalProperties":false');
  });

  it("can be serialized to JSON", () => {
    expect(() => JSON.parse(JSON.stringify(doc))).not.toThrow();
  });
});
