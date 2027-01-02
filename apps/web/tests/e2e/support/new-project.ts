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

export function projectTab(page: Page, name: string) {
  return page
    .getByRole("navigation", { name: "Project sections" })
    .getByRole("link", { name, exact: true });
}

export async function projectSettings(page: Page) {
  if (!new URL(page.url()).pathname.endsWith("/settings"))
    await projectTab(page, "Settings").press("Enter");
  await expect(projectTab(page, "Settings")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("button", { name: /^(Archive|Restore) project$/ })).toBeEnabled();
}

export async function changeProjectState(page: Page, restore = false) {
  await projectSettings(page);
  const name = restore ? "Restore project" : "Archive project";
  await page.getByRole("button", { name, exact: true }).press("Enter");
  const confirm = page.getByRole("dialog").getByRole("button", { name });
  await expect(confirm).toBeEnabled();
  await confirm.press("Enter");
}

// Wait for the new settings document before following a link in its heading.
export async function changeProjectStateAndWait(page: Page, restore = false) {
  await changeProjectState(page, restore);
  const name = restore ? "Archive project" : "Restore project";
  await expect(page.getByRole("button", { name, exact: true })).toBeEnabled();
}

export async function editProject(page: Page) {
  await projectSettings(page);
  await page.getByRole("button", { name: "Edit project" }).press("Enter");
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "Save changes" }),
  ).toBeEnabled();
}

export async function newProjectTask(page: Page) {
  const trigger = page.getByRole("button", { name: "New task", exact: true });
  await expect(trigger).toBeEnabled();
  await trigger.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("combobox", { name: "Project", exact: true })).toHaveValue(
    new URL(page.url()).searchParams.get("project")!,
  );
  return dialog;
}

export async function openCreatedTask(page: Page) {
  await expect(page.getByRole("status").filter({ hasText: "Task created." })).toBeFocused();
  await page.getByRole("link", { name: "Open task", exact: true }).press("Enter");
}
