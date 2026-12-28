import { execFileSync } from "node:child_process";
import { E2E_USERS } from "./support/env";
import { expect, signUp, test } from "./support/fixtures";
import { seedWorkspacePageTeams } from "./support/test-db";

test("downloads the personal and workspace ZIP files from settings", async ({ page }) => {
  await signUp(page, E2E_USERS.dataExport);

  async function checkDownload(scope: "personal" | "workspace", workspaceName?: string) {
    const pending = page.waitForEvent("download");
    await page.getByRole("link", { name: `Download ${scope} export` }).click();
    const download = await pending;
    expect(download.suggestedFilename()).toBe(`devws-${scope}-export.zip`);
    const path = await download.path();
    execFileSync("unzip", ["-tq", path]);
    const manifest = JSON.parse(
      execFileSync("unzip", ["-p", path, "manifest.json"], { encoding: "utf8" }),
    );
    expect(manifest).toMatchObject({
      schemaVersion: 1,
      scope,
      exportedAt: expect.stringMatching(/Z$/),
      appVersion: expect.any(String),
      counts: scope === "personal" ? { profile: 1, sessions: 1 } : { workspace: 1, members: 1 },
    });
    if (workspaceName) {
      const workspace = JSON.parse(
        execFileSync("unzip", ["-p", path, "workspace.json"], { encoding: "utf8" }),
      );
      expect(workspace).toMatchObject([{ name: workspaceName, type: "TEAM" }]);
    }
  }

  await page.getByRole("link", { name: "Account settings" }).click();
  await page.getByRole("link", { name: "Data and privacy", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Account settings" })).toBeVisible();
  await checkDownload("personal");
  await page.goto("/app");
  await page.getByRole("main").getByRole("link", { name: "Workspace settings" }).click();
  await expect(page.getByRole("heading", { name: "Workspace settings" })).toBeVisible();
  await checkDownload("workspace");

  await seedWorkspacePageTeams("dataExport", "Export Team");
  await page.goto("/app");
  const oldest = page
    .getByRole("list", { name: "Workspaces", exact: true })
    .getByRole("listitem")
    .filter({ has: page.getByText("Export Team 1", { exact: true }) });
  await expect(oldest).toHaveCount(0);
  await page.getByRole("link", { name: "Next workspace page" }).click();
  await oldest.getByRole("link", { name: "Workspace settings" }).click();
  await checkDownload("workspace", "Export Team 1");

  await page.getByRole("link", { name: "Account settings" }).click();
  await page.getByRole("link", { name: "Data and privacy", exact: true }).click();
  const selector = page.getByRole("list", { name: "Workspaces for export" });
  const team = selector.getByRole("link", { name: "Export Team 1", exact: true });
  await expect(team).toHaveCount(0);
  await page.getByRole("link", { name: "Next workspace page" }).click();
  await team.click();
  await checkDownload("workspace", "Export Team 1");
});
