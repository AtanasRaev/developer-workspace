import { menuItem } from "./support/frame";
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
import { BASE_URL, E2E_USERS } from "./support/env";
import { signIn, expect, test } from "./support/fixtures";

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

for (const rate of [1, 4]) {
  test(
    "A client navigation cannot mix accounts while the return check waits at CPU slowdown " + rate,
    async ({ page, context }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      await page.addInitScript(() => {
        Reflect.deleteProperty(window, "BroadcastChannel");
      });
      const session = await context.newCDPSession(page);
      await session.send("Emulation.setCPUThrottlingRate", { rate });
      await context.addCookies(data.cookies);
      await page.goto(data.task);
      const destination = page.getByRole("link", { name: "Back to tasks" });
      await expect(destination).toBeVisible();
      await expect(page.locator("#feedback-trigger")).toBeEnabled();
      // Finish the initial requests under the original account.
      await page.waitForLoadState("networkidle");
      await watchDocument(page);
      // Detect even a brief error while the new document loads.
      await page.evaluate(() => {
        new MutationObserver(() => {
          if (/This page couldn.t load|Something went wrong/.test(document.body.innerText))
            sessionStorage.setItem("pageError", "yes");
        }).observe(document.body, { subtree: true, childList: true });
      });
      await page.route("**/app/**", async (route) => {
        if (route.request().isNavigationRequest())
          await new Promise((resolve) => setTimeout(resolve, 500));
        await route.continue();
      });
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
      // Start before the cookie change. A click can follow a reload and use the
      // new document. Only the old document can send a request before that reload.
      const navigation = page.waitForRequest(
        (r) =>
          r.isNavigationRequest() ||
          (r.headers().rsc === "1" &&
            new URL(r.url()).pathname === "/app/tasks" &&
            !r.headers()["next-router-prefetch"]),
      );
      await context.addCookies(data.memberCookies);
      const check = page.waitForRequest("/api/v1/me");
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await check;
      try {
        await expect(page.locator("#page-account")).toHaveAttribute("data-user-id", data.owner);
        // Exercise the router guard directly. The link now loads a document.
        const href = await destination.getAttribute("href");
        await page.evaluate((path) => Reflect.get(window, "next").router.push(path), href);
        const request = await navigation;
        expect(request.isNavigationRequest()).toBe(false);
        expect(request.headers()["x-expected-user-id"]).toBe(data.owner);
        await expect(page.locator("#page-account")).toHaveAttribute("data-user-id", data.member);
        await expectCleared(page, data.owner);
        expect(await page.evaluate(() => sessionStorage.getItem("pageError"))).toBeNull();
        expect(errors).toEqual([]);
      } finally {
        release();
      }
    },
  );
}

