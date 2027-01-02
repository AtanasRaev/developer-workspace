import { menuItem } from "./support/frame";
import type { Page } from "@playwright/test";
import { personalOverview } from "./support/overview";
import { BASE_URL, E2E_PASSWORD, E2E_USERS } from "./support/env";
import {
  capturedMail,
  deleteCapturedMail,
  expect,
  expectPageCsp,
  SESSION_COOKIE,
  signIn,
  signUp,
  submitRegistration,
  test,
  verifyEmail,
} from "./support/fixtures";
import { pressEnabled } from "./support/press-enabled";
import { countUsers, withTestDatabase } from "./support/test-db";

const USER = E2E_USERS.flow;
const invalidLink = "This link is invalid, expired or already used. Request a new link.";

async function checkLinkError(page: Page, submit: string) {
  const password = page.getByLabel("New password");
  const message = page.getByText(invalidLink, { exact: true });
  await password.fill("short");
  await page.getByRole("button", { name: submit }).click();
  await expect(password).toBeFocused();
  await expect(message).toHaveCount(1);
  await expect(page.locator("form [role=alert]")).toHaveCount(2);
  await expect(password).toHaveAccessibleDescription(/Request a new link/);
  await password.fill(E2E_PASSWORD);
  await expect(password).not.toHaveAttribute("aria-invalid");
  await expect(page.locator("form [role=alert]")).toHaveText([invalidLink]);
}

