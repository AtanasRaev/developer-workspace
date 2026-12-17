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
import { countUsers } from "./support/test-db";

const USER = E2E_USERS.flow;

// These two tests use one account. The second test needs the account of the first test.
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

    const registrationLink = await capturedMail("verify", USER.email);
    expect(registrationLink).not.toBe(firstLink);
    await deleteCapturedMail("verify", USER.email);
    await page.getByLabel("Email").fill(USER.email);
    await page.getByRole("button", { name: "Resend verification email" }).click();
    const replacement = await capturedMail("verify", USER.email);
    expect(replacement).not.toBe(registrationLink);
    await verifyEmail(page, USER, replacement);
    expect((await context.cookies()).some((cookie) => cookie.name === SESSION_COOKIE)).toBe(false);
    const previousPassword = await other.request.post("/api/auth/sign-in/email", {
      data: { email: USER.email, password: firstPassword },
    });
    expect(previousPassword.status()).toBe(401);
    await other.close();
    await page.getByRole("link", { name: "Sign in" }).click();
    await signIn(page, USER.email);
    await expect(page).toHaveURL("/app");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Welcome, ${USER.name}`);
    // The server wrote the account to the guarded test database (not to another database).
    expect(await countUsers(USER.email)).toBe(1);
    const workspaces = page.getByRole("list", { name: "Workspaces" }).getByRole("listitem");
    await expect(workspaces).toHaveCount(1);
    await expect(workspaces.first()).toContainText("Personal workspace");
    await expect(workspaces.first()).toContainText("Your role: Owner");
    await expectPageCsp(page, await page.reload());

    const session = (await context.cookies()).find((cookie) => cookie.name === SESSION_COOKIE);
    expect(session, "session cookie after sign-in").toBeDefined();

    await page.getByRole("button", { name: "Sign out" }).click();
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
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Welcome, ${USER.name}`);
    await expect(page.getByRole("list", { name: "Workspaces" })).toContainText("Your role: Owner");
  });

  test("a wrong password shows the fixed error and does not sign in", async ({ page, context }) => {
    await page.goto("/sign-in");
    await signIn(page, USER.email, `${E2E_PASSWORD}-wrong`);
    // Next.js also adds an empty element with role="alert" (the route announcer).
    const alert = page.getByRole("alert").and(page.locator("#auth-form-error"));
    await expect(alert).toHaveText("The email or password is not correct.");
    await expect(alert).toBeFocused();
    await expect(page.getByLabel("Email")).toHaveAttribute("aria-invalid", "true");
    await expect(page).toHaveURL("/sign-in");
    expect((await context.cookies()).some((cookie) => cookie.name === SESSION_COOKIE)).toBe(false);
  });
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
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(page).toHaveURL("/forgot-password");
  await page.getByLabel("Email").fill(user.email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("status")).toHaveText(
    "If an account exists for this address, you will receive a reset link.",
  );
  await page.goto(await capturedMail("reset", user.email));
  await page.getByLabel("New password").fill(newPassword);
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page.getByRole("status")).toHaveText(
    "Password reset. Sign in with your new password.",
  );
  expect((await otherPage.request.get("/api/v1/me")).status()).toBe(401);
  await otherPage.goto("/app");
  await expect(otherPage).toHaveURL("/sign-in");
  await other.close();
  await signIn(page, user.email, newPassword);
  await expect(page).toHaveURL("/app");
});
