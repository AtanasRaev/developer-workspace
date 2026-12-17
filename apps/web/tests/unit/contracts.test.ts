import {
  ERROR_MESSAGES,
  ERROR_STATUS,
  ErrorCode,
  GitHubPullRequestPage,
  GitHubPullRequestQuery,
  ListWorkspacesQuery,
  UpdateFeedbackInput,
  WorkspaceIdParams,
  buildOpenApiDocument,
} from "@devws/contracts";
import { Ajv2020 } from "ajv/dist/2020";
import { describe, expect, it } from "vitest";

describe("error codes", () => {
  it("defines an HTTP status for each API error code", () => {
    expect(ERROR_STATUS).toEqual({
      VALIDATION_ERROR: 400,
      TIMESHEET_EXPORT_LIMIT: 400,
      DATA_EXPORT_LIMIT: 400,
      DEVELOPMENT_COST_REPORT_LIMIT: 400,
      UNAUTHENTICATED: 401,
      FORBIDDEN: 403,
      WORKSPACE_NOT_FOUND: 404,
      NOT_FOUND: 404,
      METHOD_NOT_ALLOWED: 405,
      CONFLICT: 409,
      PAYLOAD_TOO_LARGE: 413,
      RATE_LIMITED: 429,
      INTERNAL_ERROR: 500,
      SERVICE_UNAVAILABLE: 503,
    });
    expect([...ErrorCode.options].sort()).toEqual(Object.keys(ERROR_STATUS).sort());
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

describe("GitHub pull request listing", () => {
  it("uses the first page by default and bounds the query", () => {
    expect(GitHubPullRequestQuery.parse({ revision: "0" })).toEqual({ revision: 0, page: 1 });
    expect(GitHubPullRequestQuery.parse({ revision: "2147483647", page: "50" })).toEqual({
      revision: 2147483647,
      page: 50,
    });
    for (const page of ["0", "51", "1e1", "01", "2\n"]) {
      expect(GitHubPullRequestQuery.safeParse({ revision: "0", page }).success).toBe(false);
    }
    expect(GitHubPullRequestQuery.safeParse({ page: "1" }).success).toBe(false);
    expect(GitHubPullRequestQuery.safeParse({ revision: "2147483648" }).success).toBe(false);
  });

  it("accepts only canonical GitHub links with the expected pull request number", () => {
    const item = { number: 12, title: "<b>Plain text</b>", draft: true };
    const parse = (url: string) =>
      GitHubPullRequestPage.safeParse({ items: [{ ...item, url }], hasNext: false });
    expect(parse("https://github.com/example/repo/pull/12").success).toBe(true);
    expect(parse("https://github.com/example/repo/pull/13").success).toBe(false);
    expect(parse("https://github.com@example.org/example/repo/pull/12").success).toBe(false);
    expect(parse("https://github.com/example/repo/pull/12?extra=1").success).toBe(false);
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
  const doc = buildOpenApiDocument("better-auth.session_token");

  it("documents when the client directory uses pagination", () => {
    const operation = doc.paths["/api/v1/workspaces/{id}/clients"].get;
    expect(operation.description).toBe(
      "Omit both limit and cursor to return all clients without pagination.",
    );
    expect(operation.parameters).toContainEqual(
      expect.objectContaining({
        name: "limit",
        description: "Page size from 1 to 100. With a cursor and no limit, the page size is 20.",
      }),
    );
  });
  const teamAssignmentPath = "/api/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}/assignee";
  const teamStatusPath = "/api/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}/status";

  const personalWorkspacePaths = {
    "/api/v1/workspaces/{id}/projects": ["get", "post"],
    "/api/v1/workspaces/{id}/projects/{projectId}": ["get", "patch"],
    "/api/v1/workspaces/{id}/projects/{projectId}/github-repository": ["get", "post"],
    "/api/v1/workspaces/{id}/projects/{projectId}/github-repository/pull-requests": ["get"],
    "/api/v1/workspaces/{id}/projects/{projectId}/github-repository/branches": ["get"],
    "/api/v1/workspaces/{id}/projects/{projectId}/github-repository/commits": ["get"],
    "/api/v1/workspaces/{id}/projects/{projectId}/github-repository/issues": ["get"],
    "/api/v1/workspaces/{id}/projects/{projectId}/invoices": ["get", "post"],
    "/api/v1/workspaces/{id}/projects/{projectId}/invoices/eligible-entries": ["get"],
    "/api/v1/workspaces/{id}/projects/{projectId}/invoices/{invoiceId}": ["delete", "get", "patch"],
    "/api/v1/workspaces/{id}/projects/{projectId}/invoices/{invoiceId}/payments": ["post"],
    "/api/v1/workspaces/{id}/projects/{projectId}/invoices/{invoiceId}/payments/{paymentId}/reversal":
      ["post"],
    "/api/v1/workspaces/{id}/projects/{projectId}/rates": ["get", "post"],
    "/api/v1/workspaces/{id}/projects/{projectId}/terminal-tokens": ["get", "post"],
    "/api/v1/workspaces/{id}/projects/{projectId}/terminal-tokens/{tokenId}": ["delete"],
    "/api/v1/workspaces/{id}/projects/{projectId}/tasks": ["get", "post"],
    "/api/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}": ["get", "patch"],
    "/api/v1/workspaces/{id}/projects/{projectId}/time-entries": ["get", "post"],
    "/api/v1/workspaces/{id}/projects/{projectId}/time-entries/{entryId}": ["get", "patch"],
    "/api/v1/workspaces/{id}/projects/{projectId}/repository-links": ["get", "post"],
    "/api/v1/workspaces/{id}/projects/{projectId}/repository-links/{linkId}": ["delete", "patch"],
    "/api/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}/pull-request-links": [
      "get",
      "post",
    ],
    "/api/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}/pull-request-links/{linkId}": [
      "delete",
      "patch",
    ],
    "/api/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}/pull-request-links/from-github": [
      "post",
    ],
    "/api/v1/workspaces/{id}/projects/{projectId}/completed-timer-sessions": ["get"],
    "/api/v1/workspaces/{id}/projects/{projectId}/completed-timer-sessions/{sessionId}/pull-request":
      ["delete", "post"],
    "/api/v1/workspaces/{id}/projects/{projectId}/completed-timer-sessions/{sessionId}/pull-request/{associationId}":
      ["get"],
    "/api/v1/workspaces/{id}/timer": ["get", "patch"],
    "/api/v1/workspaces/{id}/time-summary": ["get"],
  };

  it("is OpenAPI 3.1 with workspace and foundation routes", () => {
    expect(doc.openapi).toBe("3.1.0");
    const methods = Object.fromEntries(
      Object.entries(doc.paths).map(([path, operations]) => [path, Object.keys(operations).sort()]),
    );
    expect(methods).toEqual({
      "/api/v1/health": ["get"],
      "/api/v1/me": ["get"],
      "/api/v1/openapi.json": ["get"],
      "/api/v1/ready": ["get"],
      "/api/v1/workspaces": ["get", "post"],
      "/api/v1/workspaces/{id}": ["get"],
      "/api/v1/workspaces/{id}/members": ["delete", "get", "patch"],
      "/api/v1/workspaces/{id}/members/self": ["delete"],
      "/api/v1/workspaces/{id}/work-status": ["get", "patch"],
      "/api/v1/workspaces/{id}/work-status/shared": ["get"],
      "/api/v1/workspaces/{id}/presence": ["get", "patch", "post"],
      "/api/v1/workspaces/{id}/presence/online": ["get"],
      "/api/v1/workspaces/{id}/invitations": ["delete", "get", "post"],
      "/api/v1/workspaces/{id}/clients": ["get", "post"],
      "/api/v1/workspaces/{id}/clients/{clientId}": ["patch"],
      "/api/v1/account/email-verification": ["post"],
      "/api/v1/account/onboarding": ["patch"],
      "/api/v1/feedback": ["post"],
      "/api/v1/admin/feedback": ["get"],
      "/api/v1/admin/feedback/{feedbackId}": ["get", "patch"],
      "/api/v1/admin/users": ["get"],
      "/api/v1/admin/users/{userId}/grants": ["get", "post"],
      "/api/v1/admin/users/{userId}/grants/{grantId}": ["delete"],
      "/api/v1/team-invitations": ["get", "post"],
      "/api/v1/account/export.zip": ["get"],
      "/api/v1/workspaces/{id}/export.zip": ["get"],
      "/api/v1/workspaces/{id}/timesheet.csv": ["get"],
      "/api/v1/workspaces/{id}/development-cost-report": ["get"],
      [teamAssignmentPath]: ["patch"],
      [teamStatusPath]: ["patch"],
      ...personalWorkspacePaths,
    });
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

  it("publishes a strict feedback update body with at least one field", () => {
    const operation = doc.paths["/api/v1/admin/feedback/{feedbackId}"].patch;
    expect(operation.requestBody.content["application/json"].schema).toEqual({
      $ref: "#/components/schemas/UpdateFeedbackInput",
    });
    const schema = doc.components.schemas.UpdateFeedbackInput!;
    expect(schema).toMatchObject({ minProperties: 1, additionalProperties: false });
    expect(operation.parameters).toContainEqual(
      expect.objectContaining({ name: "X-Feedback-Updated-At", in: "header", required: true }),
    );
    const validate = new Ajv2020().compile(schema);
    for (const [body, valid] of [
      [{}, false],
      [{ extra: true }, false],
      [{ status: "CLOSED" }, true],
      [{ adminNote: null }, true],
      [{ adminNote: "" }, false],
      [{ adminNote: " \t\n\u00a0" }, false],
      [{ adminNote: "a\0b" }, false],
      [{ adminNote: " " + "a".repeat(1000) }, false],
      [{ adminNote: "a".repeat(1000) }, true],
      [{ adminNote: "😀".repeat(1000) }, true],
      [{ adminNote: "😀".repeat(1001) }, false],
    ] as const) {
      expect(validate(body)).toBe(valid);
      expect(UpdateFeedbackInput.safeParse(body).success).toBe(valid);
    }
  });

  it("publishes the feedback retry ID and the same response schema for a retry", () => {
    const operation = doc.paths["/api/v1/feedback"].post;
    expect(doc.components.schemas.CreateFeedbackInput).toMatchObject({
      properties: { submissionId: { type: "string", format: "uuid" } },
    });
    expect(operation.responses["200"].content).toEqual(operation.responses["201"].content);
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
    Object.entries(doc.paths).flatMap(([path, ops]) =>
      Object.values(ops as Record<string, Operation>).map((op) => [path, op] as const),
    );

  it("limits each bearer token to its own operations", () => {
    expect(doc.components.securitySchemes).toEqual({
      sessionCookie: expect.objectContaining({
        type: "apiKey",
        in: "cookie",
        name: "better-auth.session_token",
      }),
      terminalBearer: expect.objectContaining({ type: "http", scheme: "bearer" }),
      taskReadBearer: expect.objectContaining({ type: "http", scheme: "bearer" }),
    });
    const authenticated = [
      "/api/v1/me",
      "/api/v1/workspaces",
      "/api/v1/workspaces/{id}",
      "/api/v1/workspaces/{id}/members",
      "/api/v1/workspaces/{id}/members/self",
      "/api/v1/workspaces/{id}/work-status",
      "/api/v1/workspaces/{id}/work-status/shared",
      "/api/v1/workspaces/{id}/presence",
      "/api/v1/workspaces/{id}/presence/online",
      "/api/v1/workspaces/{id}/invitations",
      "/api/v1/workspaces/{id}/clients",
      "/api/v1/workspaces/{id}/clients/{clientId}",
      "/api/v1/account/email-verification",
      "/api/v1/account/onboarding",
      "/api/v1/feedback",
      "/api/v1/admin/feedback",
      "/api/v1/admin/feedback/{feedbackId}",
      "/api/v1/admin/users",
      "/api/v1/admin/users/{userId}/grants",
      "/api/v1/admin/users/{userId}/grants/{grantId}",
      "/api/v1/team-invitations",
      "/api/v1/account/export.zip",
      "/api/v1/workspaces/{id}/export.zip",
      "/api/v1/workspaces/{id}/timesheet.csv",
      "/api/v1/workspaces/{id}/development-cost-report",
      teamAssignmentPath,
      teamStatusPath,
      ...Object.keys(personalWorkspacePaths),
    ];
    const taskReads = new Set<Operation>([
      doc.paths["/api/v1/workspaces/{id}/projects/{projectId}/tasks"].get,
      doc.paths["/api/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}"].get,
    ]);
    for (const [path, operation] of operations()) {
      if (path === "/api/v1/workspaces/{id}/timer") {
        expect(operation.security).toEqual([{ sessionCookie: [] }, { terminalBearer: [] }]);
      } else if (taskReads.has(operation)) {
        expect(operation.security).toEqual([{ sessionCookie: [] }, { taskReadBearer: [] }]);
      } else if (authenticated.includes(path)) {
        expect(operation.security).toEqual([{ sessionCookie: [] }]);
      } else {
        expect(operation.security).toBeUndefined();
      }
    }
  });

  it("encodes budget positivity and currency precision in the OpenAPI schema", () => {
    const { anyOf } = doc.components.schemas.UpdateProjectInput as {
      anyOf: { properties: Record<string, unknown> }[];
    };
    const { anyOf: budget } = anyOf.find(({ properties }) => properties.budget)!.properties
      .budget as {
      anyOf: {
        anyOf: { properties: { amount: { pattern: string }; currency: { enum: string[] } } }[];
      }[];
    };
    const variants = budget.find((variant) => variant.anyOf)!.anyOf;
    const whole = variants.find(({ properties }) =>
      properties.currency.enum.includes("JPY"),
    )!.properties;
    const decimal = variants.find(({ properties }) =>
      properties.currency.enum.includes("EUR"),
    )!.properties;
    expect(whole.currency.enum).toEqual(["JPY", "KRW"]);
    expect(decimal.currency.enum).toHaveLength(21);
    expect(decimal.currency.enum).not.toContain("KRW");
    expect(new RegExp(whole.amount.pattern).test("1")).toBe(true);
    expect(new RegExp(whole.amount.pattern).test("1.50")).toBe(false);
    expect(new RegExp(whole.amount.pattern).test("0")).toBe(false);
    expect(new RegExp(decimal.amount.pattern).test("0.01")).toBe(true);
    expect(new RegExp(decimal.amount.pattern).test("0.00")).toBe(false);
    expect(new RegExp(decimal.amount.pattern).test("1.001")).toBe(false);
  });

  it("has the x-request-id header and a 500 response on every operation", () => {
    for (const [, operation] of operations()) {
      expect(operation.responses).toHaveProperty("500");
      for (const response of Object.values(operation.responses)) {
        expect(response.headers).toHaveProperty("x-request-id");
      }
    }
  });

  it("documents strict team and project write bodies, the required origin, and conflicts", () => {
    const writes = [
      [doc.paths["/api/v1/workspaces"].post, "201", "CreateTeamWorkspaceInput"],
      [doc.paths["/api/v1/workspaces/{id}/projects"].post, "201", "CreateProjectInput"],
      [
        doc.paths["/api/v1/workspaces/{id}/projects/{projectId}"].patch,
        "200",
        "UpdateProjectInput",
      ],
      [
        doc.paths["/api/v1/workspaces/{id}/projects/{projectId}/rates"].post,
        "200",
        "SetProjectRateInput",
      ],
    ] as const;
    for (const [operation, status, schema] of writes) {
      expect(operation.requestBody).toMatchObject({
        required: true,
        description: "UTF-8 JSON, up to 4096 bytes.",
        content: { "application/json": { schema: { $ref: `#/components/schemas/${schema}` } } },
      });
      expect(operation.parameters).toContainEqual(
        expect.objectContaining({ name: "Origin", in: "header", required: true }),
      );
      expect(operation.responses).toHaveProperty(status);
      expect(operation.responses).toHaveProperty("409");
      expect(JSON.stringify(doc.components.schemas[schema])).toContain(
        '"additionalProperties":false',
      );
    }
    expect(doc.components.schemas.SetProjectRateInput).toMatchObject({
      properties: {
        amount: { type: "string" },
        currency: { enum: expect.arrayContaining(["EUR", "USD"]) },
      },
    });
  });

  it("documents the time entry write fields, byte limit, and overlap response", () => {
    const collection = doc.paths["/api/v1/workspaces/{id}/projects/{projectId}/time-entries"];
    const detail = doc.paths["/api/v1/workspaces/{id}/projects/{projectId}/time-entries/{entryId}"];
    const writes = [
      [collection.post, "201", "CreateTimeEntryInput", "creationKey"],
      [detail.patch, "200", "UpdateTimeEntryInput", "revision"],
    ] as const;
    for (const [operation, status, schema, writeField] of writes) {
      expect(operation.requestBody).toMatchObject({
        required: true,
        description: "UTF-8 JSON, up to 4096 bytes.",
        content: { "application/json": { schema: { $ref: `#/components/schemas/${schema}` } } },
      });
      expect(operation.parameters).toContainEqual(
        expect.objectContaining({ name: "Origin", in: "header", required: true }),
      );
      expect(operation.responses).toHaveProperty(status);
      expect(operation.responses["409"].description).toContain("detail code `overlap`");
      expect(doc.components.schemas[schema]).toMatchObject({
        additionalProperties: false,
        required: expect.arrayContaining([writeField, "startsAt", "endsAt"]),
      });
    }
    expect(detail.get.parameters).toContainEqual(
      expect.objectContaining({ name: "entryId", in: "path", required: true }),
    );
    expect(doc.components.schemas.TimeEntryItem).toMatchObject({
      properties: { durationSeconds: { type: "integer" } },
    });
  });

  it("documents both timer response shapes and requires a write origin for cookie requests", () => {
    const { get, patch } = doc.paths["/api/v1/workspaces/{id}/timer"];
    expect(get.responses["200"].content).toMatchObject({
      "application/json": {
        schema: {
          anyOf: [
            { $ref: "#/components/schemas/TimerEnvelope" },
            { $ref: "#/components/schemas/TeamTimerEnvelope" },
            { $ref: "#/components/schemas/TerminalTimerEnvelope" },
          ],
        },
      },
    });
    expect(patch.responses["200"].content).toMatchObject({
      "application/json": {
        schema: {
          anyOf: [
            { $ref: "#/components/schemas/TimerEnvelope" },
            { $ref: "#/components/schemas/TeamTimerEnvelope" },
            { $ref: "#/components/schemas/TerminalStartEnvelope" },
          ],
        },
      },
    });
    expect(patch.parameters).toContainEqual(
      expect.objectContaining({
        name: "Origin",
        in: "header",
        required: false,
        description: expect.stringMatching(/session|cookie/i),
      }),
    );
    expect(patch.requestBody).toMatchObject({
      content: {
        "application/json": { schema: { $ref: "#/components/schemas/UpdateTimerInput" } },
      },
    });
    expect(patch.responses).toHaveProperty("409");
  });

  it("documents the calendar date and both Time summary cursors", () => {
    const { get } = doc.paths["/api/v1/workspaces/{id}/time-summary"];
    expect(get.responses["200"].content).toMatchObject({
      "application/json": { schema: { $ref: "#/components/schemas/TimeSummaryEnvelope" } },
    });
    expect(
      get.parameters.filter(({ in: location }) => location === "query").map(({ name }) => name),
    ).toEqual(["date", "projectCursor", "entryCursor", "limit"]);
  });

  it("documents a CSV attachment and two required date parameters", () => {
    const { get } = doc.paths["/api/v1/workspaces/{id}/timesheet.csv"];
    expect(get.responses["200"]).toMatchObject({
      content: { "text/csv": { schema: { type: "string" } } },
      headers: {
        "Content-Disposition": { schema: { type: "string" } },
        "Cache-Control": { schema: { const: "no-store" } },
      },
    });
    expect(get.parameters.filter(({ in: location }) => location === "query")).toMatchObject([
      { name: "start", required: true, schema: { type: "string", format: "date" } },
      { name: "end", required: true, schema: { type: "string", format: "date" } },
    ]);
  });

  it("documents strict task write bodies, field limits, origin, and conflicts", () => {
    const writes = [
      [
        doc.paths["/api/v1/workspaces/{id}/projects/{projectId}/tasks"].post,
        "201",
        "CreateTaskInput",
      ],
      [
        doc.paths["/api/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}"].patch,
        "200",
        "UpdateTaskInput",
      ],
    ] as const;
    for (const [operation, status, schema] of writes) {
      expect(operation.requestBody).toMatchObject({
        required: true,
        description: "UTF-8 JSON, up to 65536 bytes.",
        content: { "application/json": { schema: { $ref: `#/components/schemas/${schema}` } } },
      });
      expect(operation.parameters).toContainEqual(
        expect.objectContaining({ name: "Origin", in: "header", required: true }),
      );
      expect(operation.responses).toHaveProperty(status);
      expect(operation.responses).toHaveProperty("409");
      expect(doc.components.schemas[schema]).toMatchObject({
        additionalProperties: false,
        properties: {
          title: { maxLength: 200 },
          description: {
            anyOf: expect.arrayContaining([expect.objectContaining({ maxLength: 4000 })]),
          },
        },
      });
    }
    expect(doc.components.schemas.UpdateTaskInput).toMatchObject({ minProperties: 2 });
  });

  it("requires a strict onboarding write body", () => {
    const { patch } = doc.paths["/api/v1/account/onboarding"];
    const [ref] = collectRefs(patch.requestBody);
    const name = ref!.split("/").at(-1)!;
    expect(doc.components.schemas[name]).toMatchObject({
      additionalProperties: false,
      properties: { hidden: { type: "boolean" } },
      required: ["hidden"],
    });
  });

  it("does not forbid unknown keys in response schemas", () => {
    const names = new Set(
      operations().flatMap(([, operation]) =>
        collectRefs(operation.responses).map((ref) => ref.split("/").at(-1)!),
      ),
    );
    for (const name of names) {
      const schema = doc.components.schemas[name];
      expect(schema, name).toBeDefined();
      expect(JSON.stringify(schema), name).not.toContain('"additionalProperties":false');
      for (const ref of collectRefs(schema)) names.add(ref.split("/").at(-1)!);
    }
  });

  it("can be serialized to JSON", () => {
    expect(() => JSON.parse(JSON.stringify(doc))).not.toThrow();
  });
});
