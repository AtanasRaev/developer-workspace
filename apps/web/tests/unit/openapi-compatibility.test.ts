import { describe, expect, it } from "vitest";
import { findBreakingChanges, hasApprovalMarker } from "../../scripts/openapi-compatibility";

function baseDocument() {
  const schema = {
    type: "object",
    properties: { name: { type: "string" }, count: { type: "integer" } },
    required: ["name"],
  };
  const response = {
    description: "OK",
    content: { "application/json": { schema: { $ref: "#/components/schemas/Result" } } },
    headers: { "x-request-id": { schema: { type: "string" } } },
  };
  return {
    openapi: "3.1.0",
    paths: {
      "/resource": {
        post: {
          operationId: "createResource",
          security: [{ session: [] }],
          parameters: [{ name: "q", in: "query", required: false, schema: { type: "string" } }],
          requestBody: {
            required: true,
            "x-max-body-bytes": 4096,
            content: { "application/json": { schema: structuredClone(schema) } },
          },
          responses: { "200": response, "400": { description: "Invalid request" } },
        },
      },
    },
    components: {
      schemas: { Result: structuredClone(schema) },
      securitySchemes: { session: { type: "apiKey", in: "cookie", name: "session" } },
    },
  };
}

describe("OpenAPI compatibility", () => {
  it("allows new routes, optional input fields and new output fields", () => {
    const base = baseDocument();
    const candidate = structuredClone(base);
    Object.assign(candidate.paths, { "/other": candidate.paths["/resource"] });
    const operation = candidate.paths["/resource"].post;
    Object.assign(operation.requestBody.content["application/json"].schema.properties, {
      label: { type: "string" },
    });
    Object.assign(candidate.components.schemas.Result.properties, { label: { type: "string" } });
    candidate.components.schemas.Result.required.push("label");
    operation.responses["200"].description = "New description";
    expect(findBreakingChanges(base, candidate)).toEqual([]);
  });

  it.each([
    [
      "operation removed",
      (doc: ReturnType<typeof baseDocument>) => {
        Reflect.deleteProperty(doc.paths, "/resource");
      },
    ],
    [
      "authentication changed",
      (doc: ReturnType<typeof baseDocument>) => {
        doc.paths["/resource"].post.security = [];
      },
    ],
    [
      "parameter query:q removed",
      (doc: ReturnType<typeof baseDocument>) => {
        doc.paths["/resource"].post.parameters = [];
      },
    ],
    [
      "parameter query:q became required",
      (doc: ReturnType<typeof baseDocument>) => {
        doc.paths["/resource"].post.parameters[0]!.required = true;
      },
    ],
    [
      "request body limit decreased",
      (doc: ReturnType<typeof baseDocument>) => {
        doc.paths["/resource"].post.requestBody["x-max-body-bytes"] = 1024;
      },
    ],
    [
      "request property became required",
      (doc: ReturnType<typeof baseDocument>) => {
        doc.paths["/resource"].post.requestBody.content["application/json"].schema.required.push(
          "count",
        );
      },
    ],
    [
      "property removed",
      (doc: ReturnType<typeof baseDocument>) => {
        Reflect.deleteProperty(doc.components.schemas.Result.properties, "count");
      },
    ],
    [
      "type changed",
      (doc: ReturnType<typeof baseDocument>) => {
        doc.components.schemas.Result.properties.name.type = "integer";
      },
    ],
    [
      "response property became optional",
      (doc: ReturnType<typeof baseDocument>) => {
        doc.components.schemas.Result.required = [];
      },
    ],
    [
      "response removed",
      (doc: ReturnType<typeof baseDocument>) => {
        Reflect.deleteProperty(doc.paths["/resource"].post.responses, "400");
      },
    ],
    [
      "header x-request-id removed",
      (doc: ReturnType<typeof baseDocument>) => {
        Reflect.deleteProperty(
          doc.paths["/resource"].post.responses["200"].headers,
          "x-request-id",
        );
      },
    ],
    [
      "Security scheme session changed",
      (doc: ReturnType<typeof baseDocument>) => {
        doc.components.securitySchemes.session.name = "other";
      },
    ],
  ] as const)("detects %s", (message, mutate) => {
    const base = baseDocument();
    const candidate = structuredClone(base);
    mutate(candidate);
    expect(findBreakingChanges(base, candidate).join("\n")).toContain(message);
  });

  it("detects a change in parameter serialization", () => {
    const base = baseDocument();
    const candidate = structuredClone(base);
    Object.assign(candidate.paths["/resource"].post.parameters[0]!, { style: "pipeDelimited" });
    expect(findBreakingChanges(base, candidate)).toContainEqual(
      expect.stringContaining("query:q: style changed"),
    );
  });

  it("detects a new response alternative that existing clients cannot expect", () => {
    const base = baseDocument();
    const candidate = structuredClone(base);
    const schema = candidate.components.schemas.Result;
    Object.assign(schema, { anyOf: [structuredClone(schema), { type: "string" }] });
    expect(findBreakingChanges(base, candidate)).toContainEqual(
      expect.stringContaining("anyOf changed"),
    );
  });

  it("requires a new standalone marker with a reason", () => {
    const marker = "<!-- api-breaking-change-approved: Correct the published response. -->";
    expect(hasApprovalMarker(`+${marker}\n`)).toBe(true);
    expect(hasApprovalMarker(` ${marker}\n`)).toBe(false);
    expect(hasApprovalMarker(`-${marker}\n`)).toBe(false);
    expect(hasApprovalMarker(`+Text ${marker}\n`)).toBe(false);
    expect(hasApprovalMarker("+<!-- api-breaking-change-approved:  -->\n")).toBe(false);
  });
});
