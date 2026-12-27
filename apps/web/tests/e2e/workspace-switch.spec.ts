import type { CDPSession, Locator, Page } from "@playwright/test";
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

// Listen before the document handlers. Chromium can target a link near the finger
// and close the disclosure before touchstart reaches it.
async function startTouch(
  page: Page,
  session: CDPSession,
  x: number,
  y: number,
  hit: string,
  open = true,
) {
  const start = await page.evaluateHandle(() => {
    const menu = document.querySelector<HTMLDetailsElement>("aside details")!;
    function state(event: Event, { clientX, clientY }: PointerEvent | Touch) {
      const node = document.elementFromPoint(clientX, clientY)!;
      return {
        open: menu.open,
        inside: menu.contains(event.target as Node),
        hit: node.closest("a,button,summary")?.localName ?? node.localName,
        target: (event.target as Element).localName,
      };
    }
    const result = {} as Record<"pointer" | "touch", ReturnType<typeof state>>;
    const options = { capture: true, once: true, passive: true };
    window.addEventListener(
      "pointerdown",
      (event) => {
        result.pointer = state(event, event);
      },
      options,
    );
    window.addEventListener(
      "touchstart",
      (event) => {
        result.touch = state(event, event.changedTouches[0]!);
      },
      options,
    );
    return result;
  });
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  const { pointer, touch } = await start.jsonValue();
  await start.dispose();
  expect(pointer, `pointerdown at (${x}, ${y})`).toMatchObject({ open, inside: true, hit });
  expect(touch, `touchstart at (${x}, ${y})`).toEqual(pointer);
  return touch;
}

