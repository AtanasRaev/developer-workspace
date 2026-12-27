import type { Locator, Page } from "@playwright/test";
import { E2E_USERS } from "./support/env";
import { expect, signUp, test } from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";
import { seedWorkspacePageTeams } from "./support/test-db";

test.use({ hasTouch: true, launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const endpoint = /\/api\/v1\/workspaces\?/;
const address = "/app/settings";

async function picker(page: Page) {
  const session = await page.context().newCDPSession(page);
  const summary = page.locator("aside summary");
  const list = page.locator("aside details[open] > div");
  const teams = list.locator("a[id]");
  const more = list.getByRole("button", { name: "More Teams" });
  const loading = list.getByRole("button", { name: "Loading…" });
  const retry = list.getByRole("button", { name: "Retry" });
  const end = list.getByText("All Teams shown", { exact: true });
  const counts = { lists: 0, documents: 0 };
  page.on("request", (request) => {
    if (endpoint.test(request.url())) counts.lists++;
    if (request.isNavigationRequest()) counts.documents++;
  });
  async function visit(width: number) {
    await page.setViewportSize({ width, height: 820 });
    await page.goto(address);
    await expect(page.locator("aside .sidebar-profile button")).toBeEnabled();
    if (width < 1024) await page.locator("#open-menu").click();
    counts.lists = counts.documents = 0;
  }
  async function press(target: Locator, mouse: boolean | "pen" = false, fingers = 1) {
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    const x = box.x + 40,
      y = box.y + 10;
    if (mouse === "pen") {
      const pen = { x, y, button: "left", pointerType: "pen", clickCount: 1 } as const;
      await session.send("Input.dispatchMouseEvent", { type: "mousePressed", ...pen });
      return () => session.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...pen });
    }
    if (mouse) {
      await page.mouse.move(x, y);
      await page.mouse.down();
      return () => page.mouse.up();
    }
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: Array.from({ length: fingers }, (_, id) => ({ x: x + id * 20, y, id })),
    });
    return () => session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  async function check(url: string, lists: number, documents = 0) {
    await expect(page).toHaveURL(url);
    await expect(page.locator("aside .sidebar-profile button")).toBeEnabled();
    expect(counts).toEqual({ lists, documents });
  }
  return { session, summary, list, teams, more, loading, retry, end, visit, press, check };
}

// Hold one response. A close can abort the request before the test releases it.
async function hold(page: Page, error = false) {
  let release!: () => void;
  let ready!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  await page.route(
    endpoint,
    async (route) => {
      const response = await route.fetch();
      ready();
      await gate;
      if (error) await route.fulfill({ status: 503, body: "" });
      else await route.fulfill({ response });
    },
    { times: 1 },
  );
  return { started, release };
}

for (const count of [20, 40] as const) {
  test(`Personal alone on page ${count / 20 + 1} keeps the row and keyboard position`, async ({
    page,
  }) => {
    const user = `shellFinal${count}` as const;
    await signUp(page, E2E_USERS[user]);
    await seedWorkspacePageTeams(user, "Collection", count);
    const { summary, list, teams, more, end, visit, press, check } = await picker(page);
    for (const width of [390, 1280]) {
      for (const mode of ["touch", "mouse", "keyboard", "virtual"]) {
        await visit(width);
        await summary.click();
        await expect(end).toHaveCount(0);
        if (count === 40) {
          await more.scrollIntoViewIfNeeded();
          await summary.focus();
          await more.evaluate((button) => (button as HTMLButtonElement).click());
          await expect(teams.nth(20)).toBeFocused();
        }
        await more.scrollIntoViewIfNeeded();
        const row = await more.boundingBox();
        if (mode === "keyboard" || mode === "virtual") {
          if (mode === "keyboard") await more.press("Enter");
          else {
            await summary.focus();
            await more.evaluate((button) => (button as HTMLButtonElement).click());
          }
          await expect(end).toBeFocused();
          await expect(end).toBeInViewport();
          await check(address, count / 20 + 1);
          continue;
        }
        const gate = await hold(page);
        const mouse = mode === "mouse";
        if (mouse) await more.click();
        else await more.tap();
        await gate.started;
        const team = teams.nth(count - 3);
        const url = (await team.getAttribute("href"))!;
        const box = await team.boundingBox();
        const top = await list.evaluate((el) => el.scrollTop);
        const up = await press(team, mouse);
        gate.release();
        await expect(end).toBeVisible();
        await expect(more).toHaveCount(0);
        await expect(teams).toHaveCount(count);
        expect(await end.boundingBox()).toEqual(row);
        expect(await list.evaluate((el) => el.scrollTop)).toBe(top);
        expect(await team.boundingBox()).toEqual(box);
        await up();
        await check(url, count / 20 + 1, 1);
      }
    }
  });
}

