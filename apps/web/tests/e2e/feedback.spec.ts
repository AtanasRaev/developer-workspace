import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";
import {
  countFeedbackStatusEvents,
  countFeedbackSubmissions,
  setE2ePlatformRole,
} from "./support/test-db";

test("the public beta notice has the nonce policy and accessible content", async ({ page }) => {
  const response = await page.goto("/beta");
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Beta notice" })).toBeVisible();
  expect(await scanAccessibility(page)).toEqual([]);
  await expectPageCsp(page, response);
});

test("Escape, Cancel and the client timeout abort a pending feedback request", async ({ page }) => {
  await signUp(page, E2E_USERS.feedbackPending);
  await page.goto("/app/settings");
  await page.clock.install();
  const open = page.getByRole("button", { name: "Send feedback" });
  const dialog = page.getByRole("dialog", { name: "Send feedback" });
  const message = dialog.getByLabel("Message");
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  const unknown =
    "Check My feedback before you send again. The server may have saved your message.";
  let firstSubmissionId: string | undefined;

  for (const action of ["Escape", "Cancel", "timeout"]) {
    let release!: () => void;
    const holdRequest = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      "**/api/v1/feedback",
      async (route) => {
        await holdRequest;
        await route.abort();
      },
      { times: 1 },
    );
    try {
      await open.click();
      if (action === "timeout") await message.clear();
      await message.fill("Pending feedback");
      const request = page.waitForRequest("**/api/v1/feedback");
      await dialog.getByRole("button", { name: "Send", exact: true }).click();
      const { submissionId } = (await request).postDataJSON();
      expect(submissionId).toEqual(expect.any(String));
      if (action === "Escape") firstSubmissionId = submissionId;
      if (action === "Cancel") expect(submissionId).toBe(firstSubmissionId);
      if (action === "timeout") expect(submissionId).not.toBe(firstSubmissionId);
      await expect(message).not.toBeEditable();
      await expect(dialog.getByLabel("Category")).toBeDisabled();
      await expect(dialog.getByRole("checkbox")).toBeDisabled();
      await expect(cancel).toBeEnabled();
      const aborted = page.waitForEvent("requestfailed", {
        predicate: (request) => request.url().endsWith("/api/v1/feedback"),
      });
      if (action === "Escape") await page.keyboard.press("Escape");
      if (action === "Cancel") await cancel.click();
      if (action === "timeout") await page.clock.fastForward(15_000);
      expect((await aborted).failure()?.errorText).toBe("net::ERR_ABORTED");
      if (action === "timeout") {
        await expect(dialog.getByRole("alert")).toHaveText(unknown);
        await expect(dialog.getByRole("alert")).toBeFocused();
        await expect(dialog.getByRole("link", { name: /My feedback/ })).toHaveAttribute(
          "href",
          "/app/settings/feedback",
        );
        await expect(message).toBeEditable();
        await expect(message).toHaveValue("Pending feedback");
        await cancel.click();
      }
      await expect(dialog).toBeHidden();
      await expect(open).toBeFocused();
      await expect(page.getByRole("alert").filter({ hasText: unknown })).toBeVisible();
    } finally {
      release();
    }
  }
});

test("dismissing a saved submission refreshes My feedback and a retry keeps one record", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.feedbackRetry);
  const myFeedback = "/app/settings/feedback";
  await page.goto(myFeedback);
  await expect(page.getByText("You have no feedback on this page.")).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "Send feedback" });
  const open = page.getByRole("button", { name: "Send feedback" });
  const draft = "Saved before the browser received a response";
  let markSaved!: (result: { status: number; submissionId: string }) => void;
  const serverSaved = new Promise<{ status: number; submissionId: string }>((resolve) => {
    markSaved = resolve;
  });
  let release!: () => void;
  const holdResponse = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/api/v1/feedback",
    async (route) => {
      const response = await route.fetch();
      markSaved({
        status: response.status(),
        submissionId: route.request().postDataJSON().submissionId,
      });
      await holdResponse;
      await route.abort();
    },
    { times: 1 },
  );
  try {
    await open.click();
    await dialog.getByLabel("Message").fill(draft);
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    const saved = await serverSaved;
    expect(saved.status).toBe(201);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
    await expect(page.getByRole("listitem").filter({ hasText: draft })).toHaveCount(1);

    const warning = page.getByRole("alert").filter({ hasText: "The server may have saved" });
    const freshTab = page.waitForEvent("popup");
    await warning.getByRole("link", { name: /My feedback/ }).click();
    const freshPage = await freshTab;
    try {
      await expect(freshPage).toHaveURL(myFeedback);
      await expect(freshPage.getByRole("listitem").filter({ hasText: draft })).toHaveCount(1);
    } finally {
      await freshPage.close();
    }

    await open.click();
    await expect(dialog.getByLabel("Message")).toHaveValue(draft);
    const replay = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/v1/feedback") && response.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    const response = await replay;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON().submissionId).toBe(saved.submissionId);
    await expect(dialog.getByRole("status")).toHaveText("Feedback sent.");
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("listitem").filter({ hasText: draft })).toHaveCount(1);
    expect(await countFeedbackSubmissions(E2E_USERS.feedbackRetry.email)).toBe(1);
  } finally {
    release();
  }
});

