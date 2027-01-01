import type { Page, Route } from "@playwright/test";
export async function beforeReady(page: Page, path: string, inspect: () => Promise<void>) {
  let start!: () => void;
  const scripts = new Promise<void>((resolve) => {
    start = resolve;
  });
  async function wait(route: Route) {
    await scripts;
    await route.continue();
  }
  await page.route("**/_next/static/**/*.js*", wait);
  try {
    await page.goto(path, { waitUntil: "commit" });
    await inspect();
  } finally {
    start();
    await page.waitForLoadState("load");
    await page.unroute("**/_next/static/**/*.js*", wait);
  }
}
