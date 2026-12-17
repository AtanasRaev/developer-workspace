import { expect, expectPageCsp, expectSecurityHeaders, test } from "./support/fixtures";

// /app is checked signed in by auth-flow.spec.ts. The fixture fails a test on each violation.
for (const path of ["/", "/sign-in", "/sign-up", "/not-a-page"]) {
  test(`${path} has the Content Security Policy and no violations`, async ({ page }) => {
    const response = await page.goto(path);
    expect(response?.status()).toBe(path === "/not-a-page" ? 404 : 200);
    await expectPageCsp(page, response);
    await page.waitForLoadState("networkidle");
  });
}

test("API successes, errors, and app redirects send the restrictive policy", async ({
  request,
}) => {
  for (const [path, status] of [
    ["/api/v1/health", 200],
    ["/api/v1/me", 401],
    ["/api/v1/unknown", 404],
    ["/api/auth/get-session", 200],
    ["/app", 307],
    ["/api/v1/health/", 308],
  ] as const) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(status);
    expectSecurityHeaders(response.headers());
    expect(response.headers()["content-security-policy"]).toContain("default-src 'none'");
    if (status === 308) {
      expect(new URL(response.headers().location!, response.url()).pathname).toBe("/api/v1/health");
    }
  }
});

test("authentication rejects oversized JSON with a fixed 413", async ({ request, baseURL }) => {
  const response = await request.post("/api/auth/sign-in/email", {
    data: { email: "fixture@example.test", password: "x".repeat(4096) },
    headers: { origin: baseURL! },
  });
  expect(response.status()).toBe(413);
  expectSecurityHeaders(response.headers());
  expect(await response.json()).toEqual({
    code: "PAYLOAD_TOO_LARGE",
    message: "The request body is too large.",
  });
});
