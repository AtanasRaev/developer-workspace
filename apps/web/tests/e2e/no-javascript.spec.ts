import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { type Page, request as playwrightRequest } from "@playwright/test";
import { beforeReady } from "./support/before-ready";
import { BASE_URL, E2E_USERS, serverLogFile } from "./support/env";
import { capturedMail, deleteCapturedMail, expect, SESSION_COOKIE, test } from "./support/fixtures";
import { countSessions, countUsers, deleteE2eUsers } from "./support/test-db";

/**
 * A native form submission (scripts off, or before hydration) must fail safely: the browser sends
 * a POST to the page itself. Next.js renders the page again. The app ignores the body. No
 * account, no session, and the credentials are not in a URL, a response header, a response body or
 * the server log.
 */

const USER = E2E_USERS.noScript;
/** A synthetic password for these tests only. It is not a secret. */
const PASSWORD = randomBytes(24).toString("base64url");
const NO_SCRIPT_MESSAGE =
  "This form needs JavaScript. Turn on JavaScript in your browser, then reload the page.";

/** The values that must not occur outside the request body, also in URL-encoded form. */
const SENSITIVE = [
  USER.email,
  encodeURIComponent(USER.email),
  PASSWORD,
  encodeURIComponent(PASSWORD),
  "test-token",
];

function expectNoCredentials(text: string, label: string): void {
  for (const value of SENSITIVE)
    expect(text.includes(value), `${label} has a credential`).toBe(false);
}

/**
 * Records each request URL, each redirect `Location` and all response headers (names and values,
 * also `Set-Cookie` and repeated headers) of the page.
 */
function recordTraffic(page: Page): {
  urls: string[];
  locations: string[];
  headers: Promise<string>[];
} {
  const traffic = {
    urls: [] as string[],
    locations: [] as string[],
    headers: [] as Promise<string>[],
  };
  page.on("response", (response) => {
    traffic.urls.push(response.url());
    const location = response.headers()["location"];
    if (location !== undefined) traffic.locations.push(location);
    traffic.headers.push(
      response
        .headersArray()
        .then((headers) => headers.map(({ name, value }) => `${name}: ${value}`).join("\n"))
        // The page can close before Playwright reads the headers of a late response.
        .catch(() => ""),
    );
  });
  page.on("request", (request) => traffic.urls.push(request.url()));
  return traffic;
}

/** The time to wait for the native POST. Without it, the test fails with a clear message. */
const POST_TIMEOUT_MS = 15_000;

interface FormCase {
  path: string;
  api: string;
  submitLabel: string;
  fields: Record<string, string>;
  link?: string;
}

const FORMS: FormCase[] = [
  {
    path: "/sign-up",
    api: "sign-up/email",
    submitLabel: "Create account",
    fields: { name: USER.name, email: USER.email },
  },
  {
    path: "/sign-in",
    api: "sign-in/email",
    submitLabel: "Sign in",
    fields: { email: USER.email, password: PASSWORD },
  },
  {
    path: "/check-your-email",
    api: "send-verification-email",
    submitLabel: "Resend verification email",
    fields: { email: USER.email },
  },
  {
    path: "/forgot-password",
    api: "request-password-reset",
    submitLabel: "Send reset link",
    fields: { email: USER.email },
  },
  {
    path: "/reset-password",
    api: "reset-password",
    submitLabel: "Reset password",
    fields: { newPassword: PASSWORD },
    link: "reset",
  },
  {
    path: "/verify-email",
    api: "verify-email",
    submitLabel: "Set password",
    fields: { name: USER.name, newPassword: PASSWORD },
    link: "verification",
  },
];

function address(form: FormCase) {
  return form.path + (form.link ? "#token=test-token" : "");
}

async function checkNotice(page: Page, form: FormCase) {
  await expect(
    page.getByText(`Open your ${form.link} link in a browser with JavaScript enabled.`),
  ).toBeVisible();
  await expect(page.locator("form")).toHaveCount(0);
}

async function fill(page: Page, form: FormCase) {
  for (const [name, value] of Object.entries(form.fields)) {
    await page.locator(`input[name="${name}"]`).fill(value);
  }
}

