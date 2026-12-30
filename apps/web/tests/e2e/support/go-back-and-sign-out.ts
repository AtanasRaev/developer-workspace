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
  // A response can arrive before goBack finishes. Use the request start time
  // to exclude requests from the previous document, even on the same URL.
  const restored = page.goBack().then(() => page.evaluate(() => performance.timeOrigin));
  const session = page.waitForResponse(async (response) => {
    const request = response.request();
    return (
      response.url() === BASE_URL + "/api/v1/me" &&
      request.method() === "GET" &&
      request.frame() === page.mainFrame() &&
      response.ok() &&
      request.timing().startTime >= (await restored)
    );
  });
  await Promise.all([restored, session]);
  await options.check?.();
  if (options.signOut) {
    await options.signOut();
  } else {
    const headers = { origin: BASE_URL };
    expect((await page.request.post("/api/auth/sign-out", { headers, data: {} })).ok()).toBe(true);
  }
}