test("Back to tasks loads only the new account after a switch", async ({ page, context }) => {
  await context.addCookies(data.cookies);
  // A Team list can legitimately include the first account in the member filter.
  const title = "Personal route draft";
  const created = await page.request.post(data.project.replace("/app/", "/api/v1/") + "/tasks", {
    headers: { origin: BASE_URL },
    data: { creationKey: crypto.randomUUID(), title, type: "BUG" },
  });
  expect(created.status()).toBe(201);
  await page.goto(data.project + "/tasks/" + (await created.json()).data.id);
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(title);
  await expect(page.locator("#page-account")).toHaveAttribute("data-user-id", data.owner);
  await watchDocument(page);
  await context.addCookies(data.memberCookies);
  const request = page.waitForRequest(
    (r) => r.isNavigationRequest() && new URL(r.url()).pathname === "/app/tasks",
  );
  await page.getByRole("link", { name: "Back to tasks" }).click();
  await request;
  await expect(page.locator("#page-account")).toHaveAttribute("data-user-id", data.member);
  expect(await page.evaluate(() => sessionStorage.getItem("mixed"))).toBeNull();
  expect(await page.content()).not.toContain(data.name);
  expect(await page.content()).not.toContain(title);
  await expectNoDraft(page);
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

test("Back while sending feedback cancels the first send before a retry", async ({
  page,
  context,
}) => {
  await context.addCookies(data.cookies);
  await page.goto("/app/settings/feedback");
  await expect(page.getByText("Show invoice totals", { exact: true })).toBeVisible();
  await page.goto("/app/settings");
  const text = "Retry after leaving the feedback dialog";
  async function send() {
    await (await menuItem(page, "Send feedback")).click();
    await page.getByLabel("Message", { exact: true }).fill(text);
    await page.getByRole("button", { name: "Send", exact: true }).click();
  }
  let finish!: () => void;
  const delayed = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route(
    "/api/v1/feedback",
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2600));
      await route.continue().catch(() => {});
      finish();
    },
    { times: 1 },
  );
  const first = page.waitForRequest("/api/v1/feedback");
  await send();
  const request = await first;
  await expect(page.getByRole("button", { name: "Sending…" })).toBeVisible();
  const question = page.waitForEvent("dialog").then(async (dialog) => {
    await dialog.accept();
    expect(dialog.type()).toBe("beforeunload");
  });
  await Promise.all([page.goBack(), question]);
  await expect(page.getByText("Show invoice totals", { exact: true })).toBeVisible();
  const saved = page.getByText(text, { exact: true });
  await expect(saved).toHaveCount(0);
  await send();
  await expect(page.getByText("Feedback sent.", { exact: true })).toBeVisible();
  await delayed;
  await request.response();
  await page.reload();
  await expect(saved).toHaveCount(1);
  await checkFeedback(data.owner, text);
  expect(request.failure()).not.toBeNull();
});

