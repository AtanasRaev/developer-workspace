import type { Page, Request } from "@playwright/test";
import { expect } from "@playwright/test";

export async function menuItem(page: Page, name: "Send feedback" | "Sign out") {
  const button = page.getByRole("button", { name, exact: true });
  if (await button.isVisible()) return button;
  const menu = page.locator("#open-menu");
  if ((await menu.isVisible()) && !(await page.locator("aside").isVisible()))
    await menu.press("Enter");
  const summary = page.locator(
    name === "Sign out" ? ".sidebar-profile summary" : "#menu-get-started",
  );
  if (!(await button.isVisible())) await summary.press("Enter");
  await expect(button).toBeVisible();
  return button;
}
export async function workspaceSettings(page: Page) {
  const menu = page.locator("#open-menu");
  if ((await menu.isVisible()) && !(await page.locator("aside").isVisible()))
    await menu.press("Enter");
  await page.locator('summary[aria-label^="Switch workspace"]').press("Enter");
  return page.getByRole("link", { name: "Workspace settings" });
}

// The frame has its own refresh schedule. Only its exact workspace GET
// belongs outside the page's list of monitoring requests.
export function isFrameStatus(page: Page, request: Request) {
  const { origin, pathname } = new URL(page.url());
  const id = pathname.match(/^\/app\/workspaces\/([^/]+)\//)?.[1];
  return (
    id !== undefined &&
    request.method() === "GET" &&
    request.url() === origin + "/api/v1/connection-status?workspaceId=" + id
  );
}

export async function verifiedStatus(
  page: Page,
  repository: () => string | undefined,
  problem = false,
) {
  await page.route("**/api/v1/connection-status?*", (route) => {
    const name = repository();
    const workspaceId = new URL(route.request().url()).searchParams.get("workspaceId");
    const projectId = new URL(page.url()).pathname.split("/projects/")[1]?.split("/")[0];
    if (!projectId || !name) return route.fallback();
    const row = {
      workspaceId,
      projectId,
      repositoryName: name,
      state: problem ? "problem" : "works",
      reason: problem ? "permission_missing" : null,
    };
    return route.fulfill({
      json: {
        data: {
          github: { total: 1, unknown: 0, problems: Number(problem), connections: [row] },
          herdr: { total: 0, online: 0, devices: [] },
        },
      },
    });
  });
}