test("a touch anywhere in the switch can activate only its original control", async ({ page }) => {
  test.setTimeout(180_000);
  await signUp(page, E2E_USERS.shellAreas);
  await seedWorkspacePageTeams("shellAreas", "Collection", 20);
  const { session, summary, list, teams, more, end, visit, check } = await picker(page);
  const areas = [
    // The padding point exposes Clients on a narrow screen after Escape.
    ["padding", teams.first(), "div", -6, 13],
    ["above Personal", list.locator("a").first(), "div", 36, -5],
    ["below More Teams", more, "div", 36, 5],
    ["gap", teams.first(), "div", 0, -2],
    ["gap above Team", teams.first(), "div", 40, -2],
    ["line", list.locator("hr"), "hr", 0, 0],
    ["scroll bar", list, "div", -3, 13],
    ["end text", end, "p", 24, 13],
    ["alert", list.getByRole("alert"), "p", 24, 10],
    ["closed summary", summary, "summary", 50, 20],
    ["open summary", summary, "summary", 50, 20],
    ["Personal", list.getByText("Personal", { exact: true }), "a", 30, 13],
    ["invitations", list.getByText("Team invitations", { exact: true }), "a", 30, 13],
    ["create", list.getByText("Create Team", { exact: true }), "a", 30, 13],
    ["Team text", teams.first(), "a", 40, 13],
    ["Team role", teams.first(), "a", 40, 34],
  ] as const;
  for (const width of [390, 1280]) {
    for (const [area, target, tag, dx, dy] of areas) {
      const actions = ["Escape", "resize", "response"];
      if (area === "below More Teams") actions.push("tap", "hold");
      for (const action of actions) {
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
          const y = box.y + (area === "below More Teams" ? box.height : 0) + dy;
          const url =
            tag === "a" && action === "response" ? await target.getAttribute("href") : null;
          const { hit, target: origin } = await startTouch(page, session, x, y, tag, !closed);
          expect(hit).toBe(tag);
          if (area === "Team role") expect(origin).toBe("span");
          else if (area === "gap above Team") expect(origin).toBe("a");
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
          } else if (action === "tap" || action === "hold") {
            if (action === "hold") await page.waitForTimeout(170);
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
          if (area === "below More Teams" && !["Escape", "resize"].includes(action)) {
            await expect(list).toBeVisible();
          }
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

for (const width of [1280, 390] as const) {
  test(`list padding and the first 12 pixels outside each edge protect links at ${width}px`, async ({
    page,
  }) => {
    test.setTimeout(480_000);
    const user = `shellEdges${width}` as const;
    await signUp(page, E2E_USERS[user]);
    await seedWorkspacePageTeams(user, "Collection", 20);
    const { session, summary, list, visit, check } = await picker(page);
    // Replay the two real pages. Each outside tap closes the switch and needs a fresh open.
    const pages = new Map<string, string>();
    await page.route(endpoint, async (route) => {
      const url = route.request().url();
      if (!pages.has(url)) {
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        pages.set(url, await response.text());
      }
      await route.fulfill({ contentType: "application/json", body: pages.get(url)! });
    });

    await visit(width);
    // Keep a real navigation link behind all four edges, even inside the narrow popover.
    await page.locator("aside").evaluate((aside) => {
      const link = document.createElement("a");
      link.id = "behind";
      link.href = "/app/invitations";
      link.textContent = "Team invitations";
      Object.assign(link.style, { position: "fixed", inset: "0", zIndex: "1" });
      aside.append(link);
    });
    let requests = 0;
    async function open() {
      await summary.press("Enter");
      requests++;
      await page.waitForFunction(
        () => document.querySelector(".workspace-list button")?.textContent === "More Teams",
      );
    }
    for (const height of [820, 812, 821]) {
      await page.setViewportSize({ width, height });
      for (const bottom of [true, false]) {
        await open();
        const { left, right, top, end, contentRight } = await list.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return {
            left: box.left,
            right: box.right,
            top: box.top,
            end: box.bottom,
            contentRight: box.left + el.clientLeft + el.clientWidth,
          };
        });
        // The last pixel inside the right and bottom borders is one less than the box end.
        // At the clipped end of the list, use side padding beside the partial row.
        const edges = [
          ["bottom", left + (bottom ? 45 : 5), end - 4, 0, 1],
          ["top", left + (bottom ? 5 : 45), top + 4, 0, -1],
          ["left", left + 4, top + 24, -1, 0],
          ["right", contentRight - 4, top + 24, 1, 0],
        ] as const;
        for (const [edge, px, py, dx, dy] of edges) {
          await test.step(`${width} × ${height} scrolled to ${bottom ? "end" : "top"}, ${edge}`, async () => {
            for (let distance = 0; distance <= 12; distance++) {
              const outside = distance > 0;
              const x = !outside || !dx ? px : dx < 0 ? left - distance : right - 1 + distance;
              const y = !outside || !dy ? py : dy < 0 ? top - distance : end - 1 + distance;
              for (const action of ["tap", "hold", "response"]) {
                const label = `${action} at (${x}, ${y})`;
                const behind = await list.evaluate(
                  (el, { x, y, bottom }) => {
                    el.scrollTop = bottom ? el.scrollHeight : 0;
                    const atEnd = el.scrollHeight - el.clientHeight - el.scrollTop < 1;
                    return (
                      atEnd === bottom &&
                      document.elementsFromPoint(x, y).some((node) => node.id === "behind")
                    );
                  },
                  { x, y, bottom },
                );
                expect(behind, label).toBe(true);
                await startTouch(page, session, x, y, outside ? "summary" : "div");
                if (action === "hold") await page.waitForTimeout(170);
                if (action === "response") {
                  await list.locator("button").dispatchEvent("click", { detail: 1 });
                  await page.waitForFunction(() => document.querySelector("#teams-end"));
                  requests++;
                }
                await session.send("Input.dispatchTouchEvent", {
                  type: "touchEnd",
                  touchPoints: [],
                });
                expect(await list.count(), label).toBe(outside ? 0 : 1);
                await check(address, requests);
                if (!outside && action !== "response") continue;
                if (!outside) await summary.press("Escape");
                await page.waitForFunction(() => !document.querySelector(".workspace-list a[id]"));
                await open();
              }
            }
          });
        }
        await summary.press("Escape");
        await page.waitForFunction(() => !document.querySelector(".workspace-list a[id]"));
      }
    }
    await check(address, requests);
    expect(await page.pageErrors()).toEqual([]);
  });
}

test("the cover blocks the header and the narrow menu backdrop until the next press", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.shellCover);
  const { summary, list, visit, check, press } = await picker(page);
  for (const width of [1280, 390]) {
    const wide = width === 1280;
    for (const device of [false, true, "pen"] as const) {
      await visit(width);
      if (wide && device === "pen")
        await page.getByRole("button", { name: "Collapse sidebar" }).click();
      const target = page.getByRole("button", {
        name: wide ? "Send feedback" : "Dismiss navigation",
      });
      const dialog = page.getByRole("dialog", { name: "Send feedback" });
      const loaded = page.waitForResponse(endpoint);
      await summary.click();
      expect((await loaded).ok()).toBe(true);
      await expect(list).toBeVisible();
      const releaseCover = await press(target, device);
      await releaseCover();
      await expect(list).toHaveCount(0);
      await expect(summary).toBeFocused();
      await expect(dialog).toBeHidden();
      await check(address, 1);
      const releaseTarget = await press(target, device);
      await releaseTarget();
      if (wide) {
        await expect(dialog).toBeVisible();
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await expect(dialog).toBeHidden();
      } else {
        await expect(page.locator("#open-menu")).toBeFocused();
        await expect(summary).toBeHidden();
      }
      await expect(page).toHaveURL(address);
    }
  }
});

test("the outer sidebar cannot intercept presses on the list or cover", async ({ page }) => {
  await signUp(page, E2E_USERS.shellScroll);
  await seedWorkspacePageTeams("shellScroll", "Collection", 20);
  const { summary, list, teams, visit, check } = await picker(page);
  for (const touch of [false, true]) {
    const press = (x: number, y: number) =>
      touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
    await visit(390);
    await page.setViewportSize({ width: 390, height: 520 });
    await summary.click();
    await expect(teams).toHaveCount(20);
    // The outer popover used to have a second scroll bar over the backdrop.
    await press(384, 489);
    await expect(list).toHaveCount(0);
    await expect(summary).toBeFocused();
    await expect(page.locator("#server-menu")).toHaveJSProperty("scrollTop", 0);
    await check(address, 1);

    await visit(1280);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await summary.click();
    await expect(teams).toHaveCount(20);
    const box = (await list.boundingBox())!;
    await press(box.x + 5, box.y + box.height - 39);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(list).toBeVisible();
    for (const area of ["#server-menu", "aside", ".workspace-list"])
      await expect(page.locator(area)).toHaveJSProperty("scrollTop", 0);
    await check(address, 1);

    await visit(1280);
    await page.setViewportSize({ width: 1280, height: 520 });
    await summary.click();
    const team = list.getByRole("link", { name: "Collection 5 Team · Owner" });
    await expect(team).toBeInViewport({ ratio: 1 });
    expect(await list.evaluate((el) => el.getBoundingClientRect().width - el.clientWidth > 2)).toBe(
      true,
    );
    const url = (await team.getAttribute("href"))!;
    const link = (await team.boundingBox())!;
    await press(link.x + 4, link.y + 18);
    await check(url, 1, 1);
  }
});

test("Escape after a completed padding press closes only the switch", async ({ page }) => {
  await signUp(page, E2E_USERS.shellPadding);
  await seedWorkspacePageTeams("shellPadding", "Collection", 20);
  const { summary, list, teams, visit, check } = await picker(page);
  for (const width of [1280, 390]) {
    for (const touch of [true, false]) {
      await visit(width);
      await summary.click();
      await expect(teams).toHaveCount(20);
      await page.keyboard.press("Tab");
      await expect(list.getByRole("link").first()).toBeFocused();
      const { x, y } = (await list.boundingBox())!;
      if (touch) await page.touchscreen.tap(x + 45, y + 4);
      else await page.mouse.click(x + 45, y + 4);
      await expect(list).toBeFocused();
      await expect(list).toHaveRole("group");
      await expect(list).toHaveAccessibleName("Workspace choices");
      await expect(list).toHaveCSS("outline-style", "none");
      await page.keyboard.press("Escape");
      await expect(list).toHaveCount(0);
      await expect(summary).toBeFocused();
      await expect(summary).toBeVisible();
      await check(address, 1);
    }
  }
});

test("middle and right clicks on the cover do not follow the link below it", async ({ page }) => {
  await signUp(page, E2E_USERS.shellAux);
  const { summary, list, visit, check } = await picker(page);
  for (const width of [1280, 390]) {
    for (const button of ["middle", "right"] as const) {
      await visit(width);
      const overview = page.locator('aside nav a[href="/app"]');
      const { x, y } = (await overview.boundingBox())!;
      const loaded = page.waitForResponse(endpoint);
      await summary.click();
      expect((await loaded).ok()).toBe(true);
      await expect(list).toBeVisible();
      await page.mouse.click(x + 12, y + 20, { button });
      await expect(list).toHaveCount(0);
      await expect(summary).toBeFocused();
      await check(address, 1);
      expect(page.context().pages()).toHaveLength(1);
    }
  }
});

test("sidebar hints, keyboard outlines and the menu close button stay in view", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.shellBounds);
  await seedWorkspacePageTeams("shellBounds", "Collection", 20);
  const { summary, list, teams, visit } = await picker(page);
  const sidebar = page.locator("aside");
  const account = sidebar.getByRole("link", { name: "Account settings" });
  async function checkOutline(link: Locator) {
    await expect(link).toBeFocused();
    await expect(link).toBeInViewport({ ratio: 1 });
    await expect(link).toHaveCSS("outline-width", "2px");
    await expect(link).toHaveCSS("outline-offset", "-2px");
  }
  async function checkHint() {
    const hint = account.locator(".sidebar-label");
    await expect(hint).toBeInViewport({ ratio: 1 });
    const control = (await account.boundingBox())!;
    const label = (await hint.boundingBox())!;
    expect(label.y).toBeGreaterThanOrEqual(control.y);
    expect(label.y + label.height).toBeLessThanOrEqual(control.y + control.height);
  }
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await visit(1280);
    await page.setViewportSize({ width: 1280, height: 520 });
    await summary.press("Enter");
    await expect(teams).toHaveCount(20);
    const sixth = list.getByRole("link", { name: "Collection 6 Team · Owner" });
    await list.getByRole("link", { name: "Collection 5 Team · Owner" }).press("Tab");
    await checkOutline(sixth);
    expect(await scanAccessibility(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await account.press("Shift+Tab");
    await checkOutline(sidebar.getByRole("link", { name: "Workspace settings" }));
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await summary.press("Tab");
    await checkOutline(sidebar.getByRole("link", { name: "Overview", exact: true }));
    await sidebar.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await account.hover();
    await checkHint();
    await page.mouse.move(400, 10);
    await sidebar.getByRole("link", { name: "Workspace settings" }).press("Tab");
    await expect(account).toBeFocused();
    await checkHint();
    await sidebar.evaluate((el) => el.scrollBy(0, -50));
    await checkHint();
    // The control can be partly outside the viewport while it has keyboard focus.
    await account.evaluate((el) =>
      el.closest("aside")!.scrollBy(0, el.getBoundingClientRect().top - 510),
    );
    await expect(account.locator(".sidebar-label")).toBeInViewport({ ratio: 1 });
    expect(await scanAccessibility(page)).toEqual([]);
    await page.getByRole("button", { name: "Expand sidebar" }).click();

    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 520 });
      await page.goto(address);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await page.locator("#open-menu").click();
      const close = sidebar.getByRole("button", { name: "Close menu" });
      await expect(close).toBeInViewport({ ratio: 1 });
      await sidebar.getByRole("link", { name: "DevAxis" }).press("Tab");
      await expect(close).toBeFocused();
      await expect(sidebar).toHaveJSProperty("scrollLeft", 0);
      expect(await scanAccessibility(page)).toEqual([]);
      const entries = sidebar.locator("a:visible, summary:visible, button:visible");
      await expect(entries).toContainText(["Projects", "Development cost report"]);
      for (const entry of await entries.all()) {
        await entry.focus();
        const fits = await entry.evaluate((el) => {
          const menu = el.closest("aside")!;
          const left = menu.getBoundingClientRect().left;
          const rect = el.getBoundingClientRect();
          return (
            rect.left >= left &&
            rect.right <= left + menu.clientWidth &&
            el.scrollWidth <= el.clientWidth &&
            menu.scrollLeft === 0
          );
        });
        expect(fits, (await entry.textContent()) ?? "").toBe(true);
      }
      await close.press("Enter");
      await expect(sidebar).toBeHidden();
    }
  }
});
