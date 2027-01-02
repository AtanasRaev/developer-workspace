import { menuItem } from "./frame";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, expectNoHorizontalScroll } from "./fixtures";

export const leaveWarning = "Anything that is not saved yet will be lost.";

export async function checkUnsavedSignOut(
  page: Page,
  input: Locator,
  narrow: boolean,
  info: TestInfo,
) {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const text = await input.inputValue();
  const dialogs: string[] = [];
  page.on("dialog", async (d) => {
    dialogs.push(d.type());
    await d.dismiss();
  });
  let requests = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/api/auth/sign-out")) requests++;
  });
  await button(narrow ? "Open menu" : "Collapse sidebar").click();
  const signOut = await menuItem(page, "Sign out");
  await signOut.click();
  const warning = page.getByText(leaveWarning, { exact: true });
  await expect(warning).toBeInViewport();
  const stay = button("Stay");
  const anyway = button("Sign out anyway");
  await expect(stay).toBeFocused();
  await expect(stay).toBeInViewport();
  await expect(anyway).toBeInViewport();
  await expectNoHorizontalScroll(page);
  await page.screenshot({
    path: info.outputPath(narrow ? "sign-out-menu.png" : "sign-out-collapsed.png"),
  });
  await page.keyboard.press("Tab");
  await expect(anyway).toBeFocused();
  await page.keyboard.press("Tab");
  if (narrow)
    await expect(
      page.getByRole("dialog", { name: "Navigation" }).getByRole("link").first(),
    ).toBeFocused();
  // Tab leaves the profile menu. The question stays available when it opens again.
  await menuItem(page, "Sign out");
  await expect(warning).toBeInViewport();
  await stay.click();
  await expect(signOut).toBeFocused();
  await expect(warning).toHaveCount(0);
  if (narrow) {
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  }
  await expect(input).toHaveValue(text);
  if (narrow) await button("Open menu").click();
  await (await menuItem(page, "Sign out")).press("Enter");
  await expect(anyway).toBeVisible();
  expect(requests).toBe(0);
  // Check the old document before the sign-in page can replace it.
  await page.evaluate(() => {
    window.addEventListener("beforeunload", () => {
      const cleared = !document.querySelector("aside, input, body script:not([src])");
      sessionStorage.setItem("workspace-cleared", String(cleared));
    });
  });
  await anyway.press("Enter");
  await expect(page).toHaveURL(/\/sign-in/);
  expect(requests).toBe(1);
  expect(dialogs).toEqual([]);
  expect(await page.evaluate(() => sessionStorage.getItem("workspace-cleared"))).toBe("true");
  await expect(input).toHaveCount(0);
  expect((await page.request.get("/api/v1/me")).status()).toBe(401);
}

export async function checkDraftSignOut(page: Page, narrow = false) {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  if (narrow) await button("Open menu").click();
  await (await menuItem(page, "Sign out")).click();
  await expect(page.getByText(leaveWarning, { exact: true })).toBeVisible();
  await expect(page.getByText("The change may already be saved.", { exact: true })).toHaveCount(0);
  await button("Stay").click();
  if (narrow) {
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  }
}