test("a user sees saved feedback and two admin tabs preserve its latest status", async ({
  browser,
  page,
}) => {
  await signUp(page, E2E_USERS.feedbackUser);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto("/app/settings/feedback?fixture=discard#discard");
  await expect(page.getByText("You have no feedback on this page.")).toBeVisible();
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
  const post = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/v1/feedback") && response.request().method() === "POST",
  );
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  const saved = await post;
  const submission = saved.request();
  expect(submission.headers().referer).toBe(`${BASE_URL}/`);
  expect(submission.postDataJSON()).toEqual({
    category: "IDEA",
    message,
    pagePath: "/app/settings/feedback",
    submissionId: expect.any(String),
  });
  await expect(dialog.getByRole("status")).toHaveText("Feedback sent.");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL("/app/settings/feedback?fixture=discard#discard");
  await expect(page.getByRole("listitem").filter({ hasText: message })).toContainText("NEW");
  expect(await scanAccessibility(page)).toEqual([]);

  const {
    data: { createdAt, id },
  } = await saved.json();
  const cursor = Buffer.from(`${createdAt}|${id}`).toString("base64url");
  await page.goto(`/app/settings/feedback?cursor=${cursor}`);
  await expect(page.getByRole("link", { name: "First page" })).toBeVisible();
  await expect(page.getByText("You have no feedback on this page.")).toBeVisible();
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
    submissionId: expect.any(String),
  });
  await expect(dialog.getByRole("status")).toHaveText("Feedback sent.");
  await dialog.getByRole("link", { name: "My feedback" }).click();
  await expect(page).toHaveURL("/app/settings/feedback");
  await expect(
    page.getByRole("listitem").filter({ hasText: "Feedback without a path" }),
  ).toBeVisible();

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
    await expect(admin.getByText("/app/settings/feedback", { exact: true })).toBeVisible();
    expect(await scanAccessibility(admin)).toEqual([]);
    await expectNoHorizontalScroll(admin);
    const secondTab = await context.newPage();
    await secondTab.goto(detailPath);
    await expect(secondTab.getByLabel("Status")).toHaveValue("NEW");
    const apiPath = `/api/v1${detailPath}`;
    const adminPatch = admin.waitForResponse(
      (response) => response.url().endsWith(apiPath) && response.request().method() === "PATCH",
    );
    await admin.getByLabel("Status").selectOption("CLOSED");
    await admin.getByRole("button", { name: "Save feedback" }).click();
    expect((await adminPatch).request().postDataJSON()).toEqual({ status: "CLOSED" });
    await expect(admin.getByRole("status")).toHaveText("Feedback updated.");

    await secondTab.getByLabel("Status").selectOption("TRIAGED");
    const stale = secondTab.waitForResponse(
      (response) => response.url().endsWith(apiPath) && response.request().method() === "PATCH",
    );
    await secondTab.getByRole("button", { name: "Save feedback" }).click();
    expect((await stale).status()).toBe(409);
    const conflict = secondTab.getByRole("main").getByRole("alert");
    await expect(conflict).toHaveText("This feedback was changed elsewhere. Reload the page.");
    await expect(conflict).toBeFocused();

    await secondTab.getByLabel("Status").selectOption("NEW");
    await secondTab.getByLabel("Admin note").fill("Stale note");
    const staleNote = secondTab.waitForResponse(
      (response) => response.url().endsWith(apiPath) && response.request().method() === "PATCH",
    );
    await secondTab.getByRole("button", { name: "Save feedback" }).click();
    const staleNoteResponse = await staleNote;
    expect(staleNoteResponse.request().postDataJSON()).toEqual({ adminNote: "Stale note" });
    expect(staleNoteResponse.status()).toBe(409);
    await expect(conflict).toBeFocused();
    await expect(secondTab.getByLabel("Admin note")).toHaveValue("Stale note");
    await secondTab.reload();
    await expect(secondTab.getByLabel("Status")).toHaveValue("CLOSED");
    for (const note of ["Check this in the next build.", "Checked in the next build."]) {
      const patch = secondTab.waitForResponse(
        (response) => response.url().endsWith(apiPath) && response.request().method() === "PATCH",
      );
      await secondTab.getByLabel("Admin note").fill(` ${note} `);
      await secondTab.getByRole("button", { name: "Save feedback" }).click();
      expect((await patch).request().postDataJSON()).toEqual({ adminNote: ` ${note} ` });
      await expect(secondTab.getByRole("status")).toHaveText("Feedback updated.");
      await expect(secondTab.getByLabel("Status")).toHaveValue("CLOSED");
      await expect(secondTab.getByLabel("Admin note")).toHaveValue(note);
    }

    await admin.reload();
    await expect(admin.getByLabel("Status")).toHaveValue("CLOSED");
    await expect(admin.getByLabel("Admin note")).toHaveValue("Checked in the next build.");
    expect(await countFeedbackStatusEvents(detailPath.split("/").at(-1)!)).toBe(1);

    await page.goto("/app/settings/feedback");
    await expect(page.getByRole("listitem").filter({ hasText: message })).toContainText("CLOSED");
    await expect(page.getByText("Checked in the next build.")).toHaveCount(0);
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
