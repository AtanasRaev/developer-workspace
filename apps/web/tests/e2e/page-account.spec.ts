import {
  checkFeedback,
  removeMembership,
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

test("Back checks a remembered task again after the member loses access", async ({
  page,
  context,
}) => {
  await context.addCookies(data.memberCookies);
  await page.goto(data.task);
  const origin = await page.evaluate(() => performance.timeOrigin);
  const back = page.getByRole("link", { name: "Back to tasks" });
  await expect(page.getByRole("button", { name: "Send feedback" })).toBeEnabled();
  await back.click();
  await expect(page).toHaveURL(/\/app\/tasks\?/);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Tasks");
  await removeMembership(data);
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route(data.task + "?_rsc=*", async (route) => {
    await wait;
    await route.continue();
  });
  const read = page.waitForRequest(
    (r) => new URL(r.url()).pathname === data.task && r.headers().rsc === "1",
    { timeout: 8000 },
  );
  await page.goBack();
  try {
    await read;
    await expect(back).toHaveCount(0);
    await expect(page.getByText("Check sign-in", { exact: true })).not.toBeVisible();
  } finally {
    finish();
  }
  await expect(page.getByRole("main")).toBeVisible();
  await expect(back).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("Check sign-in");
  await page.goForward();
  await expect(page.getByRole("main")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Check sign-in");
});
