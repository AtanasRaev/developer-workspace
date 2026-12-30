import { test } from "./fixtures";

// Playwright also takes a text snapshot on failure, even with screenshots off.
export function protectCredentials() {
  test.use({ trace: "off", screenshot: "off" });
  test.afterEach(async ({ page }) => {
    if (!page.isClosed())
      await page.evaluate(() => {
        const input = document.querySelector<HTMLInputElement>("#herdr-credential");
        if (input) input.value = "";
      });
  });
}
