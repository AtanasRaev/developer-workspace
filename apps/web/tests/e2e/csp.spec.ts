import { expect, expectPageCsp, test } from "./support/fixtures";

// /app is checked signed in by auth-flow.spec.ts. The fixture fails a test on each violation.
for (const path of ["/", "/sign-in", "/sign-up", "/not-a-page"]) {
  test(`${path} has the Content Security Policy and no violations`, async ({ page }) => {
    const response = await page.goto(path);
    expect(response?.status()).toBe(path === "/not-a-page" ? 404 : 200);
    await expectPageCsp(page, response);
    await page.waitForLoadState("networkidle");
  });
}