test("a press on Loading… cannot activate a replacement or a background control", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signUp(page, E2E_USERS.shellInterrupt);
  await seedWorkspacePageTeams("shellInterrupt", "Collection", 41);
  const { summary, list, teams, more, loading, retry, visit, press, check } = await picker(page);
  for (const width of [390, 1280]) {
    await visit(width);
    await summary.click();
    await expect(teams).toHaveCount(20);
    const up = await press(teams.nth(1));
    await list.evaluate((el) => {
      el.scrollTop += 56;
    });
    await up();
    await expect(list).toBeVisible();
    await check(address, 1);
    // A blur does not dispatch focusin on the body.
    await more.scrollIntoViewIfNeeded();
    await summary.focus();
    const pending = await hold(page);
    await more.evaluate((button) => (button as HTMLButtonElement).click());
    await pending.started;
    await summary.evaluate((el) => (el as HTMLElement).blur());
    pending.release();
    await expect(teams).toHaveCount(40);
    await expect(page.locator("body")).toBeFocused();
    await check(address, 2);
    for (const second of [false, true]) {
      for (const action of [
        "Escape",
        "menu",
        "resize",
        "Back",
        "error",
        "two fingers",
        "mouse and touch",
        "mouse",
        "touch",
        "pen",
        "mouse error",
        "pen error",
      ]) {
        if (action === "menu" && width === 1280) continue;
        await test.step(`${width} page ${second ? 2 : 1} ${action}`, async () => {
          await visit(width);
          if (action === "Back") await page.evaluate(() => history.pushState(null, "", "?open"));
          if (second) {
            await summary.click();
            await more.scrollIntoViewIfNeeded();
          }
          const error = action.endsWith("error");
          const gate = await hold(page, error);
          try {
            await (second ? more : summary).tap();
            await gate.started;
            const up = await press(
              loading,
              action.startsWith("pen") ? "pen" : action === "mouse" || action === "mouse error",
              action === "two fingers" ? 2 : 1,
            );
            if (action === "mouse and touch") await (await press(loading, true))();
            if (action === "Escape" || action === "menu") {
              await page.keyboard.press("Escape");
              if (action === "menu") await page.keyboard.press("Escape");
            }
            if (action === "resize")
              await page.setViewportSize({ width: width === 390 ? 1280 : 390, height: 820 });
            if (action === "Back") await page.goBack();
            const closed = ["Escape", "menu", "resize", "Back"].includes(action);
            if (closed) await expect(list).toHaveCount(0);
            gate.release();
            if (error) await expect(second ? more : retry).toBeVisible();
            else if (!closed) await expect(teams).toHaveCount(second ? 40 : 20);
            await up();
            await page.unrouteAll({ behavior: "wait" });
            await check(address, second ? 2 : 1);
            if (error) {
              const button = second ? more : retry;
              if (action === "pen error") await button.press("Enter");
              else await button.click();
              await expect(teams).toHaveCount(second ? 40 : 20);
              await check(address, second ? 3 : 2);
            }
            if (!closed) await summary.click();
            if (!(await summary.isVisible())) await page.locator("#open-menu").click();
            await summary.click();
            await expect(teams).toHaveCount(20);
            await check(address, (second ? 3 : 2) + Number(error));
          } finally {
            gate.release();
          }
        });
      }
    }
  }
});