// These tests use the account created by the first test.
test.describe("one account", () => {
  test.describe.configure({ mode: "serial" });

  test("sign up, see the overview, sign out and sign in again", async ({
    page,
    context,
    browser,
  }) => {
    await expectPageCsp(page, await page.goto("/"));
    await page.getByRole("link", { name: "Create account" }).click();
    await expect(page).toHaveURL("/sign-up");

    const other = await browser.newContext({ baseURL: BASE_URL });
    const firstPassword = `${E2E_PASSWORD}-first`;
    await deleteCapturedMail("verify", USER.email);
    const firstRegistration = await other.request.post("/api/auth/sign-up/email", {
      data: { email: USER.email, name: "First registration", password: firstPassword },
    });
    expect(firstRegistration.ok()).toBe(true);
    const firstLink = await capturedMail("verify", USER.email);

    await submitRegistration(page, USER);
    await expect(page).toHaveURL("/check-your-email");
    expect((await context.cookies()).some((cookie) => cookie.name === SESSION_COOKIE)).toBe(false);

    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    const beforeActivation = await page.getByRole("main").innerText();
    const registrationLink = await capturedMail("verify", USER.email);
    expect(registrationLink).not.toBe(firstLink);
    const old = await context.newPage();
    await old.goto(registrationLink);
    await old.getByLabel("Name").fill(USER.name);
    await old.getByLabel("New password").fill(E2E_PASSWORD);
    await deleteCapturedMail("verify", USER.email);
    await page.getByLabel("Email").fill(USER.email);
    await page.getByRole("button", { name: "Resend verification email" }).click();
    const replacement = await capturedMail("verify", USER.email);
    expect(replacement).not.toBe(registrationLink);
    await old.getByRole("button", { name: "Set password" }).click();
    await expect(old.locator("#auth-form-error")).toHaveText(invalidLink);
    await expect(old.locator("#auth-form-error")).toBeFocused();
    await checkLinkError(old, "Set password");
    await expect(old.getByRole("link", { name: "Request a new link" })).toHaveAttribute(
      "href",
      "/check-your-email",
    );
    await verifyEmail(page, USER, replacement);
    await old.goto("about:blank");
    await old.goto(replacement);
    await old.getByLabel("Name").fill(USER.name);
    await old.getByLabel("New password").fill(firstPassword);
    await old.getByRole("button", { name: "Set password" }).click();
    await expect(old.locator("#auth-form-error")).toHaveText(invalidLink);
    await old.close();
    expect((await context.cookies()).some((cookie) => cookie.name === SESSION_COOKIE)).toBe(false);
    const previousPassword = await other.request.post("/api/auth/sign-in/email", {
      data: { email: USER.email, password: firstPassword },
    });
    expect(previousPassword.status()).toBe(401);
    const existing = await other.newPage();
    await submitRegistration(existing, USER);
    await expect(existing).toHaveURL("/check-your-email");
    await expect(existing.getByRole("main")).toHaveText(beforeActivation, { useInnerText: true });
    await other.close();
    await page.getByRole("link", { name: "Sign in" }).click();
    await signIn(page, USER.email);
    await expect(page).toHaveURL("/app");
    await personalOverview(page, USER.name);
    const signedIn = await context.newPage();
    for (const path of ["/", "/sign-up", "/sign-in"]) {
      await signedIn.goto(path);
      await expect(signedIn).toHaveURL(path);
      await expect(signedIn.locator("form")).toHaveCount(0);
      await expect(signedIn.getByRole("link", { name: "Go to app" })).toHaveAttribute(
        "href",
        "/app",
      );
    }
    await signedIn.close();
    // The server wrote the account to the guarded test database (not to another database).
    expect(await countUsers(USER.email)).toBe(1);
    await expectPageCsp(page, await page.reload());

    const session = (await context.cookies()).find((cookie) => cookie.name === SESSION_COOKIE);
    expect(session, "session cookie after sign-in").toBeDefined();

    await (await menuItem(page, "Sign out")).click();
    await expect(page).toHaveURL("/sign-in");
    expect((await context.cookies()).some((cookie) => cookie.name === SESSION_COOKIE)).toBe(false);

    // The old session cookie does not work after sign-out: the server deleted the session.
    await context.addCookies([session!]);
    const me = await page.request.get("/api/v1/me");
    expect(me.status()).toBe(401);
    expect((await me.json()).error.code).toBe("UNAUTHENTICATED");
    await page.goto("/app");
    await expect(page).toHaveURL("/sign-in");
    await context.clearCookies();

    await expectPageCsp(page, await page.goto("/sign-in"));
    await signIn(page, USER.email);
    await expect(page).toHaveURL("/app");
    await personalOverview(page, USER.name);
  });

  test("a wrong password shows the fixed error and does not sign in", async ({ page, context }) => {
    await page.goto("/sign-in");
    await signIn(page, USER.email, `${E2E_PASSWORD}-wrong`);
    // Next.js also adds an empty element with role="alert" (the route announcer).
    const alert = page.getByRole("alert").and(page.locator("#auth-form-error"));
    await expect(alert).toHaveText("The email or password is not correct.");
    await expect(alert).toBeFocused();
    for (const label of ["Email", "Password"]) {
      const field = page.getByLabel(label, { exact: true });
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(field).toHaveAccessibleDescription("The email or password is not correct.");
    }
    await page.getByLabel("Email").fill("unknown@example.test");
    await expect(alert).toHaveCount(0);
    await signIn(page, "unknown@example.test");
    await expect(alert).toBeFocused();
    await expect(alert).toHaveText("The email or password is not correct.");
    await page.getByLabel("Password", { exact: true }).clear();
    await expect(alert).toHaveCount(0);
    await expect(page).toHaveURL("/sign-in");
    expect((await context.cookies()).some((cookie) => cookie.name === SESSION_COOKIE)).toBe(false);
  });
  test("mail requests give the same answer for known and unknown addresses", async ({ page }) => {
    for (const email of [USER.email, "unknown@example.test"]) {
      await page.goto("/forgot-password");
      await page.getByLabel("Email").fill(email);
      await page.getByRole("button", { name: "Send reset link" }).click();
      await expect(page.getByRole("status")).toHaveText(
        "If an account exists for this address, you will receive a reset link.",
      );
      await page.getByLabel("Email").clear();
      await expect(page.getByRole("status")).toHaveCount(0);
      await page.goto("/check-your-email");
      await page.getByLabel("Email").fill(email);
      await page.getByRole("button", { name: "Resend verification email" }).click();
      await expect(page.getByRole("status")).toHaveText(
        "If this address needs verification, you will receive a verification link.",
      );
    }
  });
});

