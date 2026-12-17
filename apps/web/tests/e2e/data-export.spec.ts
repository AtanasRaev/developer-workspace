import { execFileSync } from "node:child_process";
import { E2E_USERS } from "./support/env";
import { expect, signUp, test } from "./support/fixtures";

test("downloads the personal and workspace ZIP files from settings", async ({ page }) => {
  await signUp(page, E2E_USERS.dataExport);

  async function checkDownload(scope: "personal" | "workspace") {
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
  }

  await page.getByRole("link", { name: "Account settings" }).click();
  await expect(page.getByRole("heading", { name: "Account settings" })).toBeVisible();
  await checkDownload("personal");
  await page.goto("/app");
  await page.getByRole("link", { name: "Workspace settings" }).click();
  await expect(page.getByRole("heading", { name: "Workspace settings" })).toBeVisible();
  await checkDownload("workspace");
});