test("the switch accepts normal, slow, double and modified presses", async ({ page }) => {
  test.setTimeout(180_000);
  await signUp(page, E2E_USERS.shellPress);
  await seedWorkspacePageTeams("shellPress", "Collection", 21);
  const { summary, list, teams, more, retry, visit, press, check, end } = await picker(page);
  for (const width of [390, 1280]) {
    for (const mouse of [false, true]) {
      for (const mode of ["normal", "slow", "double"]) {
        async function select(target: Locator) {
          await target.scrollIntoViewIfNeeded();
          const box = (await target.boundingBox())!;
          const x = box.x + 40,
            y = box.y + 10;
          if (mode === "slow") {
            const up = await press(target, mouse);
            await page.waitForTimeout(200);
            await up();
          } else if (mouse) {
            await page.mouse.click(x, y, mode === "double" ? { clickCount: 2, delay: 35 } : {});
          } else {
            await page.touchscreen.tap(x, y);
            if (mode === "double") {
              await page.waitForTimeout(35);
              await page.touchscreen.tap(x, y);
            }
          }
        }
        await test.step(`${width} ${mouse ? "mouse" : "touch"} ${mode}`, async () => {
          await visit(width);
          await select(summary);
          if (mode === "double") await expect(list).toHaveCount(0);
          else await expect(teams).toHaveCount(20);
          await check(address, 1);
          await visit(width);
          await page.route(endpoint, (route) => route.fulfill({ status: 503, body: "" }), {
            times: 1,
          });
          await summary.click();
          await expect(retry).toBeVisible();
          for (const [target, requests] of [
            [retry, 2],
            [more, 3],
          ] as const) {
            const gate = await hold(page);
            try {
              await select(target);
              await gate.started;
            } finally {
              gate.release();
            }
            await expect(teams).toHaveCount(requests === 2 ? 20 : 21);
            await check(address, requests);
          }
          await expect(end).toBeVisible();
          for (const target of [
            teams.first(),
            list.getByText("Personal", { exact: true }),
            list.getByText("Create Team", { exact: true }),
          ]) {
            await visit(width);
            await summary.click();
            await expect(teams).toHaveCount(20);
            const url = (await target.getAttribute("href"))!;
            // Keep both taps in the source document during navigation.
            if (mode === "double")
              await page.route(
                url,
                async (route) => {
                  await page.waitForTimeout(200);
                  await route.continue();
                },
                { times: 1 },
              );
            await select(target);
            await check(url, 1, 1);
          }
        });
      }
    }
    for (const options of [{ modifiers: ["Control" as const] }, { button: "middle" as const }]) {
      await visit(width);
      await summary.click();
      const team = teams.first();
      const url = (await team.getAttribute("href"))!;
      const tab = page.context().waitForEvent("page", { timeout: 10000 });
      await team.click(options);
      const opened = await tab;
      await expect(opened).toHaveURL(url);
      await opened.close();
      await check(address, 1);
    }
  }
});