async function earlyEnter(page: Page, form: FormCase) {
  await expect(page.getByRole("button", { name: form.submitLabel, exact: true })).toBeDisabled();
  await fill(page, form);
  await page.keyboard.press("Enter");
  for (const [name, value] of Object.entries(form.fields)) {
    await expect(page.locator(`input[name="${name}"]`)).toHaveValue(value);
  }
  expectNoCredentials(await page.title(), "page title");
}

/** Creates the account through the API in a separate request context (no browser cookie). */
async function createAccount(): Promise<void> {
  const api = await playwrightRequest.newContext({ baseURL: BASE_URL });
  try {
    await deleteCapturedMail("verify", USER.email);
    const response = await api.post("/api/auth/sign-up/email", {
      data: { name: USER.name, email: USER.email },
      headers: { origin: BASE_URL },
    });
    expect(response.status(), "sign-up through the API").toBe(200);
    const link = new URL(await capturedMail("verify", USER.email));
    const token = new URLSearchParams(link.hash.slice(1)).get("token");
    const verified = await api.post("/api/auth/verify-email", {
      data: { token, name: USER.name, newPassword: PASSWORD },
      headers: { origin: BASE_URL },
    });
    expect(verified.status(), "activation through the API").toBe(200);
  } finally {
    await api.dispose();
  }
}

/**
 * The page has the fixed notice in a `<noscript>` element. Chromium does not show `<noscript>`
 * content when Playwright turns scripts off (it turns off script execution, not the HTML parser
 * flag). Thus the test checks the element text, not its visibility. A browser with JavaScript
 * turned off in its settings shows the notice.
 */
async function expectNoScriptNotice(page: Page): Promise<void> {
  const notice = page.locator("form noscript");
  await expect(notice).toHaveCount(1);
  expect(await notice.textContent()).toContain(NO_SCRIPT_MESSAGE);
}

