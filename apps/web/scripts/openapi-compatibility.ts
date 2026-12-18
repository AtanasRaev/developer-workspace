import { isDeepStrictEqual } from "node:util";

type JsonObject = Record<string, unknown>;
type Direction = "request" | "response";
const object = (value: unknown): JsonObject => (value ?? {}) as JsonObject;
const strings = (value: unknown): string[] => (value ?? []) as string[];
const annotations = new Set([
  "title",
  "description",
  "example",
  "examples",
  "deprecated",
  "$comment",
]);
const same = isDeepStrictEqual;

/** Resolve local schema references. An unsupported or cyclic reference stops the check. */
function resolveSchema(value: unknown, document: JsonObject, seen: string[] = []): unknown {
  if (Array.isArray(value)) return value.map((item) => resolveSchema(item, document, seen));
  if (value === null || typeof value !== "object") return value;
  const schema = object(value);
  if (typeof schema.$ref === "string") {
    const ref = schema.$ref;
    const prefix = "#/components/schemas/";
    if (!ref.startsWith(prefix) || seen.includes(ref) || Object.keys(schema).length !== 1) {
      throw new Error(`Unsupported schema reference: ${ref}`);
    }
    const target = object(object(document.components).schemas)[ref.slice(prefix.length)];
    if (target === undefined) throw new Error(`Missing schema: ${ref}`);
    return resolveSchema(target, document, [...seen, ref]);
  }
  return Object.fromEntries(
    Object.entries(schema).map(([key, item]) => [key, resolveSchema(item, document, seen)]),
  );
}

/** Conservative comparison of the JSON Schema subset used by the API document. */
function compareSchema(
  before: unknown,
  after: unknown,
  direction: Direction,
  location: string,
  findings: string[],
) {
  if (same(before, after)) return;
  if (!before || !after || typeof before !== "object" || typeof after !== "object") {
    findings.push(`${location}: schema changed`);
    return;
  }
  const old = object(before);
  const next = object(after);
  const oldProps = object(old.properties);
  const newProps = object(next.properties);
  const oldRequired = strings(old.required);
  const newRequired = strings(next.required);
  for (const [name, schema] of Object.entries(oldProps)) {
    if (!(name in newProps)) findings.push(`${location}.${name}: property removed`);
    else compareSchema(schema, newProps[name], direction, `${location}.${name}`, findings);
  }
  if (direction === "request") {
    for (const name of newRequired) {
      if (!oldRequired.includes(name))
        findings.push(`${location}.${name}: request property became required`);
    }
  } else {
    for (const name of oldRequired) {
      if (!newRequired.includes(name))
        findings.push(`${location}.${name}: response property became optional`);
    }
    if (
      old.additionalProperties === false &&
      Object.keys(newProps).some((name) => !(name in oldProps))
    ) {
      findings.push(`${location}: new field in a closed response object`);
    }
  }
  const keys = new Set([...Object.keys(old), ...Object.keys(next)]);
  for (const key of keys) {
    if (
      annotations.has(key) ||
      key === "properties" ||
      key === "required" ||
      same(old[key], next[key])
    )
      continue;
    if (key === "items" && old.items !== undefined && next.items !== undefined) {
      compareSchema(old.items, next.items, direction, `${location}[]`, findings);
    } else if (
      key === "enum" &&
      direction === "request" &&
      Array.isArray(old.enum) &&
      Array.isArray(next.enum) &&
      old.enum.every((value) =>
        (next.enum as unknown[]).some((candidate) => same(value, candidate)),
      )
    ) {
      continue;
    } else if (
      (key === "anyOf" || key === "oneOf") &&
      Array.isArray(old[key]) &&
      Array.isArray(next[key])
    ) {
      const previous = old[key] as unknown[];
      const candidates = next[key] as unknown[];
      const unmatched = [...candidates];
      const compatible = previous.every((variant) => {
        const index = unmatched.findIndex((candidate) => {
          const differences: string[] = [];
          compareSchema(variant, candidate, direction, location, differences);
          return differences.length === 0;
        });
        if (index === -1) return false;
        unmatched.splice(index, 1);
        return true;
      });
      if (
        !compatible ||
        (candidates.length !== previous.length && (direction === "response" || key === "oneOf"))
      ) {
        findings.push(`${location}: ${key} alternatives changed`);
      }
    } else {
      // Constraints, defaults, format, type, and unknown schema keywords can change
      // the meaning of a value. Require explicit review of these changes.
      findings.push(`${location}: ${key} changed`);
    }
  }
}

// A new serialization or transport option can change the wire contract even when
// the schema stays the same. Require review of options outside the known keys.
function compareOptions(
  before: JsonObject,
  after: JsonObject,
  knownKeys: string[],
  location: string,
  findings: string[],
) {
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!annotations.has(key) && !knownKeys.includes(key) && !same(before[key], after[key])) {
      findings.push(`${location}: ${key} changed`);
    }
  }
}

function compareContent(
  before: unknown,
  after: unknown,
  direction: Direction,
  location: string,
  findings: string[],
) {
  const next = object(after);
  for (const [media, content] of Object.entries(object(before))) {
    if (!(media in next)) findings.push(`${location}: media type ${media} removed`);
    else {
      const previousMedia = object(content);
      const nextMedia = object(next[media]);
      compareSchema(
        previousMedia.schema,
        nextMedia.schema,
        direction,
        `${location} ${media}`,
        findings,
      );
      compareOptions(previousMedia, nextMedia, ["schema"], `${location} ${media}`, findings);
    }
  }
  if (before === undefined && after !== undefined)
    findings.push(`${location}: response or request content added`);
}

