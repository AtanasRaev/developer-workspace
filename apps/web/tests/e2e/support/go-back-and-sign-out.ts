import type { Page } from "@playwright/test";
import { BASE_URL } from "./env";
import { expect } from "./fixtures";

export async function goBackAndSignOut(
  page: Page,
  options: {
    check?: () => Promise<void>;
    signOut?: () => Promise<void>;
  } = {},
) {
  await page.evaluate(() => {
    Object.assign(window, { beforeBack: true });
  });
  await page.goBack();

  // Back can finish before the browser replaces the document.
  await expect
    .poll(async () => {
      try {
        return await page.evaluate((url) => {
          if ("beforeBack" in window) return "Old document still there";
          let entries = performance.getEntriesByType("resource");
          // With page.clock installed, only the observer can read the resource buffer.
          if (!entries.length) {
            const observer = new PerformanceObserver(() => {});
            observer.observe({ type: "resource", buffered: true });
            entries = observer.takeRecords();
            observer.disconnect();
          }
          const checks = entries.filter(
            (entry) => entry.name === url,
          ) as PerformanceResourceTiming[];
          if (!checks.length) return "No session check";
          if (checks.some((check) => check.responseStatus === 200)) return "Session status 200";
          return `Session status ${checks.at(-1)!.responseStatus}`;
        }, BASE_URL + "/api/v1/me");
      } catch (error) {
        if (error instanceof Error && error.message.includes("Execution context was destroyed")) {
          return "Document changed";
        }
        throw error;
      }
    })
    .toBe("Session status 200");
  await options.check?.();
  if (options.signOut) {
    await options.signOut();
  } else {
    const headers = { origin: BASE_URL };
    expect((await page.request.post("/api/auth/sign-out", { headers, data: {} })).ok()).toBe(true);
  }
}
