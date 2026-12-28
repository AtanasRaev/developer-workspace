import type { Page } from "@playwright/test";

// Expire only 30-second request deadlines, after the test has held the response.
export async function controlDeadline(page: Page) {
  await page.evaluate(() => {
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = (ms) => {
      if (ms !== 30_000) return timeout(ms);
      const controller = new AbortController();
      window.addEventListener(
        "expire-request",
        () => controller.abort(new DOMException("Timed out", "TimeoutError")),
        { once: true },
      );
      return controller.signal;
    };
  });
  return () => page.evaluate(() => window.dispatchEvent(new Event("expire-request")));
}
