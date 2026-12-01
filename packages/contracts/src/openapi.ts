import { z } from "zod";
import { ErrorCode, ErrorResponse, IssueDetail } from "./errors";
import {
  HealthResponse,
  ListWorkspacesQuery,
  MeResponse,
  Pagination,
  ReadyResponse,
  WorkspaceDetail,
  WorkspaceIdParams,
  WorkspaceListItem,
  WorkspaceRole,
  WorkspaceType,
  dataEnvelope,
  listEnvelope,
} from "./v1";

type JsonSchema = Record<string, unknown>;

const COMPONENT_PREFIX = "#/components/schemas/";

/** Schemas that the document shows as named components. */
const components = {
  ErrorCode,
  IssueDetail,
  ErrorResponse,
  Pagination,
  WorkspaceType,
  WorkspaceRole,
  WorkspaceListItem,
  WorkspaceDetail,
  MeResponse,
  HealthResponse,
  ReadyResponse,
  HealthEnvelope: dataEnvelope(HealthResponse),
  ReadyEnvelope: dataEnvelope(ReadyResponse),
  MeEnvelope: dataEnvelope(MeResponse),
  WorkspaceListEnvelope: listEnvelope(WorkspaceListItem),
  WorkspaceDetailEnvelope: dataEnvelope(WorkspaceDetail),
} as const;

type ComponentName = keyof typeof components;

function withoutKeys(schema: JsonSchema, keys: readonly string[]): JsonSchema {
  return Object.fromEntries(Object.entries(schema).filter(([key]) => !keys.includes(key)));
}

function buildComponentSchemas(): Record<string, JsonSchema> {
  const registry = z.registry<{ id: string }>();
  for (const [id, schema] of Object.entries(components)) {
    registry.add(schema, { id });
  }
  const result = z.toJSONSchema(registry, {
    target: "draft-2020-12",
    uri: (id) => `${COMPONENT_PREFIX}${id}`,
    // The components describe responses. A later version can add fields, so the document does
    // not forbid unknown keys. Runtime parsing does not change.
    override: (ctx) => {
      if (ctx.jsonSchema.additionalProperties === false) {
        delete ctx.jsonSchema.additionalProperties;
      }
    },
  });
  const schemas: Record<string, JsonSchema> = {};
  for (const [id, schema] of Object.entries(result.schemas)) {
    schemas[id] = withoutKeys(schema as JsonSchema, ["$schema", "$id"]);
  }
  return schemas;
}

function parameterSchema(schema: z.ZodType): JsonSchema {
  const json = z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" }) as JsonSchema;
  return withoutKeys(json, ["$schema"]);
}

const ref = (name: ComponentName) => ({ $ref: `${COMPONENT_PREFIX}${name}` });

const jsonContent = (name: ComponentName) => ({
  "application/json": { schema: ref(name) },
});

/** Each response of the API handler has this header. */
const RESPONSE_HEADERS = {
  "x-request-id": {
    description: "The request ID. It is also in `error.requestId` of an error response.",
    schema: { type: "string", format: "uuid" },
  },
};

const response = (description: string, content: Record<string, unknown>) => ({
  description,
  headers: RESPONSE_HEADERS,
  content,
});

const successResponse = (description: string, name: ComponentName) =>
  response(description, jsonContent(name));

const errorResponse = (description: string) => response(description, jsonContent("ErrorResponse"));

const INTERNAL_ERROR = {
  "500": errorResponse("Internal error. The body has no details."),
};

const AUTH_ERRORS = {
  "401": errorResponse("Authentication is missing, not valid or expired."),
  ...INTERNAL_ERROR,
};

const SESSION_COOKIE_SCHEME = "sessionCookie";

/** Operations that need a session. */
const SESSION_SECURITY = [{ [SESSION_COOKIE_SCHEME]: [] }];

const listQuery = ListWorkspacesQuery.shape;

/** Builds the OpenAPI 3.1 document of `/api/v1` from the shared contracts. */
export function buildOpenApiDocument() {
  return {
    openapi: "3.1.0",
    info: {
      title: "Developer Workspace API",
      version: "v1",
      description:
        "Each path supports only the operations in this document, and also `HEAD` and `OPTIONS`. Another method gives `405` with `error.code` `METHOD_NOT_ALLOWED` and the `Allow` header. A path that is not in this document gives `404` with `error.code` `NOT_FOUND`. Both responses use `ErrorResponse` and have the `x-request-id` header.",
    },
    paths: {
      "/api/v1/health": {
        get: {
          operationId: "getHealth",
          summary: "Liveness check. It does not use the database.",
          responses: {
            "200": successResponse("The process runs.", "HealthEnvelope"),
            ...INTERNAL_ERROR,
          },
        },
      },
      "/api/v1/ready": {
        get: {
          operationId: "getReady",
          summary: "Readiness check. It runs a bounded database query.",
          responses: {
            "200": successResponse("The database answers.", "ReadyEnvelope"),
            "503": errorResponse("A required service is not available."),
            ...INTERNAL_ERROR,
          },
        },
      },
      "/api/v1/me": {
        get: {
          operationId: "getMe",
          summary: "The signed-in user and the user preferences.",
          security: SESSION_SECURITY,
          responses: {
            "200": successResponse("The current user.", "MeEnvelope"),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/workspaces": {
        get: {
          operationId: "listWorkspaces",
          summary: "The workspaces of the signed-in user.",
          security: SESSION_SECURITY,
          parameters: [
            {
              name: "limit",
              in: "query",
              required: false,
              description: "Page size from 1 to 100. The default is 20.",
              schema: parameterSchema(listQuery.limit),
            },
            {
              name: "cursor",
              in: "query",
              required: false,
              description: "Opaque cursor from `pagination.nextCursor`.",
              schema: parameterSchema(listQuery.cursor),
            },
          ],
          responses: {
            "200": successResponse("One page of workspaces.", "WorkspaceListEnvelope"),
            "400": errorResponse("The query is not valid."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/workspaces/{id}": {
        get: {
          operationId: "getWorkspace",
          summary: "One workspace of which the signed-in user is a member.",
          security: SESSION_SECURITY,
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              schema: parameterSchema(WorkspaceIdParams.shape.id),
            },
          ],
          responses: {
            "200": successResponse("The workspace.", "WorkspaceDetailEnvelope"),
            "400": errorResponse("The workspace ID is not a UUID."),
            "404": errorResponse("The workspace does not exist or the user is not a member."),
            ...AUTH_ERRORS,
          },
        },
      },
      "/api/v1/openapi.json": {
        get: {
          operationId: "getOpenApiDocument",
          summary: "This document.",
          responses: {
            "200": response("The OpenAPI 3.1 document.", {
              "application/json": { schema: { type: "object" } },
            }),
            ...INTERNAL_ERROR,
          },
        },
      },
    },
    components: {
      schemas: buildComponentSchemas(),
      securitySchemes: {
        [SESSION_COOKIE_SCHEME]: {
          type: "apiKey",
          in: "cookie",
          name: "better-auth.session_token",
          description:
            "The Better Auth session cookie from `/api/auth/sign-in/email`. When `BETTER_AUTH_URL` uses HTTPS, the cookie name has the `__Secure-` prefix.",
        },
      },
    },
  };
}
