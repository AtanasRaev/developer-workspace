import { randomUUID } from "node:crypto";
import type { Locator } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, signUp, test } from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";

async function aligned(control: Locator, toggle = false) {
  const hint = toggle
    ? control.locator("..").locator("button + span")
    : control.locator(".sidebar-label");
  await expect(hint).toHaveCSS("position", "fixed");
  await expect
    .poll(async () => {
      const rect = (await control.boundingBox())!;
      const label = (await hint.boundingBox())!;
      const height = await control.page().evaluate(() => document.documentElement.clientHeight);
      const center = rect.y + (rect.height - label.height) / 2;
      return Math.abs(label.y - Math.max(0, Math.min(center, height - label.height)));
    })
    .toBeLessThan(1);
  await expect(hint).toBeInViewport({ ratio: 1 });
}

test("Collapsed hints follow the control at both edges, on scroll and on resize", async ({
  page,
  browser,
}) => {
  await signUp(page, E2E_USERS.shellHints);
  const team = await page.request.post("/api/v1/workspaces", {
    headers: { origin: BASE_URL },
    data: { name: "Sidebar", creationKey: randomUUID() },
  });
  expect(team.status()).toBe(201);
  const path = "/app/workspaces/" + (await team.json()).data.id + "/projects";
  await page.setViewportSize({ width: 1280, height: 520 });
  await page.goto(path);
  const sidebar = page.locator("aside");
  await expect(sidebar.getByRole("button", { name: "Collapse sidebar" })).toBeEnabled();
  // Track only listeners attached during this interaction.
  const counts = await page.evaluateHandle(() => {
    const scroll = new Set<EventListenerOrEventListenerObject>();
    const resize = new Set<EventListenerOrEventListenerObject>();
    const add = window.addEventListener;
    const remove = window.removeEventListener;
    window.addEventListener = function (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (type === "scroll") scroll.add(listener);
      if (type === "resize") resize.add(listener);
      add.call(window, type, listener, options);
    };
    window.removeEventListener = function (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions,
    ) {
      if (type === "scroll") scroll.delete(listener);
      if (type === "resize") resize.delete(listener);
      remove.call(window, type, listener, options);
    };
    return () => [scroll.size, resize.size];
  });
  await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
  const toggle = sidebar.getByRole("button", { name: "Expand sidebar" });
  await toggle.hover();
  await aligned(toggle, true);
  await expect.poll(() => counts.evaluate((read) => read())).toEqual([1, 1]);
  await page.mouse.move(400, 10);
  await toggle.press("Escape");
  await expect.poll(() => counts.evaluate((read) => read())).toEqual([0, 0]);
  await sidebar.locator('summary[aria-label^="Switch workspace"]').hover();
  await aligned(sidebar.locator('summary[aria-label^="Switch workspace"]'));
  const account = sidebar.getByRole("link", { name: "Settings" });
  const signOut = sidebar.locator(".sidebar-profile summary");
  const time = sidebar.getByRole("link", { name: "Time tracking" });
  for (const fontSize of ["100%", "200%"]) {
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, fontSize);
    await sidebar.evaluate((el) => (el.scrollTop = el.scrollHeight));
    for (const target of [account, signOut]) {
      await target.hover();
      await aligned(target);
    }
    await page.mouse.move(400, 10);
    await sidebar.getByRole("link", { name: "Team", exact: true }).press("Tab");
    await expect(account).toBeFocused();
    await aligned(account);
    // The single Team link puts Settings closer to the top.
    await page.setViewportSize({ width: 1280, height: 450 });
    await account.evaluate((el) =>
      el.closest("aside")!.scrollBy(0, el.getBoundingClientRect().top - 440),
    );
    await expect.poll(async () => (await account.boundingBox())!.y).toBeCloseTo(440, 0);
    await aligned(account);
    await page.setViewportSize({ width: 1280, height: 640 });
    await aligned(account);
    await page.setViewportSize({ width: 1280, height: 520 });
    await aligned(account);
    // The shorter navigation needs a smaller viewport to scroll Time past the top.
    await page.setViewportSize({ width: 1280, height: 300 });
    await time.focus();
    await time.evaluate((el) =>
      el.closest("aside")!.scrollBy(0, el.getBoundingClientRect().top + 18),
    );
    await expect.poll(async () => (await time.boundingBox())!.y).toBeCloseTo(-18, 0);
    await aligned(time);
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.evaluate(async () => {
        const transitions = document
          .getAnimations()
          .filter((animation) => animation instanceof CSSTransition);
        await Promise.allSettled(transitions.map((animation) => animation.finished));
      });
      expect(await scanAccessibility(page)).toEqual([]);
    }
    await page.setViewportSize({ width: 1280, height: 520 });
  }

  const off = await browser.newPage({
    javaScriptEnabled: false,
    baseURL: BASE_URL,
    storageState: await page.context().storageState(),
  });
  try {
    await off.goto(path);
    await expect(off.locator("aside")).toHaveAttribute("data-collapsed", "true");
    const label = off.getByRole("link", { name: "Time tracking" }).locator(".sidebar-label");
    await expect(label).toHaveCSS("position", "static");
    expect((await label.boundingBox())!.width).toBeGreaterThan(40);
  } finally {
    await off.close();
  }
});
