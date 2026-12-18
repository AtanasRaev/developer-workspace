import { createHash, randomUUID } from "node:crypto";
import { scanAccessibility } from "./support/scan-accessibility";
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
  await expect(page.getByRole("link", { name: "Back to Herdr monitoring" })).toBeVisible();
  const consent = page.locator("#herdr-consent");
  await expect(consent).toContainText(
    "discards queued observations aged 24 hours or more at its next queue check",
  );
  await expect(consent).toContainText(
    "Files can stay on the device longer while the connector is not running.",
  );
  await expect(consent).toContainText(
    "delete queue.json and any temp-* files in the private directory specified by --state",
  );
  await expect(consent).toContainText("Press Ctrl+C");
  await expect(consent).toContainText(
    "Automatic deletion of observation history is not yet available",
  );
  await expect(consent).toContainText("Revoke the device");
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
  const deviceId = token.split(".")[1]!;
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
    // A second device proves the accessible names identify the individual device.
    const second = await page.request.post(issued.url(), {
      headers: { origin: new URL(page.url()).origin },
      data: { enroll: true },
    });
    expect(second.status()).toBe(201);
    const secondId = (await second.json()).data.id as string;
    await page.reload();
    const row = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name: `Device ${deviceId.slice(0, 8)}` }) });
    const revoke = row.getByRole("button", {
      name: `Revoke device ${deviceId.slice(0, 8)}`,
      exact: true,
    });
    await expect(
      page.getByRole("button", { name: `Revoke device ${secondId.slice(0, 8)}`, exact: true }),
    ).toBeVisible();
    await expect(row.getByText("Device ID", { exact: true })).toBeVisible();
    await expect(row.getByText("Enrolled", { exact: true })).toBeVisible();
    await expect(row.getByText("State", { exact: true })).toBeVisible();
    await expect(row.locator("time")).toHaveText(/UTC$/);
    await expect(row.locator("time")).toHaveAttribute("datetime", /T.*\.\d{3}Z$/);
    await expect(revoke).toBeVisible();
    expect(await scanAccessibility(page)).toEqual([]);
    for (let step = 0; step < 15; step++) {
      if (await revoke.evaluate((button) => button === document.activeElement)) break;
      await page.keyboard.press("Tab");
    }
    await expect(revoke).toBeFocused();
    await page.keyboard.press("Enter");
    const cancel = row.getByRole("button", {
      name: `Cancel revoke device ${deviceId.slice(0, 8)}`,
      exact: true,
    });
    const confirm = row.getByRole("button", {
      name: `Confirm revoke device ${deviceId.slice(0, 8)}`,
    });
    await expect(cancel).toBeFocused();
    await expect(confirm).toBeVisible();
    expect(await scanAccessibility(page)).toEqual([]);
    await page.keyboard.press("Enter");
    await expect(revoke).toBeFocused();
    await expect(confirm).toHaveCount(0);
    expect((await connector.post(intake, { headers, data: baseline })).status()).toBe(204);
    await page.keyboard.press("Enter");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(confirm).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(row.getByText("Revoked", { exact: true })).toBeVisible();
    await expect(row.getByRole("heading")).toBeFocused();
    await expect(row.locator("time")).toHaveCount(2);
    await expectNoHorizontalScroll(page);
    expect((await connector.post(intake, { headers, data: baseline })).status()).toBe(401);
  } finally {
    await connector.dispose();
  }
});
