import type { Page } from "@playwright/test";
import { test as base } from "./fixtures";

// A minute refresh can still be in a route handler when the test ends.
// Keep handler errors visible until teardown, before Playwright disposes responses.
export const test = base.extend({
  page: async ({ page }, provide) => {
    await provide(page);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  },
});

// Keep both server timestamps on the date of the fixture.
export async function overviewClock(page: Page, initial: string, deviceOffsetMs?: number) {
  let time = initial;
  await page.clock.install({ time: new Date(Date.parse(initial) + (deviceOffsetMs ?? 0)) });
  await page.route(
    /\/workspaces\/[^/]+\/(timer|herdr-monitoring\?profiles=true)$/,
    async (route) => {
      const response = await route.fetch();
      if (!response.ok()) return route.fulfill({ response });
      const json = await response.json();
      json.data[route.request().url().endsWith("/timer") ? "serverNow" : "checkedAt"] = new Date(
        deviceOffsetMs === undefined
          ? time
          : (await page.evaluate(() => Date.now())) - deviceOffsetMs,
      ).toISOString();
      await route.fulfill({ response, json });
    },
  );
  return (value: string) => {
    time = value;
  };
}