test("A slow successful restore returns focus to the feedback message", async ({
  page,
  context,
}) => {
  await context.addCookies(data.cookies);
  const initial = page.waitForResponse("/api/v1/me");
  await page.goto("/app/settings");
  await initial;
  await exerciseDraft(page);
  const message = page.getByRole("dialog").getByLabel("Message");
  const text = await message.inputValue();
  await message.press("End");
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
  const check = page.waitForRequest("/api/v1/me");
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await check;
  try {
    await expect(message).toBeHidden();
  } finally {
    release();
  }
  await expect(message).toBeFocused();
  await page.keyboard.type("X");
  await expect(message).toHaveValue(text + "X");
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
      const aborted = page.waitForEvent(
        "requestfailed",
        (request) => new URL(request.url()).pathname === path,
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
        expect((await aborted).failure()?.errorText).toContain("ABORTED");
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
  await expect(page.locator("#feedback-trigger")).toBeEnabled();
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
    await (await menuItem(page, "Send feedback")).click();
    const message = page.getByRole("dialog").getByLabel("Message");
    await message.fill("Keep typing");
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
    await expect(retry).toBeFocused();
    await expect(page.getByText("Could not check the account.")).toBeVisible();
    await expect(field).toBeHidden();
    await expect(page.getByRole("main")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(retry).toBeVisible();
    await context.setOffline(false);
    await retry.click();
    await expect(retry).toHaveCount(0);
    await expect(message).toBeFocused();
    await page.keyboard.type("X");
    await expect(message).toHaveValue("Keep typingX");
    await page.keyboard.press("Escape");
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
    await expect(page.locator(".connection-status:visible")).not.toContainText("Checking");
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
    await expect(page.locator(".connection-status:visible")).not.toContainText("Checking");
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

test("Sign out reaches every open window without focus and keeps the task draft", async ({
  page,
  context,
}) => {
  test.setTimeout(120000);
  await page.goto("/sign-in");
  await signIn(page, E2E_USERS.teamPageOwner.email);
  await expect(page).toHaveURL("/app");
  const tasks = await context.newPage();
  await tasks.goto("/app/tasks");
  await exerciseDraft(tasks);
  let reads = 0;
  tasks.on("request", (r) => {
    if (r.url().endsWith("/api/v1/me")) reads++;
  });
  const windows = [];
  for (const path of [
    data.root + "/projects",
    data.project + "/settings",
    data.root + "/time",
    data.root + "/finances",
    data.team + "/team/management",
    data.live,
    "/app/settings?tab=security",
    "/admin",
    data.shared + "/github",
  ]) {
    const tab = await context.newPage();
    await tab.goto(path);
    await expect(tab.locator(".sidebar-profile button")).toBeEnabled();
    if (path.endsWith("/time")) {
      const timer = tab.getByRole("region", { name: "Your timer" });
      await timer.getByRole("combobox").selectOption(data.project.split("/").at(-1)!);
      await timer.getByRole("textbox", { name: /Description/ }).fill("Private notes");
    }
    if (path.endsWith("/settings") || path.endsWith("security")) await exerciseDraft(tab);
    windows.push({ tab, path });
  }
  await (await menuItem(page, "Sign out")).click();
  await expect(page).toHaveURL("/sign-in");
  await expect(tasks.getByRole("heading", { level: 1 })).toHaveText(
    "You are signed out. Sign in again.",
  );
  await expect(tasks.getByRole("definition")).toHaveText([
    "Private draft from the first account",
    "Private draft from the first account",
  ]);
  await expect(tasks.getByText("DevAxis", { exact: true })).toBeVisible();
  await expect(tasks.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
  await expect(tasks.getByRole("heading", { level: 1 })).toBeFocused();
  expect(reads).toBe(1);
  for (const { tab, path } of windows)
    await test.step(path, async () => {
      await expect(tab).toHaveURL("/sign-in");
      await expectNoDraft(tab);
      expect(await tab.content()).not.toContain(data.name);
    });
  await signIn(page, E2E_USERS.teamPageMember.email);
  await expect(page).toHaveURL("/app");
  await expect(tasks.locator("#page-account")).toHaveAttribute("data-user-id", data.member);
  await expectNoDraft(tasks);
});

test("Only a current session message can expire the page", async ({ page, context }) => {
  await context.addCookies(data.cookies);
  const other = await context.newPage();
  await other.goto("/beta");
  const message = () =>
    other.evaluate(() => {
      const channel = new BroadcastChannel("devaxis-session");
      channel.postMessage(null);
      channel.close();
    });
  const me = "/api/v1/me";
  const ready = page.waitForResponse(me);
  await page.goto("/app/settings");
  await ready;
  const name = page.getByLabel("Display name");
  await name.fill("Private edit");
  const expired = { status: 401, json: { error: { code: "UNAUTHENTICATED" } } };
  for (const reason of ["focus", "offline", "server", "older message"]) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      me,
      async (route) => {
        if (reason === "older message") await gate;
        if (reason === "offline") await route.abort();
        else await route.fulfill(reason === "server" ? { status: 503 } : expired);
      },
      { times: 1 },
    );
    const read = page.waitForRequest(me);
    if (reason === "focus") await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    else await message();
    const request = await read;
    if (reason === "older message") {
      await expect(name).toBeVisible();
      const newer = page.waitForResponse(me);
      await message();
      expect((await newer).status()).toBe(200);
      release();
    }
    await (await request.response())?.finished();
    await expect(name).toHaveValue("Private edit");
  }
  const valid = page.waitForResponse(me);
  await message();
  expect((await valid).status()).toBe(200);
  await expect(name).toHaveValue("Private edit");
  await context.clearCookies();
  await message();
  await expect(page).toHaveURL("/sign-in");
});

test("A session message updates an open Tasks recovery panel after workspace access changed", async ({
  page,
  context,
}) => {
  await context.addCookies(data.cookies);
  await page.goto("/app/tasks");
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/projects/search", async (route) => {
    await wait;
    await route.fulfill({ status: 404, json: { error: { code: "WORKSPACE_NOT_FOUND" } } });
  });
  await exerciseDraft(page);
  release();
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText("Your workspace access changed.");
  await expect(page.getByRole("definition")).toHaveCount(2);
  await page.getByRole("button", { name: "Reload page" }).focus();
  await context.clearCookies();
  await page.evaluate(() => {
    const channel = new BroadcastChannel("devaxis-session");
    channel.postMessage(null);
    channel.close();
  });
  await expect(heading).toHaveText("You are signed out. Sign in again.");
  await expect(heading).toBeFocused();
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
  await expect(page.getByRole("definition")).toHaveCount(2);
});
