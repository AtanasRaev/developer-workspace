import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";
import { setE2ePlatformRole } from "./support/test-db";

test("the public beta notice has the nonce policy and accessible content", async ({ page }) => {
  const response = await page.goto("/beta");
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Beta notice" })).toBeVisible();
  expect(await scanAccessibility(page)).toEqual([]);
  await expectPageCsp(page, response);
});

test("a user sends feedback and a platform admin updates its status", async ({ browser, page }) => {
  await signUp(page, E2E_USERS.feedbackUser);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto("/app/settings?fixture=discard#discard");
  await expect(page.getByRole("link", { name: "Beta", exact: true })).toHaveAttribute(
    "href",
    "/beta",
  );
  await page.getByRole("button", { name: "Send feedback" }).click();
  const dialog = page.getByRole("dialog", { name: "Send feedback" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("checkbox")).toBeChecked();
  expect(await scanAccessibility(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Send feedback" })).toBeFocused();
  await page.getByRole("button", { name: "Send feedback" }).click();
  const message = "<strong>Feedback form fixture</strong>";
  await dialog.getByLabel("Category").selectOption("IDEA");
  await dialog.getByLabel("Message").fill(message);
  const post = page.waitForRequest(
    (request) => request.url().endsWith("/api/v1/feedback") && request.method() === "POST",
  );
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  const submission = await post;
  expect(submission.headers().referer).toBe(`${BASE_URL}/`);
  expect(submission.postDataJSON()).toEqual({
    category: "IDEA",
    message,
    pagePath: "/app/settings",
  });
  await expect(dialog.getByRole("status")).toHaveText("Feedback sent.");
  await dialog.getByRole("link", { name: "My feedback" }).click();
  await expect(page.getByRole("heading", { name: "My feedback" })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: message })).toContainText("NEW");
  expect(await scanAccessibility(page)).toEqual([]);

  await page.getByRole("button", { name: "Send feedback" }).click();
  await dialog.getByRole("checkbox").uncheck();
  await dialog.getByLabel("Message").fill("Feedback without a path");
  const noPath = page.waitForRequest(
    (request) => request.url().endsWith("/api/v1/feedback") && request.method() === "POST",
  );
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  expect((await noPath).postDataJSON()).toEqual({
    category: "BUG",
    message: "Feedback without a path",
  });
  await expect(dialog.getByRole("status")).toHaveText("Feedback sent.");

  const context = await browser.newContext({
    baseURL: BASE_URL,
    viewport: { width: 320, height: 680 },
  });
  try {
    const admin = await context.newPage();
    await signUp(admin, E2E_USERS.feedbackAdmin);
    await setE2ePlatformRole("ADMIN", E2E_USERS.feedbackAdmin.email);
    await admin.goto("/admin");
    await admin.getByRole("link", { name: "Feedback", exact: true }).click();
    await admin.getByLabel("Status").selectOption("NEW");
    await admin.getByLabel("Category").selectOption("IDEA");
    await admin.getByRole("button", { name: "Apply filters" }).click();
    await expect(admin.getByRole("listitem")).toHaveCount(1);
    expect(await scanAccessibility(admin)).toEqual([]);
    await expectNoHorizontalScroll(admin);
    const link = admin.getByRole("link", { name: message });
    const detailPath = (await link.getAttribute("href"))!;
    const detailResponse = await admin.goto(detailPath);
    await expectPageCsp(admin, detailResponse);
    await expect(admin.getByText(message, { exact: true })).toBeVisible();
    await expect(admin.getByText(E2E_USERS.feedbackUser.email, { exact: false })).toBeVisible();
    await expect(admin.getByText("/app/settings", { exact: true })).toBeVisible();
    expect(await scanAccessibility(admin)).toEqual([]);
    await expectNoHorizontalScroll(admin);
    await admin.getByLabel("Status").selectOption("TRIAGED");
    await admin.getByLabel("Admin note").fill("Check this in the next build.");
    await admin.getByRole("button", { name: "Save feedback" }).click();
    await expect(admin.getByRole("status")).toHaveText("Feedback updated.");
    await admin.reload();
    await expect(admin.getByLabel("Status")).toHaveValue("TRIAGED");
    await expect(admin.getByLabel("Admin note")).toHaveValue("Check this in the next build.");

    await page.goto("/app/settings/feedback");
    await expect(page.getByRole("listitem").filter({ hasText: message })).toContainText("TRIAGED");
    await expect(page.getByText("Check this in the next build.")).toHaveCount(0);
    for (const path of [
      "/admin/feedback",
      detailPath,
      "/api/v1/admin/feedback",
      `/api/v1${detailPath}`,
    ]) {
      const redirect = await page.request.get(`${path}/`, { maxRedirects: 0 });
      expect(redirect.status()).toBe(308);
      expect(redirect.headers().location).toBe(path);
      expect((await page.request.get(path)).status()).toBe(404);
    }
  } finally {
    await context.close();
  }
});