/** Fills the form, submits it natively and checks that the submission failed safely. */
async function submitNatively(page: Page, form: FormCase): Promise<void> {
  const traffic = recordTraffic(page);
  const first = await page.goto(address(form));
  expect(first?.status()).toBe(200);
  if (form.link) {
    await expect(page.getByRole("button", { name: form.submitLabel })).toBeEnabled();
    await fill(page, form);
  } else {
    await expectNoScriptNotice(page);
    await earlyEnter(page, form);
  }

  const [response] = await Promise.all([
    page
      .waitForResponse(
        (r) => r.request().method() === "POST" && r.request().resourceType() === "document",
        { timeout: POST_TIMEOUT_MS },
      )
      .catch(() => {
        throw new Error(
          `The ${form.path} form did not send a native POST within ${POST_TIMEOUT_MS} ms. ` +
            'Check method="post" and action on the form (src/components/auth/auth-form.tsx).',
        );
      }),
    page.waitForEvent("framenavigated", (frame) => frame === page.mainFrame()),
    page.locator("form").evaluate((element: HTMLFormElement) => element.submit()),
  ]);
  await page.waitForLoadState("load");

  // The browser sent the values in the body of a POST to the page itself.
  const sent = response.request();
  expect(sent.url()).toBe(`${BASE_URL}${form.path}`);
  expect(sent.headers()["content-type"]).toBe("application/x-www-form-urlencoded");
  const fields = new URLSearchParams(sent.postData() ?? "");
  expect(Object.fromEntries(fields)).toEqual(form.fields);
  expect(fields.get("password")).toBe(form.path === "/sign-in" ? PASSWORD : null);

  // Next.js rendered the page again: no redirect, the same URL, the Content Security Policy.
  expect(response.status()).toBe(200);
  expect(response.headers()["location"]).toBeUndefined();
  expect(response.headers()["content-security-policy"]).toMatch(/script-src 'self' 'nonce-/);
  expect(page.url()).toBe(`${BASE_URL}${form.path}`);
  const body = await response.text();
  expectNoCredentials(body, "response body");
  expectNoCredentials(await page.title(), "response title");
  if (form.link) await expect(page.locator("form")).toHaveCount(0);
  else {
    expect(body).toContain(`<noscript>`);
    expect(body).toContain(NO_SCRIPT_MESSAGE);
    await expect(page.getByLabel("Email")).toHaveValue("");
    const password = page.getByLabel("Password", { exact: true });
    if (form.path === "/sign-in") await expect(password).toHaveValue("");
    else await expect(password).toHaveCount(0);
    await expectNoScriptNotice(page);
  }
  for (const url of traffic.urls) expectNoCredentials(url, "request URL");
  for (const location of traffic.locations) expectNoCredentials(location, "Location header");
  const headerBlocks = await Promise.all(traffic.headers);
  expect(headerBlocks.join("").length, "response headers are recorded").toBeGreaterThan(0);
  for (const block of headerBlocks) expectNoCredentials(block, "response header");
  expect(traffic.urls.length).toBeGreaterThan(0);
  // The page did not call the authentication API.
  expect(traffic.urls.filter((url) => new URL(url).pathname.startsWith("/api/auth"))).toEqual([]);
  const serverLog = readFileSync(serverLogFile(), "utf8");
  expect(serverLog.length, "server log is captured").toBeGreaterThan(0);
  expectNoCredentials(serverLog, "server log");
}

for (const mode of ["scripts off", "before hydration"] as const) {
  test.describe(`native form submission (${mode})`, () => {
    test.beforeEach(async () => {
      await deleteE2eUsers([USER.email]);
    });
    if (mode === "scripts off") {
      test.use({ javaScriptEnabled: false });
    } else {
      // Scripts are on, but the app scripts do not load. React never hydrates the form.
      test.beforeEach(async ({ page }) => {
        await page.route("**/_next/static/**/*.js*", (route) => route.abort());
      });
    }

    test("sign-up creates no account and no session", async ({ page, context }) => {
      await submitNatively(page, FORMS[0]!);
      expect(await countUsers(USER.email)).toBe(0);
      expect((await context.cookies()).some((c) => c.name === SESSION_COOKIE)).toBe(false);
    });

    test("sign-in creates no session", async ({ page, context }) => {
      // With an account, a sign-in that the server processed would create a session.
      await createAccount();
      const sessionsBefore = await countSessions(USER.email);
      await submitNatively(page, FORMS[1]!);
      expect(await countSessions(USER.email)).toBe(sessionsBefore);
      expect((await context.cookies()).some((c) => c.name === SESSION_COOKIE)).toBe(false);
    });

    for (const form of FORMS.slice(2)) {
      test(form.path, async ({ page }) => {
        if (form.link) {
          await page.goto(address(form));
          await checkNotice(page, form);
        } else await submitNatively(page, form);
      });
    }

    test.afterAll(async () => {
      await deleteE2eUsers([USER.email]);
    });
  });
}

for (const form of FORMS) {
  if (form.link)
    test(`${form.path} protects a direct native POST after activation`, async ({ page }) => {
      await submitNatively(page, form);
    });

  test(`${form.path} accepts Enter once as soon as the form is ready`, async ({ page }) => {
    const button = page.getByRole("button", { name: form.submitLabel, exact: true });
    const sends: string[] = [];
    await page.route("**/api/auth/**", async (route) => {
      const request = route.request();
      sends.push(request.method() + " " + new URL(request.url()).pathname);
      expect(request.postDataJSON()).toEqual(
        form.link ? { ...form.fields, token: "test-token" } : form.fields,
      );
      await route.fulfill({ status: 400, json: {} });
    });
    let position: Awaited<ReturnType<typeof button.boundingBox>> | undefined;
    await beforeReady(page, address(form), async () => {
      if (form.link) return checkNotice(page, form);
      await earlyEnter(page, form);
      position = await button.boundingBox();
    });
    await expect(button).toBeEnabled();
    if (form.link) await fill(page, form);
    else expect(await button.boundingBox()).toEqual(position);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert").and(page.locator("#auth-form-error"))).toBeFocused();
    expect(sends).toEqual(["POST /api/auth/" + form.api]);
  });
}
