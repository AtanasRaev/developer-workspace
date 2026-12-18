import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { ENABLED_AUTH_ROUTES } from "@/lib/auth";
import { webhookPath } from "../../../github-webhook/src/receiver";

const app = join(import.meta.dirname, "../../src/app");
const inventory = readFileSync(join(app, "../../../../docs/threat-model.md"), "utf8");
const methods = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const isWrite = (method: string) => methods.has(method);

const fallbackModule = "@/lib/api/fallback";
const fallbackFactories = new Set([
  "getOnlyRouteHandlers",
  "getRouteFallbackHandlers",
  "getExplicitRouteFallbackHandlers",
]);
const authFallbackFactories = new Set(["getAuthFallbackHandlers"]);
const authFallbackMethods = new Set(["OPTIONS", "PUT", "PATCH", "DELETE"]);

// Accept only a direct call to a named import. A wrapper or alias needs an inventory review.
function importedCall(
  source: ts.SourceFile,
  expression: ts.Expression | undefined,
  module: string,
  names: ReadonlySet<string>,
): ts.CallExpression | undefined {
  if (
    !expression ||
    !ts.isCallExpression(expression) ||
    !ts.isIdentifier(expression.expression) ||
    !names.has(expression.expression.text)
  ) {
    return;
  }
  return isNamedImport(source, expression.expression.text, module) ? expression : undefined;
}

function isNamedImport(source: ts.SourceFile, name: string, module: string) {
  return source.statements.some((statement) => {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== module
    ) {
      return false;
    }
    const bindings = statement.importClause?.namedBindings;
    return (
      bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.some((entry) => entry.name.text === name && !entry.propertyName)
    );
  });
}

function isNotFoundHandler(
  source: ts.SourceFile,
  expression: ts.Expression | undefined,
  route: string,
) {
  const call = importedCall(source, expression, fallbackModule, new Set(["notFoundHandler"]));
  if (call?.arguments.length === 1) return true;
  if (route !== "/api/v1/[[...path]]" || call?.arguments.length !== 2) return false;
  const guard = call.arguments[1]!;
  return (
    ts.isIdentifier(guard) &&
    guard.text === "checkUnknownPlatformRoute" &&
    isNamedImport(source, guard.text, "@/modules/plans/authorization")
  );
}

function originControl(config: ts.Expression | undefined, key: string): string {
  const unsupported = () => new Error(`Unsupported handler configuration for ${key}`);
  if (!config || !ts.isObjectLiteralExpression(config)) throw unsupported();
  const properties = new Map<string, ts.ObjectLiteralElementLike>();
  for (const property of config.properties) {
    if (
      !(
        ts.isPropertyAssignment(property) ||
        ts.isShorthandPropertyAssignment(property) ||
        ts.isMethodDeclaration(property)
      ) ||
      !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ||
      property.name.text === "__proto__" ||
      properties.has(property.name.text)
    ) {
      throw unsupported();
    }
    properties.set(property.name.text, property);
  }
  const exempt = properties.get("originExempt");
  if (exempt) {
    if (!ts.isPropertyAssignment(exempt) || exempt.initializer.kind !== ts.SyntaxKind.TrueKeyword)
      throw unsupported();
    return "Exempt";
  }
  const bearer = properties.get("authenticateBearer");
  if (bearer) {
    const auth = properties.get("auth");
    if (
      !ts.isPropertyAssignment(bearer) ||
      !ts.isIdentifier(bearer.initializer) ||
      !auth ||
      !ts.isPropertyAssignment(auth) ||
      auth.initializer.kind !== ts.SyntaxKind.TrueKeyword
    )
      throw unsupported();
    return "Exact Origin or bearer exemption";
  }
  return "Exact Origin";
}

function readRouteWrites(source: ts.SourceFile, route: string): Map<string, string> {
  const writes = new Map<string, string>();
  const unsupported = () => new Error(`Unsupported route export in ${route}`);
  for (const node of source.statements) {
    if (ts.isExportDeclaration(node) || ts.isExportAssignment(node)) throw unsupported();
    if (
      !ts.canHaveModifiers(node) ||
      !ts.getModifiers(node)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)
    ) {
      continue;
    }
    if (ts.isFunctionDeclaration(node) && node.name) {
      if (!isWrite(node.name.text)) continue;
      if (`${node.name.text} ${route}` !== "POST /api/auth/[...all]") throw unsupported();
      for (const [path, allowed] of Object.entries(ENABLED_AUTH_ROUTES)) {
        for (const method of allowed.filter(isWrite)) {
          writes.set(
            `${method} /api/auth${path}`,
            path === "/verify-email" ? "Better Auth and Exact Origin" : "Better Auth",
          );
        }
      }
      continue;
    }
    if (!ts.isVariableStatement(node) || (node.declarationList.flags & ts.NodeFlags.Const) === 0)
      throw unsupported();
    for (const { name, initializer } of node.declarationList.declarations) {
      if (!ts.isIdentifier(name)) {
        if (
          !ts.isObjectBindingPattern(name) ||
          !name.elements.every(
            (element) =>
              ts.isIdentifier(element.name) &&
              !element.propertyName &&
              !element.initializer &&
              !element.dotDotDotToken,
          )
        ) {
          throw unsupported();
        }
        if (importedCall(source, initializer, fallbackModule, fallbackFactories)) continue;
        if (
          route !== "/api/auth/[...all]" ||
          !name.elements.every((element) =>
            authFallbackMethods.has(element.name.getText(source)),
          ) ||
          importedCall(
            source,
            initializer,
            "@/modules/identity/auth-fallback",
            authFallbackFactories,
          )?.arguments.length !== 0
        ) {
          throw unsupported();
        }
        continue;
      }
      if (!isWrite(name.text)) continue;
      if (
        ["/api/[[...path]]", "/api/v1/[[...path]]"].includes(route) &&
        initializer &&
        ts.isIdentifier(initializer) &&
        source.statements.some(
          (statement) =>
            ts.isVariableStatement(statement) &&
            (statement.declarationList.flags & ts.NodeFlags.Const) !== 0 &&
            statement.declarationList.declarations.some(
              (declaration) =>
                ts.isIdentifier(declaration.name) &&
                declaration.name.text === initializer.text &&
                isNotFoundHandler(source, declaration.initializer, route),
            ),
        )
      ) {
        continue;
      }
      const key = `${name.text} ${route}`;
      const call = importedCall(source, initializer, "@/lib/api/handler", new Set(["apiHandler"]));
      if (!call) throw unsupported();
      writes.set(key, originControl(call.arguments[0], key));
    }
  }
  return writes;
}

