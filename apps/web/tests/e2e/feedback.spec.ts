import { checkDraftSignOut } from "./support/unsaved-sign-out";
import { menuItem } from "./support/frame";
import { beforeReady } from "./support/before-ready";
import type { Page } from "@playwright/test";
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

test("Back and Sign out protect unsent feedback even after the dialog closes", async ({ page }) => {
  await signUp(page, E2E_USERS.feedbackDraft);
  await page.goto("/app/settings");
  await page.goto("/app/settings/feedback");
  await page.goBack();
  await expect(page).toHaveURL("/app/settings");
  const dialog = page.getByRole("dialog", { name: "Send feedback" });
  const message = dialog.getByLabel("Message");
  const draft = "Keep this message";
  await (await menuItem(page, "Send feedback")).click();
  await message.fill(draft);
  for (const closed of [false, true]) {
    if (closed) await page.keyboard.press("Escape");
    const back = () => page.evaluate(() => history.back());
    const attempts = closed
      ? [
          back,
          () => page.evaluate(() => history.forward()),
          () => page.evaluate(() => location.reload()),
          () => page.close({ runBeforeUnload: true }),
        ]
      : [back];
    for (const leave of attempts) {
      const question = page.waitForEvent("dialog", { timeout: 3000 }).then(async (prompt) => {
        await prompt.dismiss();
        expect(prompt.type()).toBe("beforeunload");
      });
      await Promise.all([question, leave()]);
      await expect(page).toHaveURL("/app/settings");
    }
    if (closed) {
      await checkDraftSignOut(page);
      await (await menuItem(page, "Send feedback")).click();
    }
    await expect(message).toHaveValue(draft);
  }
  await message.clear();
  await page.keyboard.press("Escape");
  const questions: string[] = [];
  page.on("dialog", async (prompt) => {
    questions.push(prompt.type());
    await prompt.accept();
  });
  await page.reload();
  expect(questions).toEqual([]);
  await (await menuItem(page, "Send feedback")).click();
  await message.fill(draft);
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("Feedback sent.");
  await dialog.getByRole("button", { name: "Close" }).click();
  await (await menuItem(page, "Sign out")).click();
  await expect(page).toHaveURL("/sign-in");
  expect(questions).toEqual([]);
});

test("Escape, Cancel and the client timeout abort a pending feedback request", async ({ page }) => {
  await signUp(page, E2E_USERS.feedbackPending);
  await page.goto("/app/settings");
  await page.clock.install();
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
      await (await menuItem(page, "Send feedback")).click();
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
      await expect(page.locator("#menu-get-started")).toBeFocused();
      await expect(page.getByRole("alert").filter({ hasText: unknown })).toBeVisible();
    } finally {
      release();
    }
  }
});