test("two fingers release independently and leave the next tap available", async ({ page }) => {
  await signUp(page, E2E_USERS.shellEvents);
  const { session, summary, teams, list, visit, check, press } = await picker(page);
  await visit(1280);
  const loaded = page.waitForResponse(endpoint);
  await summary.click();
  await loaded;
  await expect(page.locator("aside details button")).toHaveCount(0);
  await expect(page.getByText("All Teams shown")).toHaveCount(0);
  await check(address, 1);
  await seedWorkspacePageTeams("shellEvents", "Collection", 20);
  for (const width of [390, 1280]) {
    await visit(width);
    await summary.click();
    await expect(teams).toHaveCount(20);
    const team = teams.first();
    const url = (await team.getAttribute("href"))!;
    const { x, y } = (await team.boundingBox())!;
    const second = { x: x + 60, y: y + 10, id: 1 };
    const listeners = async () => {
      const { result } = await session.send("Runtime.evaluate", {
        expression: 'document.querySelector(".workspace-list a[id]")',
      });
      const { listeners } = await session.send("DOMDebugger.getEventListeners", {
        objectId: result.objectId!,
      });
      return listeners
        .map(({ type }) => type)
        .filter((type) => type.startsWith("touch"))
        .sort();
    };
    // Give the separator enough space to tap without hitting a link.
    const rule = list.locator("hr");
    await rule.evaluate((el) => {
      el.style.height = "64px";
    });
    await rule.tap();
    await rule.evaluate((el) => {
      el.style.height = "";
    });
    expect(await page.pageErrors()).toEqual([]);
    for (let i = 0; i < 16; i++) await (await press(team, false, 2))();
    expect(await listeners()).toEqual([]);
    const up = await press(team, false, 2);
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [second] });
    expect(await listeners()).toEqual(["touchcancel", "touchend"]);
    await up();
    expect(await listeners()).toEqual([]);
    await press(team);
    // A cancelled touch has no destination.
    await page.evaluate(() => {
      document.elementFromPoint = () => {
        throw new Error("Hit test on touchcancel");
      };
    });
    await session.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await page.evaluate(() => Reflect.deleteProperty(document, "elementFromPoint"));
    expect(await page.pageErrors()).toEqual([]);
    expect(await listeners()).toEqual([]);
    await check(address, 1);
    await expect(list).toBeVisible();
    await team.tap();
    await check(url, 1, 1);
  }
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/sign-in");
  await page.locator("label").filter({ hasText: "Email" }).click();
  await expect(page.getByLabel("Email")).toBeFocused();
});

test("a held key on Loading… cannot start a request when the button changes", async ({ page }) => {
  await signUp(page, E2E_USERS.shellKeys);
  await seedWorkspacePageTeams("shellKeys", "Collection", 41);
  const { summary, teams, loading, retry, more, visit, check } = await picker(page);
  for (const width of [390, 1280]) {
    for (const key of ["Space", "Enter"]) {
      for (const error of [true, false]) {
        await visit(width);
        const gate = await hold(page, error);
        await summary.press("Enter");
        await gate.started;
        for (let i = 0; i < 4; i++) await page.keyboard.press("Tab");
        await expect(loading).toBeFocused();
        await page.keyboard.down(key);
        gate.release();
        await expect(error ? retry : more).toBeFocused();
        if (key === "Enter") await page.keyboard.down(key);
        await page.keyboard.up(key);
        await check(address, 1);
        await page.keyboard.press(key);
        await expect(teams).toHaveCount(error ? 20 : 40);
        await check(address, 2);
      }
    }
  }
});

test("keyboard paging keeps focus after text wraps or an error disappears", async ({ page }) => {
  await signUp(page, E2E_USERS.shellZoom);
  await seedWorkspacePageTeams("shellZoom", "Collection", 40);
  const { summary, more, teams, list, end, loading, visit, check } = await picker(page);
  for (const width of [320, 390, 1280]) {
    for (const size of [100, 175, 200]) {
      await test.step(width + "px at " + size + "%", async () => {
        await visit(width);
        await page.evaluate((size) => {
          document.documentElement.style.fontSize = size + "%";
        }, size);
        await summary.press("Enter");
        await expect(teams).toHaveCount(20);
        await page.route(endpoint, (route) => route.fulfill({ status: 503, body: "" }), {
          times: 1,
        });
        await more.press("Enter");
        await expect(list.getByRole("alert")).toBeVisible();
        await expect(more).toBeFocused();
        for (const target of [teams.nth(20), end]) {
          await more.focus();
          await list.evaluate((el) => {
            el.scrollTop = el.scrollHeight;
          });
          const gate = await hold(page);
          await page.keyboard.press("Enter");
          await gate.started;
          await expect(loading).toBeFocused();
          gate.release();
          await expect(target).toBeFocused();
          await expect(target).toBeInViewport();
        }
        await check(address, 4);
      });
    }
  }
});

