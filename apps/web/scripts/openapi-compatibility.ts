import { createHash } from "node:crypto";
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
    findings.push(change(`${location}: schema changed`, before, after));
    return;
  }
  const old = object(before);
  const next = object(after);
  const oldProps = object(old.properties);
  const newProps = object(next.properties);
  const oldRequired = strings(old.required);
  const newRequired = strings(next.required);
  for (const [name, schema] of Object.entries(oldProps)) {
    if (!(name in newProps))
      findings.push(change(`${location}.${name}: property removed`, schema, undefined));
    else compareSchema(schema, newProps[name], direction, `${location}.${name}`, findings);
  }
  if (direction === "request") {
    for (const name of newRequired) {
      if (!oldRequired.includes(name))
        findings.push(
          change(
            `${location}.${name}: request property became required`,
            oldProps[name],
            newProps[name],
          ),
        );
    }
  } else {
    for (const name of oldRequired) {
      if (!newRequired.includes(name))
        findings.push(
          change(
            `${location}.${name}: response property became optional`,
            oldProps[name],
            newProps[name],
          ),
        );
    }
    if (
      old.additionalProperties === false &&
      Object.keys(newProps).some((name) => !(name in oldProps))
    ) {
      findings.push(
        change(`${location}: new field in a closed response object`, oldProps, newProps),
      );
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
    } else if (key === "anyOf" || key === "oneOf") {
      // A changed alternative can overlap another alternative or change the wire contract.
      findings.push(change(`${location}: ${key} alternatives changed`, old[key], next[key]));
    } else {
      // Constraints, defaults, format, type, and unknown schema keywords can change
      // the meaning of a value. Require explicit review of these changes.
      findings.push(change(`${location}: ${key} changed`, old[key], next[key]));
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
      findings.push(change(`${location}: ${key} changed`, before[key], after[key]));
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
    if (!(media in next))
      findings.push(change(`${location}: media type ${media} removed`, content, undefined));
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
    findings.push(change(`${location}: response or request content added`, before, after));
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
  if (before.operationId !== after.operationId)
    findings.push(
      change(`${location}: operationId changed`, before.operationId, after.operationId),
    );
  if (!same(before.security, after.security))
    findings.push(change(`${location}: authentication changed`, before.security, after.security));
  const oldParams = parameterMap(before.parameters);
  const newParams = parameterMap(after.parameters);
  for (const [name, param] of oldParams) {
    const next = newParams.get(name);
    if (!next) findings.push(change(`${location}: parameter ${name} removed`, param, undefined));
    else {
      if (!param.required && next.required)
        findings.push(change(`${location}: parameter ${name} became required`, param, next));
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
      findings.push(change(`${location}: required parameter ${name} added`, undefined, param));
  }
  const oldBody = object(before.requestBody);
  const newBody = object(after.requestBody);
  if (before.requestBody && !after.requestBody)
    findings.push(change(`${location}: request body removed`, oldBody, undefined));
  if (!oldBody.required && newBody.required)
    findings.push(change(`${location}: request body became required`, oldBody, newBody));
  if (
    typeof oldBody["x-max-body-bytes"] === "number" &&
    (typeof newBody["x-max-body-bytes"] !== "number" ||
      newBody["x-max-body-bytes"] < oldBody["x-max-body-bytes"])
  ) {
    findings.push(
      change(
        `${location}: request body limit decreased or was removed`,
        oldBody["x-max-body-bytes"],
        newBody["x-max-body-bytes"],
      ),
    );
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
  const oldResponses = object(before.responses);
  const newResponses = object(after.responses);
  for (const [status, response] of Object.entries(newResponses)) {
    if (/^2(?:[0-9]{2}|XX)$/.test(status) && !(status in oldResponses)) {
      findings.push(change(`${location} ${status}: success response added`, undefined, response));
    }
  }
  for (const [status, response] of Object.entries(oldResponses)) {
    const responseLocation = `${location} ${status}`;
    if (!(status in newResponses)) {
      findings.push(change(`${responseLocation}: response removed`, response, undefined));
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
      if (!(header in headers))
        findings.push(change(`${responseLocation}: header ${header} removed`, value, undefined));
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
  if (base.openapi !== candidate.openapi)
    findings.push(change("OpenAPI version changed", base.openapi, candidate.openapi));
  if (!same(base.security, candidate.security))
    findings.push(change("Global authentication changed", base.security, candidate.security));
  if (!same(base.servers, candidate.servers))
    findings.push(change("API servers changed", base.servers, candidate.servers));
  const previous = object(base.components);
  const next = object(candidate.components);
  for (const name of Object.keys(object(previous.schemas))) {
    if (!(name in object(next.schemas)))
      findings.push(
        change(
          `Component ${name} removed`,
          resolveSchema(object(previous.schemas)[name], base),
          undefined,
        ),
      );
  }
  for (const [name, scheme] of Object.entries(object(previous.securitySchemes))) {
    const stripDescription = (value: unknown) =>
      Object.fromEntries(Object.entries(object(value)).filter(([key]) => key !== "description"));
    if (!same(stripDescription(scheme), stripDescription(object(next.securitySchemes)[name])))
      findings.push(
        change(
          `Security scheme ${name} changed or was removed`,
          stripDescription(scheme),
          stripDescription(object(next.securitySchemes)[name]),
        ),
      );
  }
  const paths = object(candidate.paths);
  for (const [path, methods] of Object.entries(object(base.paths))) {
    for (const [method, operation] of Object.entries(object(methods))) {
      const location = `${method.toUpperCase()} ${path}`;
      const replacement = object(paths[path])[method];
      if (!replacement)
        findings.push(
          change(`${location}: operation removed`, resolveSchema(operation, base), undefined),
        );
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

/** Sort object keys before serializing the exact values of each affected contract element. */
function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => [key, normalize(item)]),
  );
}

function change(message: string, before: unknown, after: unknown): string {
  return `${message} (${JSON.stringify(normalize(before))} -> ${JSON.stringify(normalize(after))})`;
}

export function breakingChangesDigest(findings: string[]): string {
  return createHash("sha256")
    .update(JSON.stringify([...findings].sort()))
    .digest("hex");
}

/** A digest identifies an approval even when its line or reason changes. */
export function hasApprovalMarker(base: string, candidate: string, digest: string): boolean {
  const markers = (changelog: string) =>
    new Set(
      Array.from(
        changelog.matchAll(
          /^<!-- api-breaking-change-approved: sha256:([a-f0-9]{64}) \S[^\r\n]* -->\r?$/gm,
        ),
        (match) => match[1],
      ),
    );
  return !markers(base).has(digest) && markers(candidate).has(digest);
}