for (const { change, user } of [
  { change: "unchanged", user: E2E_USERS.feedbackRetry },
  { change: "message edited", user: E2E_USERS.feedbackTextEdit },
  { change: "category edited", user: E2E_USERS.feedbackCategoryEdit },
]) {
  test(`a saved feedback retry keeps one record (${change})`, async ({ page }) => {
    await signUp(page, user);
    const myFeedback = "/app/settings/feedback";
    await page.goto(myFeedback);
    await expect(page.getByText("You have no feedback on this page.")).toBeVisible();
    const dialog = page.getByRole("dialog", { name: "Send feedback" });
    const draft = "Saved before the browser received a response";
    const rawDraft = `  ${draft}  `;
    const message = dialog.getByLabel("Message");
    const category = dialog.getByLabel("Category");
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
      await (await menuItem(page, "Send feedback")).click();
      await message.fill(rawDraft);
      await category.selectOption("OTHER");
      await dialog.getByRole("button", { name: "Send", exact: true }).click();
      const saved = await serverSaved;
      expect(saved.status).toBe(201);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(page.locator("#menu-get-started")).toBeFocused();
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

      await (await menuItem(page, "Send feedback")).click();
      await expect(message).toHaveValue(rawDraft);
      await expect(category).toHaveValue("OTHER");
      const retriedMessage = change === "message edited" ? `${draft} with a correction` : rawDraft;
      const retriedCategory = change === "category edited" ? "BUG" : "OTHER";
      if (change === "message edited") await message.fill(retriedMessage);
      if (change === "category edited") await category.selectOption(retriedCategory);
      const replay = page.waitForResponse(
        (response) =>
          response.url().endsWith("/api/v1/feedback") && response.request().method() === "POST",
      );
      await dialog.getByRole("button", { name: "Send", exact: true }).click();
      const response = await replay;
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON()).toMatchObject({
        submissionId: saved.submissionId,
        message: retriedMessage,
        category: retriedCategory,
      });
      const { data: original } = await response.json();
      expect(original).toMatchObject({ message: draft, category: "OTHER" });
      expect(await countFeedbackSubmissions(user.email)).toBe(1);

      if (change !== "unchanged") {
        const status = dialog.getByRole("status");
        await expect(status).toHaveText(
          "The earlier version was already saved. This retry did not send your edits.",
        );
        await expect(status).toBeFocused();
        await expect(message).toHaveValue(retriedMessage);
        await expect(category).toHaveValue(retriedCategory);
        const feedbackTab = page.waitForEvent("popup");
        await dialog.getByRole("link", { name: /My feedback/ }).click();
        const feedbackPage = await feedbackTab;
        try {
          await expect(feedbackPage).toHaveURL(myFeedback);
          await expect(feedbackPage.getByRole("listitem").filter({ hasText: draft })).toHaveCount(
            1,
          );
        } finally {
          await feedbackPage.close();
        }
        const edited = page.waitForResponse(
          (response) =>
            response.url().endsWith("/api/v1/feedback") && response.request().method() === "POST",
        );
        await dialog.getByRole("button", { name: "Send edits as new feedback" }).click();
        const editedResponse = await edited;
        expect(editedResponse.status()).toBe(201);
        const request = editedResponse.request().postDataJSON();
        expect(request.submissionId).toEqual(expect.any(String));
        expect(request.submissionId).not.toBe(saved.submissionId);
        const { data: added } = await editedResponse.json();
        expect(added).toMatchObject({ message: retriedMessage.trim(), category: retriedCategory });
        expect(added.id).not.toBe(original.id);
      }
      await expect(dialog.getByRole("status")).toHaveText("Feedback sent.");
      await dialog.getByRole("button", { name: "Close" }).click();
      const expectedCount = change === "unchanged" ? 1 : 2;
      await expect(page.getByRole("listitem").filter({ hasText: draft })).toHaveCount(
        expectedCount,
      );
      expect(await countFeedbackSubmissions(user.email)).toBe(expectedCount);
      await (await menuItem(page, "Send feedback")).click();
      await expect(message).toHaveValue("");
      await expect(category).toHaveValue("BUG");
    } finally {
      release();
    }
  });
}

async function holdFeedbackResponse(page: Page) {
  let release!: (deliver: boolean) => void;
  const held = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  let markSaved!: (saved: { status: number; submissionId: string }) => void;
  const saved = new Promise<{ status: number; submissionId: string }>((resolve) => {
    markSaved = resolve;
  });
  await page.route(
    "**/api/v1/feedback",
    async (route) => {
      const response = await route.fetch();
      markSaved({
        status: response.status(),
        submissionId: route.request().postDataJSON().submissionId,
      });
      if (await held) {
        await route.fulfill({ response });
      } else {
        await route.abort();
      }
    },
    { times: 1 },
  );
  return { saved, release };
}