test("loading and retry pass accessibility checks in both themes", async ({ page }) => {
  await signUp(page, E2E_USERS.shellAxeLoading);
  const { summary, retry, loading, visit, list, end, check } = await picker(page);
  for (const width of [1280, 390, 320]) {
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 820 });
      await page.route("**/*.js*", (route) => route.abort());
      await page.goto(address);
      if (width === 1280) {
        const collapse = page.getByRole("button", { name: "Collapse sidebar" });
        await expect(collapse).toBeVisible();
        await expect(collapse).toBeDisabled();
      } else await page.locator("#open-menu").click();
      await expect(summary).toBeVisible();
      expect(await scanAccessibility(page)).toEqual([]);
      await page.unrouteAll({ behavior: "wait" });
      await visit(width);
      const gate = await hold(page, true);
      try {
        await summary.click();
        await gate.started;
        await expect(loading).toBeVisible();
        expect(await scanAccessibility(page)).toEqual([]);
      } finally {
        gate.release();
      }
      await expect(retry).toBeVisible();
      expect(await scanAccessibility(page)).toEqual([]);
      await retry.press("Enter");
      await expect(list.getByRole("link", { name: "Personal" })).toBeFocused();
      await expect(end).toHaveCount(0);
      await check(address, 2);
      expect(await scanAccessibility(page)).toEqual([]);
      await page.keyboard.press("Tab");
      await expect(list.getByRole("link", { name: "Team invitations" })).toBeFocused();
    }
  }
});

test("a loading press cannot consume a later click without a new press", async ({ page }) => {
  await signUp(page, E2E_USERS.shellRelease);
  const { summary, loading, retry, visit, check, press, list } = await picker(page);
  for (const release of ["inside", "outside", "two buttons"]) {
    for (const detail of [1, 0]) {
      await visit(1280);
      const gate = await hold(page, true);
      await summary.click();
      await gate.started;
      const up = await press(loading, true);
      if (release === "inside" && !detail) {
        // The timeout from a previous release must not clear the new press.
        await loading.evaluate(async (button) => {
          button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
          button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      }
      gate.release();
      await expect(retry).toBeVisible();
      if (release === "inside") {
        // A secondary button must not clear the primary press.
        await retry.dispatchEvent("mousedown", { button: 2, buttons: 3 });
        await page.locator("body").dispatchEvent("mouseup", { button: 2, buttons: 1 });
      }
      if (release === "outside") await page.mouse.move(10, 10);
      if (release === "two buttons") {
        // Chromium can omit the click after a secondary press.
        await page.mouse.down({ button: "right" });
        await page.mouse.move(10, 10);
        await page.mouse.up({ button: "right" });
        const box = (await retry.boundingBox())!;
        await page.mouse.move(box.x + 40, box.y + 10);
      }
      if (!detail) {
        await up();
        await check(address, 1);
        await retry.evaluate((button) => (button as HTMLButtonElement).click());
      } else {
        await retry.evaluate((button, release) => {
          function activate() {
            button.dispatchEvent(
              new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }),
            );
          }
          // Check the next activation in the same task as the original click or outside release.
          if (release === "two buttons")
            document.addEventListener("mouseup", () => setTimeout(activate, 0), { once: true });
          else
            document.addEventListener(release === "inside" ? "click" : "mouseup", activate, {
              once: true,
            });
        }, release);
        await up();
      }
      await expect(loading.or(retry)).toHaveCount(0);
      await expect(list).toBeVisible();
      await check(address, 2);
    }
  }
});