test("sign-in announces the rate limit without marking credentials invalid", async ({ page }) => {
  await page.goto("/sign-in");
  const alert = page.locator("#auth-form-error");
  for (let attempt = 1; attempt <= 6; attempt++) {
    const response = page.waitForResponse("**/api/auth/sign-in/email");
    await signIn(page, "limited@example.test");
    expect((await response).status()).toBe(attempt === 6 ? 429 : 401);
    await expect(alert).toBeFocused();
  }
  await expect(alert).toHaveText(/^Too many attempts\. Try again in \d+ seconds?\.$/);
  await expect(page.locator("input[aria-invalid=true]")).toHaveCount(0);
  const password = page.getByLabel("Password", { exact: true });
  await password.clear();
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(password).toBeFocused();
  await expect(page.locator("form [role=alert]")).toHaveCount(2);
  await password.fill(E2E_PASSWORD);
  await expect(alert).toHaveText(/^Too many attempts/);
});

test("/app without a session redirects to /sign-in", async ({ page }) => {
  const response = await page.goto("/app");
  await expect(page).toHaveURL("/sign-in");
  await expectPageCsp(page, response);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in");
});

test("requests a password reset, changes the password and signs in again", async ({
  page,
  browser,
}) => {
  const user = E2E_USERS.recovery;
  const newPassword = `${E2E_PASSWORD}-new`;
  await signUp(page, user);
  const other = await browser.newContext({ baseURL: BASE_URL });
  const otherPage = await other.newPage();
  await otherPage.goto("/sign-in");
  await signIn(otherPage, user.email);
  await expect(otherPage).toHaveURL("/app");
  await deleteCapturedMail("reset", user.email);
  await (await menuItem(page, "Sign out")).click();
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(page).toHaveURL("/forgot-password");
  await page.getByLabel("Email").fill(user.email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("status")).toHaveText(
    "If an account exists for this address, you will receive a reset link.",
  );
  const expired = await capturedMail("reset", user.email);
  await withTestDatabase(async (client) => {
    const result = await client.query(
      `UPDATE "AuthEmailToken" SET "expiresAt" = now() - interval '1 minute'
       WHERE kind = 'reset' AND "userId" = (SELECT id FROM "User" WHERE email = $1)`,
      [user.email],
    );
    expect(result.rowCount).toBe(1);
  });
  await page.goto(expired);
  await page.getByLabel("New password").fill(newPassword);
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page.locator("#auth-form-error")).toHaveText(invalidLink);
  await expect(page.locator("#auth-form-error")).toBeFocused();
  await checkLinkError(page, "Reset password");
  await deleteCapturedMail("reset", user.email);
  await page.getByRole("link", { name: "Request a new link" }).click();
  await page.getByLabel("Email").fill(user.email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  const link = await capturedMail("reset", user.email);
  await page.goto(link);
  await page.getByLabel("New password").fill(newPassword);
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page.getByRole("status")).toHaveText(
    "Password reset. Sign in with your new password.",
  );
  expect((await otherPage.request.get("/api/v1/me")).status()).toBe(401);
  await otherPage.goto("/app");
  await expect(otherPage).toHaveURL("/sign-in");
  await otherPage.goto(link);
  await otherPage.getByLabel("New password").fill(E2E_PASSWORD);
  await otherPage.getByRole("button", { name: "Reset password" }).click();
  await expect(otherPage.locator("#auth-form-error")).toHaveText(invalidLink);
  await other.close();
  await signIn(page, user.email, newPassword);
  await expect(page).toHaveURL("/app");
});

