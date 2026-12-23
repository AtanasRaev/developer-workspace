import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ERROR_STATUS } from "@devws/contracts";
import { expect, it } from "vitest";
import {
  apiAuthorizationMatrix,
  machineAccess,
  publishedOperations,
  sessionAccess,
} from "../setup/authorization-matrix";
import { pageAuthorizationMatrix } from "../setup/page-authorization-matrix";

const operations = publishedOperations();

it("has one access rule for every published API operation", () => {
  expect(operations.map((operation) => operation.operationId).sort()).toEqual(
    Object.keys(apiAuthorizationMatrix).sort(),
  );
});

it.each(operations)("$method $path publishes the access rule's credential schemes", (operation) => {
  const rule = apiAuthorizationMatrix[operation.operationId]!;
  const security = [];
  if (rule.session !== "public" && rule.session !== "none") security.push({ sessionCookie: [] });
  if (rule.machine) security.push({ [machineAccess[rule.machine].scheme]: [] });
  expect(operation.security ?? []).toEqual(security);
  expect(operation.responses).toHaveProperty(
    String(typeof rule.anonymous === "number" ? rule.anonymous : ERROR_STATUS[rule.anonymous]),
  );
  for (const outcome of Object.values(sessionAccess[rule.session])) {
    if (typeof outcome === "number") expect(operation.responses).toHaveProperty(String(outcome));
    if (outcome === "pendingInvitation") expect(operation.responses).toHaveProperty("404");
    if (outcome === "selfAssignment") {
      expect(operation.responses).toHaveProperty("403");
      expect(operation.responses).toHaveProperty("409");
    }
    if (outcome === "assignedMember") expect(operation.responses).toHaveProperty("403");
  }
  if (rule.machine) {
    for (const outcome of Object.values(machineAccess[rule.machine].outcomes)) {
      if (typeof outcome === "number") expect(operation.responses).toHaveProperty(String(outcome));
      if (outcome === "startOnly") expect(operation.responses).toHaveProperty("403");
    }
  }
  if (security.some((scheme) => "sessionCookie" in scheme) && operation.method !== "GET") {
    expect(operation.responses).toHaveProperty("403");
  }
});

it("has one access rule for every app and admin page", () => {
  const root = fileURLToPath(new URL("../../src/app/", import.meta.url));
  const pages = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((name) => /^(?:\(app\)|admin)\//.test(name) && /\/page\.(?:ts|tsx|js|jsx)$/.test(name))
    .map((name) => name.replace(/\/page\.(?:ts|tsx|js|jsx)$/, ""));
  expect(pages.sort()).toEqual(Object.keys(pageAuthorizationMatrix).sort());
});