test("a touch anywhere in the switch can activate only its original control", async ({ page }) => {
  test.setTimeout(180_000);
  await signUp(page, E2E_USERS.shellAreas);
  await seedWorkspacePageTeams("shellAreas", "Collection", 20);
  const { session, summary, list, teams, more, end, visit, check } = await picker(page);
  const areas = [
    // The padding point exposes Clients on a narrow screen after Escape.
    ["padding", teams.first(), "div", -6, 13],
    ["gap", teams.first(), "div", 0, -2],
    ["gap above Team", teams.first(), "div", 40, -2],
    ["line", list.locator("hr"), "hr", 0, 0],
    ["scroll bar", list, "div", -3, 13],
    ["end text", end, "p", 24, 13],
    ["alert", list.getByRole("alert"), "p", 24, 10],
    ["closed summary", summary, "summary", 50, 20],
    ["open summary", summary, "summary", 50, 20],
    ["Personal", list.getByText("Personal", { exact: true }), "a", 30, 13],
    ["Team text", teams.first(), "a", 40, 13],
  ] as const;
  for (const width of [390, 1280]) {
    for (const [area, target, tag, dx, dy] of areas) {
      for (const action of ["Escape", "resize", "response"]) {
        await test.step(`${width} ${area} ${action}`, async () => {
          await visit(width);
          const closed = area === "closed summary";
          let requests = 0;
          if (!closed) {
            await summary.click();
            await expect(teams).toHaveCount(20);
            requests++;
          }
          if (tag === "p") {
            if (area === "alert")
              await page.route(endpoint, (route) => route.fulfill({ status: 503, body: "" }), {
                times: 1,
              });
            await more.click();
            await target.waitFor();
            await summary.focus();
            requests++;
          }
          await target.scrollIntoViewIfNeeded();
          const box = (await target.boundingBox())!;
          if (area === "scroll bar") {
            expect(
              await list.evaluate((el) => el.getBoundingClientRect().width - el.clientWidth),
            ).toBeGreaterThan(3);
          }
          const x = box.x + dx + (area === "scroll bar" ? box.width : 0);
          const y = box.y + dy;
          const url =
            tag === "a" && action === "response" ? await target.getAttribute("href") : null;
          // Chromium can send touchstart to a link near the finger on a wide screen.
          const start = await page.evaluateHandle(() => {
            const result = { hit: "", target: "" };
            document.querySelector("aside details")!.addEventListener(
              "touchstart",
              (event) => {
                const { clientX, clientY } = (event as TouchEvent).changedTouches[0]!;
                const node = document.elementFromPoint(clientX, clientY)!;
                result.hit = node.closest("a,button,summary")?.localName ?? node.localName;
                result.target = (event.target as Element).localName;
              },
              { once: true },
            );
            return result;
          });
          await session.send("Input.dispatchTouchEvent", {
            type: "touchStart",
            touchPoints: [{ x, y }],
          });
          const { hit, target: origin } = await start.jsonValue();
          expect(hit).toBe(tag);
          if (area === "gap above Team") expect(origin).toBe("a");
          else if (width === 390 && tag !== "summary") expect(origin).toBe(tag);
          if (action === "Escape") await page.keyboard.press("Escape");
          if (action === "resize")
            await page.setViewportSize({ width: width === 390 ? 1280 : 390, height: 820 });
          if (action === "response") {
            // Reopen to get another page after the last row or an error.
            if (tag === "p") {
              await summary.press("Escape");
              await expect(page.locator("aside details a[id]")).toHaveCount(0);
              await expect(list).toHaveCount(0);
            }
            if (closed || tag === "p") {
              await summary.press("Enter");
              await expect(teams).toHaveCount(20);
            } else {
              await more.dispatchEvent("click", { detail: 1 });
              await expect(end).toBeVisible();
            }
            requests++;
          } else {
            await expect(list).toHaveCount(0);
            await expect(page.locator("aside details a[id]")).toHaveCount(0);
          }
          if (area === "gap above Team" && action === "response")
            await session.send("Input.dispatchTouchEvent", {
              type: "touchMove",
              touchPoints: [{ x, y: y + 3 }],
            });
          const reopen =
            tag === "summary" &&
            action !== "response" &&
            (await summary.evaluate(
              (el, point) => el.contains(document.elementFromPoint(...point)),
              [x, y] as const,
            ));
          await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          if (reopen) {
            await expect(teams).toHaveCount(20);
            requests++;
          }
          await check(url ?? address, requests, url ? 1 : 0);
          expect(await page.pageErrors()).toEqual([]);
        });
      }
    }
  }
});