function discoverWrites(): Map<string, string> {
  const writes = new Map<string, string>();
  for (const entry of readdirSync(app, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/^route\.(?:[cm]?[jt]sx?)$/.test(entry.name)) continue;
    const filename = join(entry.parentPath, entry.name);
    const route = "/" + relative(app, entry.parentPath).replace(/\([^)]+\)\/?/g, "");
    const source = ts.createSourceFile(
      filename,
      readFileSync(filename, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    for (const [key, control] of readRouteWrites(source, route)) writes.set(key, control);
  }
  return writes;
}

it.each([
  ["array binding", "export const [POST] = [write];", "Unsupported route export"],
  [
    "nested object binding",
    "export const { nested: { POST } } = { nested: { POST: write } };",
    "Unsupported route export",
  ],
  ["renamed export", "export { write as POST };", "Unsupported route export"],
  [
    "mutable handler",
    "export let POST = apiHandler({}); POST = write;",
    "Unsupported route export",
  ],
  [
    "prototype assignment",
    "export const POST = apiHandler({ __proto__: config });",
    "Unsupported handler configuration",
  ],
  ["spread", "export const POST = apiHandler({ ...config });", "Unsupported handler configuration"],
  [
    "bearer setup without authentication",
    "export const POST = apiHandler({ auth: false, authenticateBearer: write });",
    "Unsupported handler configuration",
  ],
  [
    "shorthand",
    "export const POST = apiHandler({ originExempt });",
    "Unsupported handler configuration",
  ],
])("rejects an unsupported %s in a route", (_form, code, error) => {
  const source = ts.createSourceFile(
    "route.ts",
    `import { apiHandler } from "@/lib/api/handler";
     const originExempt = true;
     const config = { originExempt };
     const write = apiHandler(config);
     ${code}`,
    ts.ScriptTarget.Latest,
    true,
  );
  expect(() => readRouteWrites(source, "/api/v1/fixture")).toThrow(error);
});

it.each([
  ["/api/auth/[...all]", "export const { POST } = getAuthFallbackHandlers();"],
  ["/api/auth/[...all]", "export const { PUT } = getAuthFallbackHandlers(config);"],
  ["/api/v1/fixture", "export const { PUT } = getAuthFallbackHandlers();"],
])("restricts the auth fallback factory in %s", (route, code) => {
  const source = ts.createSourceFile(
    "route.ts",
    `import { getAuthFallbackHandlers } from "@/modules/identity/auth-fallback"; ${code}`,
    ts.ScriptTarget.Latest,
    true,
  );
  expect(() => readRouteWrites(source, route)).toThrow("Unsupported route export");
});

it("lists every write handler with its origin control or documented exemption", () => {
  const documented = new Map(
    [
      ...inventory.matchAll(
        /^\| `((?:POST|PATCH|PUT|DELETE) \/api\/(?:v1|auth|stripe)\/[^\x60]+)`\s*\|[^|]*\| ([^|]+)\|/gm,
      ),
    ].map(([, route, origin]) => [route, origin?.trim()]),
  );
  expect(discoverWrites()).toEqual(documented);
});

it("documents the Origin exemptions for the separate GitHub receiver", () => {
  const receiverApi = join(import.meta.dirname, "../../../github-webhook/api");
  const endpoints = readdirSync(receiverApi, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name))
    .map(
      (entry) =>
        "/api/" + relative(receiverApi, join(entry.parentPath, entry.name)).replace(/\.[^.]+$/, ""),
    );
  const documented = [
    ...inventory.matchAll(/^\| `POST (\/[^\x60]+)` \(Vercel\)\s*\|[^|]*\| Exempt\./gm),
  ].map(([, route]) => route);
  expect(endpoints.sort()).toEqual(documented.sort());
  expect(inventory).toMatch(
    new RegExp(`\\| \`POST ${webhookPath}\` \\(local receiver\\)\\s*\\|[^|]*\\| Exempt\\.`),
  );
});
