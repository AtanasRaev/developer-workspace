import { describe, expect, it } from "vitest";
import { Ajv2020 } from "ajv/dist/2020";
import { z } from "zod";
import { UpdateTimerInput } from "@devws/contracts";
import {
  breakingChangesDigest,
  findBreakingChanges,
  hasApprovalMarker,
} from "../../scripts/openapi-compatibility";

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
      expect.stringContaining("anyOf alternatives changed"),
    );
  });

  it("requires review for a new success response on an existing operation", () => {
    const base = baseDocument();
    const candidate = structuredClone(base);
    Object.assign(candidate.paths["/resource"].post.responses, {
      "204": { description: "No content" },
    });
    expect(findBreakingChanges(base, candidate)).toContainEqual(
      expect.stringContaining("204: success response added"),
    );
  });

  it("allows additional documented error responses", () => {
    const base = baseDocument();
    const candidate = structuredClone(base);
    Object.assign(candidate.paths["/resource"].post.responses, {
      "409": { description: "Conflict" },
    });
    expect(findBreakingChanges(base, candidate)).toEqual([]);
  });

  it("requires review if the UpdateTimerInput alternatives overlap", () => {
    const base = baseDocument();
    const candidate = structuredClone(base);
    const timer = z.toJSONSchema(UpdateTimerInput, { io: "input" });
    const overlap = structuredClone(timer);
    const alternatives = overlap.oneOf as { properties: { action: { enum?: string[] } } }[];
    alternatives[1]!.properties.action.enum!.push("stop");
    const stop = {
      action: "stop",
      revision: 0,
      requestKey: "00000000-0000-4000-8000-000000000001",
    };
    const ajv = new Ajv2020({ strict: false, validateFormats: false });
    expect(ajv.compile(timer)(stop)).toBe(true);
    expect(ajv.compile(overlap)(stop)).toBe(false);
    Object.assign(base.paths["/resource"].post.requestBody.content["application/json"], {
      schema: timer,
    });
    Object.assign(candidate.paths["/resource"].post.requestBody.content["application/json"], {
      schema: overlap,
    });
    expect(findBreakingChanges(base, candidate)).toContainEqual(
      expect.stringContaining("oneOf alternatives changed"),
    );
  });

  it("binds a new standalone approval to the exact differences", () => {
    const base = baseDocument();
    const candidate = structuredClone(base);
    candidate.components.schemas.Result.properties.name.type = "integer";
    const findings = findBreakingChanges(base, candidate);
    const digest = breakingChangesDigest(findings);
    const marker = `<!-- api-breaking-change-approved: sha256:${digest} Correct the published response. -->`;
    const old = `## Old release\n${marker}\n`;
    expect(hasApprovalMarker("", marker, digest)).toBe(true);
    expect(hasApprovalMarker(old, `## New release\n${marker}\n${old}`, digest)).toBe(false);
    expect(hasApprovalMarker(old, `${marker}\n## Old release`, digest)).toBe(false);
    expect(hasApprovalMarker(old, marker.replace("Correct", "Update"), digest)).toBe(false);
    expect(hasApprovalMarker("", marker, "0".repeat(64))).toBe(false);
    expect(hasApprovalMarker("", `Text ${marker}`, digest)).toBe(false);
    expect(
      hasApprovalMarker("", `<!-- api-breaking-change-approved: sha256:${digest}  -->`, digest),
    ).toBe(false);
    expect(
      hasApprovalMarker("", "<!-- api-breaking-change-approved: Older exception. -->", digest),
    ).toBe(false);
    candidate.components.schemas.Result.properties.name.type = "boolean";
    expect(
      hasApprovalMarker("", marker, breakingChangesDigest(findBreakingChanges(base, candidate))),
    ).toBe(false);
    candidate.components.schemas.Result.properties.name.type = "integer";
    candidate.components.schemas.Result.properties.count.type = "string";
    const extra = findBreakingChanges(base, candidate);
    expect(hasApprovalMarker("", marker, breakingChangesDigest(extra))).toBe(false);
    expect(breakingChangesDigest(extra)).toBe(breakingChangesDigest([...extra].reverse()));
  });
});
