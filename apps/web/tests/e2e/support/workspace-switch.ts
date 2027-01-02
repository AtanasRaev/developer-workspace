import type { CDPSession, Locator, Page } from "@playwright/test";
import { expect } from "./fixtures";

export const endpoint = /\/api\/v1\/workspaces\?/;
export const address = "/app/settings";

export async function picker(page: Page) {
  const session = await page.context().newCDPSession(page);
  const summary = page.locator('aside summary[aria-label^="Switch workspace"]');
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
    const x = box.x + Math.min(40, box.width / 2),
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

export async function startTouch(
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
