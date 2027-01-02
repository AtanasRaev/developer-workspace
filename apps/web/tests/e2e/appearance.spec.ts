import { menuItem } from "./support/frame";
import { randomUUID } from "node:crypto";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectPageCsp, signIn, signUp, test } from "./support/fixtures";
import { seedInvoiceProject } from "./support/test-db";

test("the server renders dark pages on a light system and prints a light invoice", async ({
  page,
  context,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  const html = page.locator("html");
  const body = page.locator("body");
  const headers = { origin: BASE_URL };
  const user = E2E_USERS.appearance;
  await signUp(page, user);
  await expect(html).not.toHaveAttribute("data-theme");
  const changed = await page.request.patch("/api/v1/me/preferences", {
    headers,
    data: { appearance: "DARK" },
  });
  expect(changed.status()).toBe(200);
  async function checkDark(path: string) {
    const response = await page.goto(path);
    await expectPageCsp(page, response);
    expect(await response!.text()).toMatch(/<html [^>]*data-theme="dark"/);
    await expect(body).toHaveCSS("background-color", "rgb(14, 14, 20)");
  }
  await checkDark("/app");
  await (await menuItem(page, "Sign out")).click();
  await expect(page).toHaveURL("/sign-in");
  await checkDark("/sign-in");
  await context.addCookies([{ name: "devws-appearance", value: "%64ark", url: BASE_URL }]);
  await page.reload();
  await expect(html).not.toHaveAttribute("data-theme");
  await expect(body).toHaveCSS("background-color", "rgb(248, 248, 252)");
  await signIn(page, user.email);
  await expect(page).toHaveURL("/app");
  await expect(html).toHaveAttribute("data-theme", "dark");

  async function create(path: string, data: object): Promise<string> {
    const response = await page.request.post(path, { headers, data });
    expect(response.status()).toBe(201);
    return (await response.json()).data.id;
  }
  const workspace = (await (await page.request.get("/api/v1/workspaces")).json()).data[0];
  const api = `/api/v1/workspaces/${workspace.id}`;
  const clientId = await create(api + "/clients", { name: "Test client" });
  const projectId = await create(api + "/projects", { name: "Print", creationKey: randomUUID() });
  const project = api + "/projects/" + projectId;
  await seedInvoiceProject(projectId, "2024-12-30", "appearance");
  expect(
    (await page.request.patch(project, { headers, data: { revision: 0, clientId } })).ok(),
  ).toBe(true);
  const entryId = await create(project + "/time-entries", {
    startsAt: "2024-12-30T09:00:00Z",
    endsAt: "2024-12-30T10:00:00Z",
    billable: true,
    creationKey: randomUUID(),
  });
  const invoice = await create(project + "/invoices", { clientId, entryIds: [entryId] });
  await expectPageCsp(
    page,
    await page.goto(`${project.replace("/api/v1", "/app")}/invoices/${invoice}/print`),
  );
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("columnheader", { name: "Draft invoice" })).toBeVisible();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(html).toHaveCSS("color-scheme", "light");
  await expect(body).toHaveCSS("background-color", "rgb(255, 255, 255)");
});