for (const { scenario, user } of [
  { scenario: "retry saved edits", user: E2E_USERS.feedbackRetryAfterTimeout },
  { scenario: "retry with more edits", user: E2E_USERS.feedbackEditAfterTimeout },
  { scenario: "clear and retype the message", user: E2E_USERS.feedbackClearAfterTimeout },
]) {
  test(`after a feedback timeout, ${scenario}`, async ({ page }) => {
    await signUp(page, user);
    await page.goto("/app/settings");
    await page.clock.install();
    const dialog = page.getByRole("dialog", { name: "Send feedback" });
    const message = dialog.getByLabel("Message");
    const category = dialog.getByLabel("Category");
    const cancel = dialog.getByRole("button", { name: "Cancel" });
    const status = dialog.getByRole("status");
    const alert = dialog.getByRole("alert");
    const send = dialog.getByRole("button", { name: "Send", exact: true });
    const sendEdits = dialog.getByRole("button", { name: "Send edits as new feedback" });
    const feedbackLink = dialog.getByRole("link", { name: /My feedback/ });
    const mismatch = "The earlier version was already saved. This retry did not send your edits.";
    const releases: Array<(deliver: boolean) => void> = [];

    try {
      const first = await holdFeedbackResponse(page);
      releases.push(first.release);
      await (await menuItem(page, "Send feedback")).click();
      await message.fill("First text");
      await category.selectOption("BUG");
      await send.click();
      const original = await first.saved;
      expect(original.status).toBe(201);
      await page.keyboard.press("Escape");
      await expect(page.locator("#menu-get-started")).toBeFocused();
      first.release(false);

      await (await menuItem(page, "Send feedback")).click();
      await expect(alert).toBeFocused();
      const savedEdit = "First text with correction";
      await message.fill(savedEdit);
      await category.selectOption("OTHER");
      await send.click();
      await expect(status).toHaveText(mismatch);
      await expect(status).toBeFocused();

      const second = await holdFeedbackResponse(page);
      releases.push(second.release);
      await sendEdits.click();
      const edited = await second.saved;
      expect(edited.status).toBe(201);
      expect(edited.submissionId).not.toBe(original.submissionId);
      await page.clock.fastForward(15_000);
      await expect(alert).toHaveText(/The server may have saved your message/);
      await expect(alert).toBeFocused();
      await expect(feedbackLink).toHaveCount(1);
      second.release(false);

      if (scenario === "clear and retype the message") {
        await cancel.click();
        await expect(page.locator("#menu-get-started")).toBeFocused();
        await (await menuItem(page, "Send feedback")).click();
        await expect(alert).toBeFocused();
        await message.focus();
        await page.keyboard.press("ControlOrMeta+A");
        await page.keyboard.press("Backspace");
        await expect(message).toHaveValue("");
        await expect(message).toBeFocused();
        await page.keyboard.type("New draft");
        await expect(message).toHaveValue("New draft");
        await expect(message).toBeFocused();
        await expect(alert).toBeVisible();
        const added = page.waitForResponse("**/api/v1/feedback");
        await send.click();
        const response = await added;
        expect(response.status()).toBe(201);
        expect(response.request().postDataJSON().submissionId).not.toBe(edited.submissionId);
        await expect(status).toHaveText("Feedback sent.");
        expect(await countFeedbackSubmissions(user.email)).toBe(3);
        return;
      }

      const moreEdits = scenario === "retry with more edits";
      const retryDraft = moreEdits ? `${savedEdit} and another correction` : savedEdit;
      if (moreEdits) await message.fill(retryDraft);
      const retry = await holdFeedbackResponse(page);
      releases.push(retry.release);
      await sendEdits.click();
      const replay = await retry.saved;
      expect(replay).toEqual({ status: 200, submissionId: edited.submissionId });
      await expect(dialog.getByRole("button", { name: "Sending…" })).toBeDisabled();
      await cancel.focus();
      await expect(status).toHaveCount(0);
      await expect(alert).toHaveCount(0);
      await expect(feedbackLink).toHaveCount(0);
      await expect(cancel).toBeFocused();
      retry.release(true);

      await expect(status).toHaveText(moreEdits ? mismatch : "Feedback sent.");
      await expect(status).toBeFocused();
      expect(await countFeedbackSubmissions(user.email)).toBe(2);
      if (moreEdits) {
        await expect(message).toHaveValue(retryDraft);
        await expect(category).toHaveValue("OTHER");
        await expect(feedbackLink).toHaveCount(1);
        const added = page.waitForResponse("**/api/v1/feedback");
        await sendEdits.click();
        const response = await added;
        expect(response.status()).toBe(201);
        expect(response.request().postDataJSON().submissionId).not.toBe(edited.submissionId);
        await expect(status).toHaveText("Feedback sent.");
        expect(await countFeedbackSubmissions(user.email)).toBe(3);
      }
    } finally {
      for (const release of releases) release(false);
    }
  });
}

