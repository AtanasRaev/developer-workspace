import type { Locator, Page, Request } from "@playwright/test";
import { BASE_URL } from "./env";
import { expect } from "./fixtures";

export async function shortenPaste(
  page: Page,
  input: Locator,
  save: Locator,
  path: string,
  shorter: string,
) {
  const requests: string[] = [];
  function record(request: Request) {
    if (request.url().endsWith(path) || request.url().endsWith(path + "/details"))
      requests.push(request.method());
  }
  const pasted = "  " + "x".repeat(4159) + "🙂  ";
  await page.context().grantPermissions(["clipboard-write"], { origin: BASE_URL });
  await page.evaluate((value) => navigator.clipboard.writeText(value), pasted);
  await input.press("Control+a");
  await input.press("Control+v");
  page.on("request", record);
  await save.press("Enter");
  await expect(input).toHaveValue(pasted);
  await expect(input).toBeEditable();
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(input).toHaveAccessibleDescription(/200 characters.*4160/);
  await expect(input.locator("..").getByRole("alert")).toContainText("4160");
  expect(requests).toEqual([]);
  await input.fill(shorter);
  await expect(input).not.toHaveAttribute("aria-invalid", "true");
  await expect(input.locator("..").getByRole("alert")).toHaveCount(0);
  return (method: string) => {
    page.off("request", record);
    expect(requests.filter((m) => m !== "GET")).toEqual([method]);
  };
}
