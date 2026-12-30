import type { Page } from "@playwright/test";

// Keep the server credential in the test process. Even a failure snapshot taken
// before teardown can only contain the marker sent to the browser.
export async function interceptEnrollment(page: Page, reply: "send" | "drop" = "send") {
  let credential = "";
  let marker = "";
  await page.route("**/herdr-devices", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const response = await route.fetch();
    try {
      if (response.status() !== 201) return await route.fulfill({ response });
      const json = await response.json();
      credential = json.data.credential;
      marker = "herdr1." + json.data.id + "." + "A".repeat(43);
      json.data.credential = marker;
      if (reply === "drop") await route.abort();
      else await route.fulfill({ response, json });
    } finally {
      await response.dispose();
    }
  });
  return () => ({ credential, marker });
}
