import { readFile, rm } from "node:fs/promises";
import {
  captureDirectory,
  captureFile,
  type MailKind,
} from "../../../src/modules/identity/mail-capture";
import { expect, type Locator, type Page, type Response, test as base } from "@playwright/test";
import { BASE_URL, E2E_PASSWORD } from "./env";
import { clearRateLimits } from "./test-db";

export { expect };

let nativePress: Locator["press"];

/** Use this only to check how a disabled control responds to a key. */
export async function pressDisabled(control: Locator, key: string) {
  await expect(control).toBeDisabled();
  await nativePress.call(control, key);
}

export const SESSION_COOKIE = "better-auth.session_token";

/**
 * The E2E test function. Before each test, it deletes the rate-limit counters. During each test,
 * it records each Content Security Policy violation. After each test, the list must be empty.
 */
export const test = base.extend<{ cspViolations: string[] }>({
  page: async ({ page }, provide) => {
    // All locators in this worker share a prototype, including those from other tabs.
    const prototype: Locator = Object.getPrototypeOf(page.locator("body"));
    nativePress = prototype.press;
    prototype.press = async function (key, options) {
      await expect(this).toBeEnabled({ timeout: options?.timeout });
      await nativePress.call(this, key, options);
    };
    try {
      await provide(page);
    } finally {
      prototype.press = nativePress;
    }
  },
  cspViolations: [
    async ({ page }, use) => {
      const context = page.context();
      await clearRateLimits();
      const violations: string[] = [];
      context.on("console", (message) => {
        if (/content security policy/i.test(message.text())) violations.push(message.text());
      });
      // Playwright adds this script through the browser protocol. The page CSP does not apply to it.
      await context.addInitScript(() => {
        document.addEventListener("securitypolicyviolation", (event) => {
          console.error(
            `Content Security Policy violation: ${event.violatedDirective} ${event.blockedURI}`,
          );
        });
      });
      await use(violations);
      expect(violations, "Content Security Policy violations").toEqual([]);
    },
    { auto: true },
  ],
});

export function expectSecurityHeaders(headers: Record<string, string>): void {
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["content-security-policy"]).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  expect(headers["strict-transport-security"]).toBeUndefined();
  expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  expect(headers["permissions-policy"]).toBe("camera=(), microphone=(), geolocation=()");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["cross-origin-opener-policy"]).toBe("same-origin");
}

/** Checks the production Content Security Policy of an HTML page response. */
export async function expectPageCsp(page: Page, response: Response | null): Promise<void> {
  expect(response, "page response").not.toBeNull();
  expectSecurityHeaders(response!.headers());
  const csp = response!.headers()["content-security-policy"];
  expect(csp, "Content-Security-Policy header").toBeDefined();
  const nonce = /script-src 'self' 'nonce-([A-Za-z0-9+/=]+)'/.exec(csp!)?.[1];
  expect(nonce, "script-src nonce").toBeDefined();
  expect(csp).toContain(`style-src 'self' 'nonce-${nonce}'`);
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).not.toContain("unsafe-eval");
  expect(csp).not.toContain("unsafe-inline");
  // Each inline script of the page has the nonce of this response.
  const inlineNonces = await page.evaluate(() =>
    Array.from(document.querySelectorAll("script:not([src])"), (script) =>
      script instanceof HTMLScriptElement ? script.nonce : "",
    ),
  );
  for (const value of inlineNonces) expect(value).toBe(nonce);
}

/** Fills the sign-up form and submits it. */
export async function submitRegistration(
  page: Page,
  user: { name: string; email: string },
): Promise<void> {
  await deleteCapturedMail("verify", user.email);
  await page.goto("/sign-up");
  await page.getByLabel("Name").fill(user.name);
  await page.getByLabel("Email").fill(user.email);
  await page.getByRole("button", { name: "Create account" }).click();
}

export function deleteCapturedMail(kind: MailKind, email: string) {
  return rm(captureFile(captureDirectory(BASE_URL), kind, email), { force: true });
}

export async function capturedMail(kind: MailKind, email: string): Promise<string> {
  const path = captureFile(captureDirectory(BASE_URL), kind, email);
  let value = "";
  await expect
    .poll(async () => {
      try {
        value = await readFile(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      return value !== "";
    })
    .toBe(true);
  return value;
}

export async function verifyEmail(
  page: Page,
  user: { name: string; email: string },
  link?: string,
): Promise<void> {
  await page.goto(link ?? (await capturedMail("verify", user.email)));
  await page.getByLabel("Name").fill(user.name);
  await page.getByLabel("New password").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page.getByRole("heading", { name: "Email verified" })).toBeVisible();
}

export async function signUp(page: Page, user: { name: string; email: string }): Promise<void> {
  await submitRegistration(page, user);
  await expect(page).toHaveURL("/check-your-email");
  await verifyEmail(page, user);
  await page.getByRole("link", { name: "Sign in" }).click();
  await signIn(page, user.email);
  await expect(page).toHaveURL("/app");
}

/** Fills the sign-in form and submits it. */
export async function signIn(page: Page, email: string, password = E2E_PASSWORD): Promise<void> {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** The page has no horizontal scroll. */
export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const size = await page.evaluate(() => ({
    scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(size.scrollWidth, "page scroll width").toBeLessThanOrEqual(size.clientWidth);
}