test("feedback fields keep astral characters and block submission above their limits", async ({
  page,
}) => {
  const user = E2E_USERS.feedbackLength;
  await signUp(page, user);
  await page.goto("/app/settings");
  await (await menuItem(page, "Send feedback")).click();
  const dialog = page.getByRole("dialog", { name: "Send feedback" });
  const message = dialog.getByLabel("Message");
  const send = dialog.getByRole("button", { name: "Send", exact: true });
  const maxMessage = "🧭".repeat(2000);
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/v1/feedback")) {
      posts.push(request.postDataJSON().message);
    }
  });
  await message.focus();
  await page.keyboard.insertText(maxMessage);
  await expect(message).toHaveValue(maxMessage);
  await expect(send).toBeEnabled();
  await page.keyboard.insertText("🧭");
  await expect(message).toHaveValue(`${maxMessage}🧭`);
  const messageError = "Use no more than 2000 characters in the message.";
  await expect(dialog.locator('[aria-live="assertive"]')).toHaveText(messageError);
  await expect(message).toHaveAccessibleDescription(new RegExp(messageError));
  await expect(message).toHaveAttribute("aria-invalid", "true");
  await expect(send).toBeDisabled();
  await message.evaluate((element: HTMLTextAreaElement) => element.form!.requestSubmit());
  await message.press("Backspace");
  await expect(message).toHaveValue(maxMessage);
  await expect(dialog.locator('[aria-live="assertive"]')).toBeEmpty();
  const paddedMessage = `  ${maxMessage}  `;
  await message.fill(paddedMessage);
  await expect(send).toBeEnabled();
  await expect(dialog.locator('[aria-live="assertive"]')).toBeEmpty();
  const post = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/v1/feedback") && response.request().method() === "POST",
  );
  await send.click();
  const saved = await post;
  expect(saved.status()).toBe(201);
  expect(posts).toEqual([paddedMessage]);
  const { data: item } = await saved.json();
  expect(item.message).toBe(maxMessage);

  await setE2ePlatformRole("ADMIN", user.email);
  const detailPath = `/admin/feedback/${item.id}`;
  const note = page.getByLabel("Admin note");
  await beforeReady(page, detailPath, () => expect(note).toBeDisabled());
  await expect(note).toBeEnabled();
  const save = page.getByRole("button", { name: "Save feedback" });
  const maxNote = "🧭".repeat(1000);
  const patches: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PATCH" && request.url().endsWith(`/api/v1${detailPath}`)) {
      patches.push(request.postDataJSON().adminNote);
    }
  });
  await note.focus();
  await page.keyboard.insertText(maxNote);
  await expect(note).toHaveValue(maxNote);
  await expect(save).toBeEnabled();
  await page.keyboard.insertText("🧭");
  await expect(note).toHaveValue(`${maxNote}🧭`);
  const noteError = "Use no more than 1000 characters in the admin note.";
  const noteAlert = page.getByRole("main").locator('[aria-live="assertive"]');
  await expect(noteAlert).toHaveText(noteError);
  await expect(note).toHaveAccessibleDescription(noteError);
  await expect(note).toHaveAttribute("aria-invalid", "true");
  await expect(save).toBeDisabled();
  await note.evaluate((element: HTMLTextAreaElement) => element.form!.requestSubmit());
  await note.press("Backspace");
  await expect(note).toHaveValue(maxNote);
  await expect(noteAlert).toBeEmpty();
  const patch = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/v1${detailPath}`) && response.request().method() === "PATCH",
  );
  await save.click();
  const updated = await patch;
  expect(updated.status()).toBe(200);
  expect(patches).toEqual([maxNote]);
  await expect(page.getByRole("status")).toHaveText("Feedback updated.");
  await page.reload();
  await expect(note).toHaveValue(maxNote);
});

test("a user sees saved feedback and two admin tabs preserve its latest status", async ({
  browser,
  page,
}) => {
  await signUp(page, E2E_USERS.feedbackUser);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto("/app/settings/feedback?fixture=discard#discard");
  await expect(page.getByText("You have no feedback on this page.")).toBeVisible();
  await page.locator("#open-menu").press("Enter");
  await expect(page.getByRole("link", { name: "Beta", exact: true })).toHaveAttribute(
    "href",
    "/beta",
  );
  await (await menuItem(page, "Send feedback")).click();
  const dialog = page.getByRole("dialog", { name: "Send feedback" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("checkbox")).toBeChecked();
  expect(await scanAccessibility(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.locator("#open-menu")).toBeFocused();
  await (await menuItem(page, "Send feedback")).click();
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
  // The refreshed list can appear before Next.js restores the page title.
  await expect.soft(page).toHaveTitle("My feedback · DevAxis");
  expect(await scanAccessibility(page)).toEqual([]);

  const {
    data: { createdAt, id },
  } = await saved.json();
  const cursor = Buffer.from(`${createdAt}|${id}`).toString("base64url");
  await page.goto(`/app/settings/feedback?cursor=${cursor}`);
  await expect(page.getByRole("link", { name: "First page" })).toBeVisible();
  await expect(page.getByText("You have no feedback on this page.")).toBeVisible();
  await (await menuItem(page, "Send feedback")).click();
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
    await expect(admin).toHaveTitle("Feedback · DevAxis");
    await admin.getByLabel("Status").selectOption("NEW");
    await admin.getByRole("main").getByLabel("Category").selectOption("IDEA");
    await admin.getByRole("button", { name: "Apply filters" }).click();
    await expect(admin.getByRole("listitem")).toHaveCount(1);
    expect(await scanAccessibility(admin)).toEqual([]);
    await expectNoHorizontalScroll(admin);
    const link = admin.getByRole("link", { name: message });
    const detailPath = (await link.getAttribute("href"))!;
    const detailResponse = await admin.goto(detailPath);
    await expectPageCsp(admin, detailResponse);
    await expect(admin).toHaveTitle("Feedback details · DevAxis");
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
