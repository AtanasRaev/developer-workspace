import { E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { seedGitHubRepository } from "./support/test-db";

test.use({ viewport: { width: 320, height: 640 } });

test("disconnects a saved connection on an archived project with GitHub unconfigured", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.githubRepository);
  await page.getByRole("link", { name: "Projects", exact: true }).press("Enter");
  await page.getByLabel("Project name").fill("Synthetic GitHub project");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Synthetic GitHub project" })).toBeVisible();
  const projectPath = new URL(page.url()).pathname;
  const projectId = projectPath.split("/").at(-1)!;
  const pilot = page.getByRole("region", { name: "GitHub App repository" });
  await expect(pilot).toHaveCount(0);

  const manualLinks = page.getByRole("region", { name: "Repository links" });
  await manualLinks.getByLabel("GitHub URL").fill("https://github.com/Synthetic/Manual");
  await manualLinks.getByRole("button", { name: "Add link", exact: true }).press("Enter");
  await expect(manualLinks.getByRole("link")).toHaveAttribute(
    "href",
    "https://github.com/synthetic/manual",
  );
  await seedGitHubRepository(projectId);
  await expectPageCsp(page, await page.reload());
  await expect(pilot).toContainText("Synthetic/Repo");
  await expect(pilot.getByRole("link")).toHaveCount(0);
  await expect(pilot.getByRole("button", { name: "Check access" })).toHaveCount(0);

  await page.getByRole("button", { name: "Archive project" }).press("Enter");
  await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await pilot.getByRole("button", { name: "Disconnect" }).press("Enter");
  await expect(pilot).toHaveCount(0);
  await expect(manualLinks.getByRole("link")).toHaveAttribute(
    "href",
    "https://github.com/synthetic/manual",
  );
  await expectPageCsp(page, await page.reload());
  await expect(pilot).toHaveCount(0);
});
