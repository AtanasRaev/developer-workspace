import { randomUUID } from "node:crypto";
import type { Browser, Page } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./env";
import { expect, signUp } from "./fixtures";
import { seedTaskPages } from "./test-db";
const headers = { origin: BASE_URL },
  owner = E2E_USERS.teamPageOwner,
  member = E2E_USERS.teamPageMember;
export function paths(workspaceId: string, id: string) {
  const root = "/app/workspaces/" + workspaceId;
  const path = root + "/projects/" + id;
  const api = root.replace("/app/", "/api/v1/");
  return {
    id,
    workspaceId,
    root,
    path,
    api,
    project: api + "/projects/" + id,
    settings: path + "/settings",
  };
}
export async function personal(page: Page, name = "Coastal survey") {
  await signUp(page, owner);
  const workspace = (await (await page.request.get("/api/v1/workspaces")).json()).data.find(
    (row: { type: string }) => row.type === "PERSONAL",
  );
  const created = await page.request.post("/api/v1/workspaces/" + workspace.id + "/projects", {
    headers,
    data: { name, creationKey: randomUUID() },
  });
  expect(created.status()).toBe(201);
  return paths(workspace.id, (await created.json()).data.id);
}
export async function team(browser: Browser) {
  const guest = await browser.newPage({ baseURL: BASE_URL });
  await signUp(guest, member);
  const { workspaceId, id } = await seedTaskPages("teamPageMember");
  const result = paths(workspaceId, id);
  const userId = (await (await guest.request.get("/api/v1/me")).json()).data.user.id;
  const membershipVersion = (await (await guest.request.get(result.api + "/presence")).json()).data
    .membershipVersion;
  return { ...result, guest, target: { membershipVersion, userId } };
}