function parameterMap(value: unknown) {
  return new Map(
    ((value ?? []) as JsonObject[]).map((param) => [`${param.in}:${param.name}`, param]),
  );
}

function compareOperation(
  before: JsonObject,
  after: JsonObject,
  location: string,
  findings: string[],
) {
  compareOptions(
    before,
    after,
    [
      "operationId",
      "security",
      "parameters",
      "requestBody",
      "responses",
      "summary",
      "tags",
      "externalDocs",
    ],
    location,
    findings,
  );
  if (before.operationId !== after.operationId) findings.push(`${location}: operationId changed`);
  if (!same(before.security, after.security)) findings.push(`${location}: authentication changed`);
  const oldParams = parameterMap(before.parameters);
  const newParams = parameterMap(after.parameters);
  for (const [name, param] of oldParams) {
    const next = newParams.get(name);
    if (!next) findings.push(`${location}: parameter ${name} removed`);
    else {
      if (!param.required && next.required)
        findings.push(`${location}: parameter ${name} became required`);
      compareSchema(param.schema, next.schema, "request", `${location} ${name}`, findings);
      compareOptions(
        param,
        next,
        ["name", "in", "required", "schema"],
        `${location} ${name}`,
        findings,
      );
    }
  }
  for (const [name, param] of newParams) {
    if (!oldParams.has(name) && param.required)
      findings.push(`${location}: required parameter ${name} added`);
  }
  const oldBody = object(before.requestBody);
  const newBody = object(after.requestBody);
  if (before.requestBody && !after.requestBody) findings.push(`${location}: request body removed`);
  if (!oldBody.required && newBody.required)
    findings.push(`${location}: request body became required`);
  if (
    typeof oldBody["x-max-body-bytes"] === "number" &&
    (typeof newBody["x-max-body-bytes"] !== "number" ||
      newBody["x-max-body-bytes"] < oldBody["x-max-body-bytes"])
  ) {
    findings.push(`${location}: request body limit decreased or was removed`);
  }
  if (before.requestBody) {
    compareContent(oldBody.content, newBody.content, "request", `${location} request`, findings);
    compareOptions(
      oldBody,
      newBody,
      ["required", "content", "x-max-body-bytes"],
      `${location} request`,
      findings,
    );
  }
  const newResponses = object(after.responses);
  for (const [status, response] of Object.entries(object(before.responses))) {
    const responseLocation = `${location} ${status}`;
    if (!(status in newResponses)) {
      findings.push(`${responseLocation}: response removed`);
      continue;
    }
    const oldResponse = object(response);
    const newResponse = object(newResponses[status]);
    compareOptions(oldResponse, newResponse, ["content", "headers"], responseLocation, findings);
    compareContent(
      oldResponse.content,
      newResponse.content,
      "response",
      responseLocation,
      findings,
    );
    for (const [header, value] of Object.entries(object(oldResponse.headers))) {
      const headers = object(newResponse.headers);
      if (!(header in headers)) findings.push(`${responseLocation}: header ${header} removed`);
      else {
        const previousHeader = object(value);
        const nextHeader = object(headers[header]);
        compareSchema(
          previousHeader.schema,
          nextHeader.schema,
          "response",
          `${responseLocation} header ${header}`,
          findings,
        );
        compareOptions(
          previousHeader,
          nextHeader,
          ["schema"],
          `${responseLocation} header ${header}`,
          findings,
        );
      }
    }
  }
}

export function findBreakingChanges(base: JsonObject, candidate: JsonObject): string[] {
  const findings: string[] = [];
  if (base.openapi !== candidate.openapi) findings.push("OpenAPI version changed");
  if (!same(base.security, candidate.security)) findings.push("Global authentication changed");
  if (!same(base.servers, candidate.servers)) findings.push("API servers changed");
  const previous = object(base.components);
  const next = object(candidate.components);
  for (const name of Object.keys(object(previous.schemas))) {
    if (!(name in object(next.schemas))) findings.push(`Component ${name} removed`);
  }
  for (const [name, scheme] of Object.entries(object(previous.securitySchemes))) {
    const stripDescription = (value: unknown) =>
      Object.fromEntries(Object.entries(object(value)).filter(([key]) => key !== "description"));
    if (!same(stripDescription(scheme), stripDescription(object(next.securitySchemes)[name])))
      findings.push(`Security scheme ${name} changed or was removed`);
  }
  const paths = object(candidate.paths);
  for (const [path, methods] of Object.entries(object(base.paths))) {
    for (const [method, operation] of Object.entries(object(methods))) {
      const location = `${method.toUpperCase()} ${path}`;
      const replacement = object(paths[path])[method];
      if (!replacement) findings.push(`${location}: operation removed`);
      else
        compareOperation(
          object(resolveSchema(operation, base)),
          object(resolveSchema(replacement, candidate)),
          location,
          findings,
        );
    }
  }
  return findings;
}

/** Only a marker added by this change can approve an exception. */
export function hasApprovalMarker(diff: string): boolean {
  return /^\+<!-- api-breaking-change-approved: \S[^\r\n]* -->\r?$/m.test(diff);
}
