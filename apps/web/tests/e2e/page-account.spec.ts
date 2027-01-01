import {
  checkFeedback,
  cleanAccounts,
  prepareAccounts,
  privatePages,
  watchDocument,
  expectCleared,
  expectNoDraft,
  exerciseDraft,
  type Accounts,
} from "./support/account-switch";
import { expect, test } from "./support/fixtures";

let data: Accounts;
test.beforeAll(async ({ browser }) => {
  data = await prepareAccounts(browser);
});
test.afterAll(cleanAccounts);

for (const reason of ["focus", "message", "restore", "sign out"] as const) {
  test("Private pages check access after " + reason, async ({ page, context }) => {
    test.setTimeout(300000);
    const other = await context.newPage();
    await other.goto("/beta");
    if (reason !== "message")
      await page.addInitScript(() => {
        Reflect.deleteProperty(window, "BroadcastChannel");
      });
    const dialogs: string[] = [];
    page.on("dialog", async (dialog) => {
      dialogs.push(dialog.type());
      await dialog.accept();
    });
    for (const path of privatePages(data)) {
      await test.step(path, async () => {
        await page.goto("about:blank");
        await context.addCookies(data.cookies);
        const ready = path.startsWith("/admin") ? null : page.waitForResponse("/api/v1/me");
        await page.goto(path);
        if (ready) expect((await ready).status()).toBe(200);
        await expect(page.locator("#page-account")).toHaveAttribute("data-user-id", data.owner);
        await exerciseDraft(page);
        if (reason === "sign out") {
          const opened = page.waitForResponse("/api/v1/me");
          await page.goto(path === "/app" ? "/app/settings" : "/app");
          expect((await opened).status()).toBe(200);
          await expect(page.locator("#page-account")).toHaveAttribute("data-user-id", data.owner);
          await context.clearCookies();
          for (const go of [() => page.goBack(), () => page.goForward(), () => page.reload()]) {
            await go();
            await expect(page.locator("#page-account")).toHaveCount(0);
            expect(await page.content()).not.toContain(data.name);
            await expectNoDraft(page);
          }
          return;
        }
        await watchDocument(page);
        await context.addCookies(data.memberCookies);
        const loaded = page.waitForEvent("load", { timeout: 15000 });
        if (reason === "message")
          await other.evaluate(() => {
            const channel = new BroadcastChannel("devaxis-session");
            channel.postMessage(null);
            channel.close();
          });
        else
          await page.evaluate((event) => {
            if (event === "restore") {
              window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
              window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
            } else window.dispatchEvent(new Event("focus"));
          }, reason);
        await loaded;
        await page.waitForLoadState("domcontentloaded");
        await expectCleared(page, data.owner);
        expect(page.url()).not.toMatch(/private-prefix|private-topic/);
        expect(dialogs).toEqual([]);
      });
    }
  });
}

test("A client navigation cannot mix accounts while the return check waits", async ({
  page,
  context,
}) => {
  await context.addCookies(data.cookies);
  await page.goto(data.task);
  const destination = page.getByRole("link", { name: "Back to tasks" });
  await expect(destination).toBeVisible();
  await expect(page.getByRole("button", { name: "Send feedback" })).toBeEnabled();
  await watchDocument(page);
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "/api/v1/me",
    async (route) => {
      await wait;
      await route.continue();
    },
    { times: 1 },
  );
  await context.addCookies(data.memberCookies);
  const check = page.waitForRequest("/api/v1/me");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await check;
  try {
    await expect(page.locator("#page-account")).toHaveAttribute("data-user-id", data.owner);
    const navigation = page.waitForRequest(
      (r) =>
        r.headers().rsc === "1" &&
        new URL(r.url()).pathname === "/app/tasks" &&
        !r.headers()["next-router-prefetch"],
    );
    await destination.click();
    expect((await navigation).headers()["x-expected-user-id"]).toBe(data.owner);
    await expect(page.locator("#page-account")).toHaveAttribute("data-user-id", data.member);
    await expectCleared(page, data.owner);
  } finally {
    release();
  }
});

