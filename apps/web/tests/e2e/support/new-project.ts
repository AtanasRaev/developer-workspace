import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

export async function newProject(page: Page) {
  const launch = page.getByRole("button", { name: "New project", exact: true });
  await expect(launch).toBeEnabled();
  await launch.press("Enter");
}

export async function openCreatedProject(page: Page) {
  const status = page.getByRole("main").getByRole("status").filter({ hasText: "Project created." });
  await status.getByRole("link", { name: /^Open project / }).press("Enter");
}
