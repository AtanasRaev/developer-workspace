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
    for (const node of source.statements) {
      if (ts.isExportDeclaration(node)) {
        expect(
          node.exportClause &&
            ts.isNamedExports(node.exportClause) &&
            node.exportClause.elements.every(({ name }) => !isWrite(name.text)),
          `Review the re-exported methods in ${route}.`,
        ).toBe(true);
      }
      if (!ts.canHaveModifiers(node)) continue;
      if (!ts.getModifiers(node)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword))
        continue;
      if (ts.isFunctionDeclaration(node) && node.name && isWrite(node.name.text)) {
        expect(`${node.name.text} ${route}`).toBe("POST /api/auth/[...all]");
        for (const [path, allowed] of Object.entries(ENABLED_AUTH_ROUTES)) {
          for (const method of allowed.filter(isWrite)) {
            writes.set(`${method} /api/auth${path}`, "Better Auth");
          }
        }
      }
      if (!ts.isVariableStatement(node)) continue;
      for (const { name, initializer } of node.declarationList.declarations) {
        const call = initializer && ts.isCallExpression(initializer) ? initializer : undefined;
        if (ts.isObjectBindingPattern(name)) {
          if (name.elements.some(({ name }) => ts.isIdentifier(name) && isWrite(name.text))) {
            expect(call?.expression.getText(), route).toMatch(
              /^(?:getOnlyRouteHandlers|getRouteFallbackHandlers|getExplicitRouteFallbackHandlers)$/,
            );
          }
          continue;
        }
        if (!ts.isIdentifier(name) || !isWrite(name.text)) continue;
        if (route === "/api/v1/[[...path]]") {
          expect(initializer?.getText()).toBe("handler");
          continue;
        }
        const key = `${name.text} ${route}`;
        expect(call?.expression.getText(), key).toBe("apiHandler");
        const config = call!.arguments[0];
        expect(config && ts.isObjectLiteralExpression(config), key).toBe(true);
        const properties = (config as ts.ObjectLiteralExpression).properties;
        const exempt = properties.some(
          (property) =>
            ts.isPropertyAssignment(property) && property.name.getText() === "originExempt",
        );
        const bearer = properties.some(
          (property) =>
            ts.isPropertyAssignment(property) && property.name.getText() === "authenticateBearer",
        );
        writes.set(
          key,
          exempt ? "Exempt" : bearer ? "Exact Origin or bearer exemption" : "Exact Origin",
        );
      }
    }
  }
  return writes;
}

it("lists every write handler with its origin control or documented exemption", () => {
  const documented = new Map(
    [
      ...inventory.matchAll(
        /^\| `((?:POST|PATCH|PUT|DELETE) \/api\/(?:v1|auth)\/[^\x60]+)`\s*\|[^|]*\| ([^|]+)\|/gm,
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
