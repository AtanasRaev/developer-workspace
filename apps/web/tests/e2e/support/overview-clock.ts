import type { Page } from "@playwright/test";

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