test("One invisible account check covers a return with an open dialog", async ({
  page,
  context,
}) => {
  await context.addCookies(data.cookies);
  await page.clock.install();
  let requests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/me") requests++;
  });
  const initial = page.waitForResponse("/api/v1/me");
  await page.goto("/app/settings");
  await initial;
  await exerciseDraft(page);
  const message = page.getByRole("dialog").getByLabel("Message");
  const text = await message.inputValue();
  const announcements = await page.getByRole("alert").allTextContents();
  const origin = await page.evaluate(() => performance.timeOrigin);
  expect(requests).toBe(1);
  await page.clock.fastForward(60000);
  expect(requests).toBe(1);
  const checked = page.waitForResponse("/api/v1/me");
  await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await checked;
  await expect(message).toBeFocused();
  await expect(message).toHaveValue(text);
  expect(await page.getByRole("alert").allTextContents()).toEqual(announcements);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
  expect(requests).toBe(2);
});

for (const write of [true, false]) {
  test(
    "Account switch while waiting for a " + (write ? "write" : "read") + " with feedback open",
    async ({ page, context }) => {
      await context.addCookies(data.cookies);
      const ready = page.waitForResponse("/api/v1/me");
      await page.goto("/app/settings");
      await ready;
      await exerciseDraft(page);
      await watchDocument(page);
      const path = write ? "/api/v1/feedback" : "/api/v1/me";
      let finish!: () => void;
      const wait = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let status = 0;
      await page.route(
        path,
        async (route) => {
          const response = await route.fetch();
          status = response.status();
          await wait;
          await route.fulfill({ response }).catch(() => {});
        },
        { times: 1 },
      );
      if (write) await page.getByRole("button", { name: "Send", exact: true }).click();
      else await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      try {
        await expect.poll(() => status).toBe(write ? 201 : 200);
        await context.addCookies(data.memberCookies);
        const loaded = page.waitForEvent("load");
        await page.evaluate(() => {
          const channel = new BroadcastChannel("devaxis-session");
          channel.postMessage(null);
          channel.close();
        });
        await loaded;
        await expect(page.locator("#page-account")).toHaveAttribute("data-user-id", data.member);
        await expectCleared(page, data.owner);
      } finally {
        finish();
      }
      if (write) await checkFeedback(data.owner);
    },
  );
}

test("A refused time description waits for the account on every return", async ({
  page,
  context,
}) => {
  await context.addCookies(data.cookies);
  await page.goto(data.project + "/time-entries");
  const description = page.getByLabel("Description · Optional");
  const draft = "Private schedule draft";
  await expect(page.getByRole("button", { name: "Send feedback" })).toBeEnabled();
  await page.getByLabel("Start", { exact: true }).fill("2024-01-05 23:59:58");
  await page.getByLabel("End", { exact: true }).fill("2024-01-06 00:01");
  await description.fill(draft);
  await page.route("**/time-entries", (route) => route.fulfill({ status: 403 }), { times: 1 });
  await page.getByRole("button", { name: "Create time entry" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "You cannot make this change.",
  );
  await expect(description).toBeDisabled();
  await expect(description).toHaveValue(draft);
  for (const changed of [false, true]) {
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    await page.route(
      "/api/v1/me",
      async (route) => {
        await wait;
        await route.continue();
      },
      { times: 1 },
    );
    if (changed) {
      await page.route(
        "/api/v1/workspaces/*",
        async (route) => {
          await wait;
          await route.continue();
        },
        { times: 1 },
      );
      await watchDocument(page);
      await context.addCookies(data.memberCookies);
    }
    const check = page.waitForRequest("/api/v1/me");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await check;
    try {
      await expect(description).toHaveValue("");
    } finally {
      finish();
    }
    if (!changed) await expect(description).toHaveValue(draft);
  }
  await expect(page.getByRole("main")).toContainText("Page not found");
  await expectCleared(page, data.owner);
  expect(await page.content()).not.toContain(draft);
});

for (const failure of ["no answer", "offline", "server error"]) {
  test("A restored document protects the draft after " + failure, async ({ page, context }) => {
    await context.addCookies(data.cookies);
    const opened = page.waitForResponse("/api/v1/me");
    await page.goto("/app/settings");
    await opened;
    const field = page.getByLabel("Display name");
    await field.fill("Private draft on restore");
    const origin = await page.evaluate(() => performance.timeOrigin);
    if (failure === "offline") await context.setOffline(true);
    else
      await page.route(
        "/api/v1/me",
        async (route) => {
          if (failure === "server error") await route.fulfill({ status: 503 });
          // With no answer, the frame's own timeout must allow another attempt.
        },
        { times: 1 },
      );
    expect(
      await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        return document.body.hidden;
      }),
    ).toBe(true);
    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible({ timeout: 22000 });
    await expect(page.getByText("Could not check the account.")).toBeVisible();
    await expect(field).toBeHidden();
    await expect(page.getByRole("main")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(retry).toBeVisible();
    await context.setOffline(false);
    await retry.click();
    await expect(retry).toHaveCount(0);
    await expect(field).toBeVisible();
    await expect(field).toHaveValue("Private draft on restore");
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
  });
}

