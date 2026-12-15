import { createHash, randomUUID } from "node:crypto";
import { E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";

test.use({ viewport: { width: 320, height: 640 } });

test("enrolls and revokes a Herdr device without exposing the credential in raw reads", async ({
  page,
  playwright,
}) => {
  await signUp(page, E2E_USERS.herdrDevices);
  await page.getByRole("link", { name: "Herdr devices" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Herdr devices" })).toBeVisible();
  expect(await page.getByRole("textbox").count()).toBe(0);
  const issuance = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && response.url().endsWith("/herdr-devices"),
  );
  await page.getByRole("button", { name: "Enroll device" }).press("Enter");
  const issued = await issuance;
  expect(issued.status()).toBe(201);
  expect(issued.headers()["cache-control"]).toBe("no-store");
  const field = page.getByLabel("New device credential", { exact: true });
  await expect(field).toBeVisible();
  const token = await field.inputValue();
  const digest = createHash("sha256").update(token.split(".")[2]!).digest("hex");
  await expectNoHorizontalScroll(page);

  const rawPage = await page.request.get(page.url());
  const rawList = await page.request.get(issued.url());
  for (const response of [rawPage, rawList]) {
    expect(response.ok()).toBe(true);
    const raw = await response.text();
    expect(raw.includes(token) || raw.includes(digest)).toBe(false);
  }
  expect(rawList.headers()["cache-control"]).toBe("no-store");
  await expectPageCsp(page, await page.reload());
  await expect(field).toHaveCount(0);

  const connector = await playwright.request.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const headers = { authorization: `Bearer ${token}` };
    const intake = "/api/v1/herdr/intake";
    const baseline = {
      version: 1,
      submissionId: randomUUID(),
      streamId: randomUUID(),
      sequence: 0,
      sentAt: new Date().toISOString(),
      kind: "baseline",
      gapBeforeBaseline: false,
      observations: [],
    };
    expect((await connector.post(intake, { headers, data: baseline })).status()).toBe(204);
    expect((await connector.get(issued.url(), { headers })).status()).toBe(401);
    await page.getByRole("button", { name: "Revoke device" }).press("Enter");
    await expect(page.getByText("Revoked", { exact: true })).toBeVisible();
    expect((await connector.post(intake, { headers, data: baseline })).status()).toBe(401);
  } finally {
    await connector.dispose();
  }
});
