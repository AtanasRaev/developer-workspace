import { emptyWork } from "../setup/github-issues";
import {
  ERROR_MESSAGES,
  ERROR_STATUS,
  ErrorCode,
  CreateFeedbackInput,
  GitHubCiStatusQuery,
  GitHubCommitQuery,
  GitHubIssuePage,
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
      INVOICE_EXPORT_LIMIT: 400,
      DATA_EXPORT_LIMIT: 400,
      CLIENT_TOTALS_LIMIT: 400,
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

describe("GitHub commit query", () => {
  it.each(["main", "release/one", "50%", "a#b&c", "ветка", "-topic", "HEAD", "a@b", "abc1234"])(
    "accepts the branch %s",
    (branch) => {
      expect(GitHubCommitQuery.parse({ revision: "1", branch })).toEqual({
        revision: 1,
        page: 1,
        branch,
      });
    },
  );
  it.each([
    "",
    "a\nb",
    "\ud800",
    "a".repeat(1025),
    "a b",
    "main~1",
    "main^",
    "main:file",
    "main..topic",
    "main@{1}",
    "a?",
    "a*",
    "a[b",
    "a\\b",
    "refs/heads/main",
    "a".repeat(40),
    "A1".repeat(20),
  ])("refuses the branch %j", (branch) => {
    expect(GitHubCommitQuery.safeParse({ revision: "1", branch }).success).toBe(false);
  });
});

describe("GitHub CI status query", () => {
  const sha = (i: number) => i.toString(16).padStart(40, "a");
  const list = (length: number) => Array.from({ length }, (_, i) => sha(i));

  it("accepts 1 to 20 different commit IDs and keeps their order", () => {
    for (const ids of [list(1), list(20), [sha(2), sha(1)]])
      expect(GitHubCiStatusQuery.parse({ revision: "1", sha: ids.join(",") })).toEqual({
        revision: 1,
        sha: ids,
      });
  });

  it.each([
    ["no value", undefined],
    ["an empty value", ""],
    ["21 IDs", list(21).join(",")],
    ["the same ID twice", [sha(1), sha(2), sha(1)].join(",")],
    ["an upper case ID", sha(1).toUpperCase()],
    ["a short ID", sha(1).slice(1)],
    ["a long ID", sha(1) + "a"],
    ["another character", sha(1).slice(1) + "g"],
    ["a branch name", "main"],
    ["an empty entry", sha(1) + ","],
    ["a space", sha(1) + ", " + sha(2)],
  ])("refuses %s", (_, value) => {
    expect(GitHubCiStatusQuery.safeParse({ revision: "1", sha: value }).success).toBe(false);
  });

  it("requires the revision and refuses other parameters", () => {
    expect(GitHubCiStatusQuery.safeParse({ sha: sha(1) }).success).toBe(false);
    expect(GitHubCiStatusQuery.safeParse({ revision: "1", sha: sha(1), page: "1" }).success).toBe(
      false,
    );
  });
});

it("requires bounded labels and assignees with their counts for each GitHub issue", () => {
  const item = {
    number: 12,
    title: "Sample",
    author: null,
    createdAt: null,
    updatedAt: null,
    linkedWork: emptyWork,
    state: "open",
    url: "https://github.com/example/repo/issues/12",
    labels: Array(10).fill({ name: "Sample", color: null }),
    labelCount: 10,
    assignees: Array(10).fill({ login: "reader", type: "user" }),
    assigneeCount: 10,
  };
  const valid = (extra: object) =>
    GitHubIssuePage.safeParse({
      items: [{ ...item, ...extra }],
      filteredPullRequests: 0,
      hasNext: false,
      limitReached: false,
    }).success;
  expect(valid({})).toBe(true);
  for (const extra of [
    { labels: undefined },
    { labels: Array(11).fill(item.labels[0]) },
    { labelCount: undefined },
    { labelCount: -1 },
    { assignees: undefined },
    { assignees: Array(11).fill(item.assignees[0]) },
    { assignees: [{ login: "group", type: "team" }] },
    { assigneeCount: undefined },
    { assigneeCount: -1 },
  ])
    expect(valid(extra), JSON.stringify(extra)).toBe(false);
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
    const item = {
      state: "open",
      author: null,
      mergedAt: null,
      closedAt: null,
      headSha: null,
      createdAt: null,
      updatedAt: null,
      headBranch: null,
      baseBranch: null,
      isFork: null,
      linkedWork: emptyWork,
      labels: [],
      labelCount: 0,
      reviewers: [],
      reviewerCount: 0,
      review: null,
      number: 12,
      title: "<b>Plain text</b>",
      draft: true,
    };
    const parse = (url: string) =>
      GitHubPullRequestPage.safeParse({
        reviews: "unavailable",
        items: [{ ...item, url }],
        hasNext: false,
        limitReached: false,
      });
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
  it("requires the link revision only for tasks on pull requests", () => {
    const path = "properties.data.properties.items.items.properties.linkedWork.properties";
    for (const kind of ["PullRequest", "Issue", "Branch", "Commit"]) {
      const schema = doc.components.schemas[`GitHub${kind}PageEnvelope`];
      const task = `${path}.tasks.items`;
      if (kind === "PullRequest") {
        expect(schema).toHaveProperty(task + ".required", expect.arrayContaining(["revision"]));
        expect(schema).toHaveProperty(task + ".properties.revision.type", "integer");
      } else {
        expect(schema).not.toHaveProperty(task + ".properties.revision");
      }
      expect(schema).not.toHaveProperty(path + ".sessions.items.properties.revision");
    }
  });

  it("is OpenAPI 3.1", () => {
    expect(doc.openapi).toBe("3.1.0");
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

  it("describes feedback message length after trimming", () => {
    const validate = new Ajv2020({ strict: false, validateFormats: false }).compile(
      doc.components.schemas.CreateFeedbackInput!,
    );
    for (const [message, valid] of [
      ["  ", false],
      ["a\0b", false],
      ["x", true],
      ["😀".repeat(2001), false],
      [` ${"😀".repeat(2000)} `, true],
    ] as const) {
      const input = { category: "BUG", message };
      expect(validate(input)).toBe(valid);
      expect(CreateFeedbackInput.safeParse(input).success).toBe(valid);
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

  type Operation = { responses: Record<string, { headers?: Record<string, unknown> }> };
  const operations = () =>
    Object.entries(doc.paths).flatMap(([path, ops]) =>
      Object.values(ops as Record<string, Operation>).map((op) => [path, op] as const),
    );

  it("documents request IDs and redirects on browser failures", () => {
    for (const [path, operation] of operations()) {
      if (path === "/api/v1/github/callback" || path === "/api/v1/github/setup")
        expect(Object.keys(operation.responses)).toEqual(["303"]);
      else expect(operation.responses).toHaveProperty("500");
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
    for (const name of ["TimeEntryReadEnvelope", "TimeEntryCorrectionEnvelope"]) {
      expect(doc.components.schemas[name]).toMatchObject({
        properties: {
          data: {
            required: expect.arrayContaining(["sessionId"]),
            properties: { sessionId: { examples: ["00000000-0000-4000-8000-000000000001", null] } },
          },
        },
      });
    }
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
            { $ref: "#/components/schemas/TerminalControlEnvelope" },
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

it("requires both visibility flags and bounds the linked work arrays", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const link = { id, linkId: id, canRemove: true };
  const task = { ...link, title: "Task", archived: false, status: "TODO", revision: 0 };
  const session = { ...link, stoppedAt: "2026-03-04T00:00:00Z", gitContext: null };
  const schema = GitHubPullRequestPage.shape.items.element.shape.linkedWork;
  const valid = (count: number) =>
    schema.safeParse({
      ...emptyWork,
      tasks: Array(count).fill(task),
      sessions: Array(count).fill(session),
    }).success;
  expect(valid(5)).toBe(true);
  for (const extra of [
    { tasks: Array(6).fill(task) },
    { sessions: Array(6).fill(session) },
    { hasMoreTasks: undefined },
    { hasMoreSessions: undefined },
    { tasks: [{ ...task, canRemove: null }] },
    { tasks: [{ ...task, revision: undefined }] },
    { tasks: [{ ...task, revision: -1 }] },
    { tasks: [{ ...task, revision: 2147483648 }] },
    { sessions: [{ ...session, gitContext: { state: "named" } }] },
  ]) {
    expect(schema.safeParse({ ...emptyWork, ...extra }).success).toBe(false);
  }
});