test("A signed-out restore clears the document before sign-in", async ({ page, context }) => {
  await context.addCookies(data.cookies);
  const opened = page.waitForResponse("/api/v1/me");
  await page.goto("/app/settings");
  await opened;
  await exerciseDraft(page);
  await watchDocument(page);
  await context.clearCookies();
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
  );
  await expect(page).toHaveURL(/\/sign-in/);
  await expectCleared(page, data.owner);
});

for (const mode of ["message", "cached", "server"]) {
  test("Back and Forward after another account signs in: " + mode, async ({ page, context }) => {
    const other = await context.newPage();
    await other.goto("/beta");
    if (mode !== "message")
      await page.addInitScript(() => {
        Reflect.deleteProperty(window, "BroadcastChannel");
      });
    await context.addCookies(data.cookies);
    const initial = page.waitForResponse("/api/v1/me");
    await page.goto("/app/settings/feedback");
    await initial;
    const previous = page.getByText("Show invoice totals", { exact: true });
    await expect(previous).toBeVisible();
    const origin = await page.evaluate(() => performance.timeOrigin);
    // Use the Next router to put both settings views in the same document.
    await page.evaluate(() => Reflect.get(window, "next").router.push("/app/settings"));
    const field = page.getByLabel("Display name");
    await expect(field).toBeVisible();
    if (mode === "server") {
      // Saving the profile refreshes the router and invalidates the feedback page.
      await field.fill("First profile");
      await page.getByRole("button", { name: "Save changes", exact: true }).click();
      await expect(page.locator(".sidebar-profile")).toContainText("First profile");
    }
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const privateText = "Private message from the second account";
    await watchDocument(page, privateText);
    const marker = page.locator("#page-account");
    const second = page.getByText(privateText, { exact: true });
    await context.addCookies(data.memberCookies);
    if (mode === "message") {
      await other.evaluate(() => {
        const channel = new BroadcastChannel("devaxis-session");
        channel.postMessage(null);
        channel.close();
      });
      await expect(marker).toHaveAttribute("data-user-id", data.member);
      await expectCleared(page, data.owner);
      await page.goBack();
      await expect(second).toBeVisible();
      await expect(previous).toHaveCount(0);
      await expect(marker).toHaveAttribute("data-user-id", data.member);
      await page.goForward();
      await expect(field).toBeVisible();
      await expect(marker).toHaveAttribute("data-user-id", data.member);
      expect(await page.content()).not.toContain(data.name);
      expect(errors).toEqual([]);
      return;
    }
    let requests = 0;
    page.on("request", (r) => {
      if (r.headers().rsc === "1" || new URL(r.url()).pathname === "/api/v1/me") requests++;
    });
    async function useCachedPages() {
      const before = requests;
      await page.goBack();
      await expect(previous).toBeVisible();
      await expect(second).toHaveCount(0);
      await page.goForward();
      await expect(field).toBeVisible();
      await expect(marker).toHaveAttribute("data-user-id", data.owner);
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
      expect(requests).toBe(before);
    }
    if (mode === "cached") await useCachedPages();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      "/api/v1/me",
      async (route) => {
        await held;
        await route.continue().catch(() => {});
      },
      { times: 1 },
    );
    const checking = page.waitForRequest("/api/v1/me");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await checking;
    try {
      if (mode === "cached") await useCachedPages();
      else {
        const requested = page.waitForRequest(
          (r) => new URL(r.url()).pathname === "/app/settings/feedback" && r.headers().rsc === "1",
          { timeout: 8000 },
        );
        await page.goBack();
        expect((await requested).headers()["x-expected-user-id"]).toBe(data.owner);
        await expect(marker).toHaveAttribute("data-user-id", data.member);
      }
    } finally {
      release();
    }
    await expect(marker).toHaveAttribute("data-user-id", data.member);
    await expectCleared(page, data.owner);
    await expect(previous).toHaveCount(0);
    if (mode === "server") {
      await expect(second).toBeVisible();
      await page.goForward();
      await expect(marker).toHaveAttribute("data-user-id", data.member);
      await expect(field).toBeVisible();
      await expect(field).not.toHaveValue("First profile");
    }
    expect(errors).toEqual([]);
  });
}
