import { beforeReady } from "./support/before-ready";
import type { APIRequestContext, APIResponse } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";
import { countSessions, seedE2eStripeBilling, setE2ePlatformRole } from "./support/test-db";

const methods = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"];

async function responseDetails(response: APIResponse) {
  const headers = response.headers();
  const nonce = headers["content-security-policy"]?.match(/'nonce-([^']+)'/)?.[1];
  // The HTTP date and CSP nonce change on each request.
  if (headers.date) headers.date = "<date>";
  if (nonce)
    headers["content-security-policy"] = headers["content-security-policy"]!.replaceAll(
      nonce,
      "<nonce>",
    );
  let body = await response.text();
  if (nonce) {
    body = body.replaceAll(nonce, "<nonce>");
    // Next.js puts the original request URL in its client router data, also on an unknown page.
    const { pathname, search } = new URL(response.url());
    const canonicalUrl = JSON.stringify((pathname + search).split("/"));
    const routerData = JSON.stringify(`"c":${canonicalUrl},`).slice(1, -1);
    body = body.replace(routerData, String.raw`\"c\":[],`);
  }
  if (headers["content-type"]?.startsWith("text/x-component")) {
    // Flight gives the viewport and metadata elements fresh React keys on each request.
    body = body.replace(
      /(\["\$","\$L[0-9a-f]+",")[A-Za-z0-9_-]{21}([vm]",\{"children":)/g,
      "$1<id>$2",
    );
  }
  return { status: response.status(), headers, body };
}

async function expectUnknownAdminRoutes(
  request: APIRequestContext,
  userPath = "/admin/users/00000000-0000-4000-8000-000000000033",
) {
  const headers = {
    accept: "text/html",
    "x-request-id": "d6b95ea1-7842-4c64-b175-e3a920604559",
  };
  for (const method of methods) {
    const options = { method, headers, maxRedirects: 0 };
    const unknownApi = await responseDetails(
      await request.fetch("/api/v1/missing-admin-route", options),
    );
    expect(unknownApi.status).toBe(404);
    for (const path of [
      "/api/v1/admin/users?limit=0",
      "/api/v1/admin/users/invalid/grants?cursor=abc",
      "/api/v1/admin/users/invalid/grants/invalid",
      "/api/v1/admin/missing",
      "/api/v1/admin/feedback?limit=0",
      "/api/v1/admin/feedback/invalid",
    ]) {
      expect(
        await responseDetails(await request.fetch(path, options)),
        `${method} ${path}`,
      ).toEqual(unknownApi);
    }

    for (const path of ["/admin", userPath, "/admin/feedback", "/admin/feedback/invalid"]) {
      const missingPath = path.replace(/^\/admin/, "/missing-page");
      const missingRedirect = await request.fetch(`${missingPath}/`, options);
      expect(missingRedirect.status()).toBe(308);
      expect(missingRedirect.headers().location).toBe(missingPath);
      const redirectCsp = missingRedirect.headers()["content-security-policy"];
      expect(redirectCsp).toContain("default-src 'none'");
      const redirect = await request.fetch(`${path}/`, options);
      expect(redirect.status(), `${method} ${path}/`).toBe(missingRedirect.status());
      expect(redirect.headers().location).toBe(path);
      expect(redirect.headers()["content-security-policy"]).toBe(redirectCsp);

      const unknownPage = await responseDetails(await request.fetch(missingPath, options));
      expect(unknownPage.status).toBe(404);
      if (method === "GET") {
        expect(unknownPage.body).toContain("<h1");
        expect(unknownPage.body).toContain("<title>");
        expect(unknownPage.body).not.toContain("Platform administration");
      }
      expect(
        await responseDetails(await request.fetch(path, options)),
        `${method} ${path}`,
      ).toEqual(unknownPage);
    }
  }
  const flight = { headers: { ...headers, rsc: "1" }, maxRedirects: 0 };
  const unknownFlight = await responseDetails(await request.get("/missing-page/other", flight));
  expect(unknownFlight.status).toBe(404);
  expect(unknownFlight.headers["content-type"]).toContain("text/x-component");
  for (const path of ["/admin", userPath, "/admin/feedback", "/admin/feedback/invalid"]) {
    expect(await responseDetails(await request.get(path, flight)), `flight GET ${path}`).toEqual(
      unknownFlight,
    );
  }
  const unknownJson = await responseDetails(
    await request.get("/api/v1/missing-admin-route?_rsc", flight),
  );
  expect(unknownJson.status).toBe(404);
  expect(unknownJson.headers["content-type"]).toContain("application/json");
  expect(await responseDetails(await request.get("/api/v1/admin/users?_rsc", flight))).toEqual(
    unknownJson,
  );
}

test("a platform admin can grant and revoke Pro and the recipient can see the plan", async ({
  browser,
  page,
}) => {
  await expectUnknownAdminRoutes(page.request);

  await signUp(page, E2E_USERS.planRecipient);
  await expectUnknownAdminRoutes(page.request);
  await page.goto("/app/settings?tab=billing");
  await expect(page.getByRole("definition").filter({ hasText: /^Free$/ })).toBeVisible();
  const billing = page.getByRole("region", { name: "Billing" });
  await expect(billing.getByText("Free plan", { exact: true })).toBeVisible();
  await expect(billing.getByRole("button", { name: "Upgrade to Pro" })).toHaveCount(0);
  await expect(billing.getByRole("button", { name: "Manage billing" })).toHaveCount(0);

  const context = await browser.newContext({ baseURL: BASE_URL });
  try {
    const admin = await context.newPage();
    await signUp(admin, E2E_USERS.platformAdmin);
    await setE2ePlatformRole("ADMIN");
    const forwarded = { headers: { authorization: "Basic Zml4dHVyZTpyZWxheQ==" } };
    expect((await admin.request.get("/admin", forwarded)).status()).toBe(200);
    expect((await admin.request.get("/api/v1/admin/users", forwarded)).status()).toBe(404);
    await admin.goto("/app/settings?tab=billing");
    await expect(admin.getByRole("link", { name: "Platform administration" })).toBeVisible();
    const adminResponse = await admin.goto("/admin/");
    const adminRedirect = await adminResponse?.request().redirectedFrom()?.response();
    expect(adminRedirect?.status()).toBe(308);
    expect(adminResponse?.status()).toBe(200);
    await expect(admin).toHaveURL("/admin");
    await expectPageCsp(admin, adminResponse);
    await expect(admin).toHaveTitle("Platform administration · DevAxis");
    await admin.getByLabel("Email prefix").fill("E2E-PLAN-RECIPIENT");
    await admin.getByRole("button", { name: "Search users" }).click();
    await expect(admin.getByRole("listitem")).toHaveCount(1);
    expect(await scanAccessibility(admin)).toEqual([]);
    await admin.setViewportSize({ width: 320, height: 680 });
    await expectNoHorizontalScroll(admin);
    await admin.getByRole("link", { name: E2E_USERS.planRecipient.email }).click();
    await expect(admin.getByRole("heading", { name: "Plan Recipient" })).toBeVisible();
    await expect(admin).toHaveTitle("User details · DevAxis");
    await beforeReady(admin, admin.url(), async () => {
      await expect(admin.getByRole("button", { name: "Grant plan" })).toBeDisabled();
      await admin.getByLabel("Reason").fill("Beta access");
      await admin.getByLabel("Reason").press("Enter");
    });
    const until = new Date(Date.now() + 86_400_000).toISOString().slice(0, 16);
    await admin.getByLabel("End date and time (UTC, optional)").fill(until);
    await expect(admin.getByLabel("Reason")).toHaveValue("Beta access");
    expect(await scanAccessibility(admin)).toEqual([]);
    await expectNoHorizontalScroll(admin);
    await admin.getByRole("button", { name: "Grant plan" }).click();
    await expect(admin.getByRole("definition").filter({ hasText: /Pro until/ })).toBeVisible();
    await expect(admin.getByText("Beta access")).toBeVisible();
    await expect(admin.getByText("ADMIN_GRANT", { exact: true })).toBeVisible();

    await page.reload();
    await expect(page.getByRole("definition").filter({ hasText: /Pro until/ })).toBeVisible();
    await expect(billing.getByText("Admin grant", { exact: true })).toBeVisible();
    const userPath = new URL(admin.url()).pathname;
    expect((await page.goto(userPath))?.status()).toBe(404);

    await admin.getByRole("button", { name: "Revoke grant" }).click();
    await expect(admin.getByText(/^Revoked \d{4}-/)).toBeVisible();
    await expect(admin.getByRole("definition").filter({ hasText: /^Free$/ })).toBeVisible();
    await page.goto("/app/settings?tab=billing");
    await expect(page.getByRole("definition").filter({ hasText: /^Free$/ })).toBeVisible();
    await seedE2eStripeBilling("planRecipient", true);
    await page.reload();
    await expect(billing.getByText("Stripe subscription", { exact: true })).toBeVisible();
    await expect(billing.getByText("Active", { exact: true })).toBeVisible();
    await expect(billing.getByText("2027-01-15 12:30 UTC", { exact: true })).toBeVisible();
    await expect(billing.getByRole("button", { name: "Manage billing" })).toHaveCount(0);
    await admin.reload();
    await expect(admin.getByText("STRIPE", { exact: true })).toBeVisible();
    await expect(admin.getByText("Stripe", { exact: true })).toBeVisible();
    await expect(admin.getByRole("button", { name: "Revoke grant" })).toHaveCount(0);
    await admin.getByLabel("End date and time (UTC, optional)").fill(until);
    await admin.getByLabel("Reason").fill("Timed admin access");
    await admin.getByRole("button", { name: "Grant plan" }).click();
    await expect(admin.getByText("Timed admin access")).toBeVisible();
    await expect(admin.getByRole("definition").filter({ hasText: /^Pro$/ })).toBeVisible();
    await expect(admin.getByRole("definition").filter({ hasText: /Pro until/ })).toHaveCount(0);
    await page.reload();
    await expect(billing.getByText("Admin grant", { exact: true })).toBeVisible();
    await expect(billing.getByRole("definition").filter({ hasText: /Pro until/ })).toHaveCount(0);
    await setE2ePlatformRole("USER");
    expect(await countSessions(E2E_USERS.platformAdmin.email)).toBeGreaterThan(0);
    await expectUnknownAdminRoutes(admin.request, userPath);
  } finally {
    await context.close();
  }
});
