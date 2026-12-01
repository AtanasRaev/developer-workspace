import { E2E_PASSWORD, E2E_USERS } from "./support/env";
import { expect, expectPageCsp, SESSION_COOKIE, signIn, signUp, test } from "./support/fixtures";
import { countUsers } from "./support/test-db";

const USER = E2E_USERS.flow;

// These two tests use one account. The second test needs the account of the first test.
test.describe("one account", () => {
  test.describe.configure({ mode: "serial" });

  test("sign up, see the overview, sign out and sign in again", async ({ page, context }) => {
    await expectPageCsp(page, await page.goto("/"));
    await page.getByRole("link", { name: "Create account" }).click();
    await expect(page).toHaveURL("/sign-up");

    await signUp(page, USER);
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
    expect(session, "session cookie after sign-up").toBeDefined();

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