test("field errors identify the first invalid field and clear on input", async ({ page }) => {
  await page.goto("/sign-up");
  const name = page.getByLabel("Name");
  const email = page.getByLabel("Email");
  const submit = page.getByRole("button", { name: "Create account" });
  await pressEnabled(submit);
  await expect(name).toBeFocused();
  await expect(name).toHaveAccessibleDescription(/.+/);
  await expect(page.locator("form [role=alert]")).toHaveCount(2);
  await name.fill("Test User");
  await expect(name).not.toHaveAttribute("aria-invalid");
  await email.fill("invalid");
  await submit.click();
  await expect(email).toBeFocused();
  await expect(email).toHaveAccessibleDescription(/.+/);
  await email.fill("not-allowed@example.test");
  await expect(page.locator("form [role=alert]")).toHaveCount(0);
  await submit.click();
  await expect(page.locator("#auth-form-error")).toBeFocused();
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(name).not.toHaveAttribute("aria-invalid");
  await name.fill("Other name");
  await expect(page.locator("#auth-form-error")).toBeVisible();
  await expect(name).not.toHaveAccessibleDescription(/Registration is not available/);
  await name.clear();
  await submit.click();
  await expect(name).toBeFocused();
  await expect(page.locator("form [role=alert]")).toHaveCount(2);
  await name.fill("New name");
  await expect(name).not.toHaveAttribute("aria-invalid");
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toHaveAccessibleDescription(
    "Registration is not available for this email address.",
  );
  await email.clear();
  await expect(page.locator("#auth-form-error")).toHaveCount(0);
  await expect(email).not.toHaveAttribute("aria-invalid");
});

test("a sign-in refusal marks only the field that can correct it", async ({ page }) => {
  await page.goto("/sign-in");
  const email = page.getByLabel("Email");
  const password = page.getByLabel("Password", { exact: true });
  const alert = page.locator("#auth-form-error");
  let code = "INVALID_EMAIL";
  await page.route("**/api/auth/sign-in/email", (route) =>
    route.fulfill({ status: 400, json: { code } }),
  );
  await signIn(page, "first@example.test");
  await expect(alert).toBeFocused();
  await password.fill(E2E_PASSWORD + "-edit");
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toHaveAccessibleDescription("Enter a valid email address.");
  await expect(password).not.toHaveAttribute("aria-invalid");
  await expect(password).not.toHaveAccessibleDescription(/email address/);
  await email.fill("second@example.test");
  await expect(alert).toHaveCount(0);

  code = "PASSWORD_TOO_LONG";
  await password.fill("x".repeat(129));
  await password.press("Enter");
  await expect(alert).toBeFocused();
  await email.fill("third@example.test");
  await expect(email).not.toHaveAttribute("aria-invalid");
  await expect(password).toHaveAttribute("aria-invalid", "true");
  await expect(password).toHaveAccessibleDescription("Use a password with 15 to 128 characters.");
  await password.fill(E2E_PASSWORD);
  await expect(alert).toHaveCount(0);
});

test("mail forms keep the last answer until a relevant edit or a new answer", async ({ page }) => {
  for (const [path, submit] of [
    ["/forgot-password", "Send reset link"],
    ["/check-your-email", "Resend verification email"],
  ] as const) {
    await page.goto(path);
    const email = page.getByLabel("Email");
    const button = page.getByRole("button", { name: submit });
    const status = page.getByRole("status");
    const alert = page.locator("form [role=alert]");
    await email.fill("example@example.test");
    await button.click();
    await expect(status).toBeVisible();

    await page.route(
      "**/api/auth/**",
      async (route) => {
        await expect(status).toBeVisible();
        await route.abort();
      },
      { times: 1 },
    );
    await button.click();
    await expect(alert).toHaveText(/Cannot connect/);
    await expect(status).toHaveCount(0);
    await email.clear();
    await button.click();
    await expect(email).toBeFocused();
    await expect(alert).toHaveCount(2);
    await email.fill("other@example.test");
    await expect(alert).toHaveText(/Cannot connect/);
    await page.route(
      "**/api/auth/**",
      (route) => route.fulfill({ status: 503, json: { code: "INVALID_EMAIL" } }),
      { times: 1 },
    );
    await button.click();
    await expect(alert).toHaveText("Something went wrong. Try again.");
    await email.fill("next@example.test");
    await expect(alert).toHaveText("Something went wrong. Try again.");
    await button.click();
    await expect(status).toBeVisible();
    await expect(alert).toHaveCount(0);
    await email.clear();
    await expect(status).toHaveCount(0);
  }
});
