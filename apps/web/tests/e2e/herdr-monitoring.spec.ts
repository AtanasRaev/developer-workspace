import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { herdrBaseline, herdrSignal } from "../fixtures/herdr-monitoring";
import { E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { SERVER_LOG_KEY } from "./support/start-server";

test.use({ viewport: { width: 320, height: 640 } });

test("monitors a private device and manages exact links with the keyboard", async ({
  page,
  playwright,
}) => {
  await signUp(page, E2E_USERS.herdrMonitoring);
  const monitoring = page.getByRole("link", { name: "Herdr monitoring" });
  const path = (await monitoring.getAttribute("href"))!;
  const api = path.replace("/app/", "/api/v1/");
  const projectName = "Fixture <b>target</b>";
  const project = await page.request.post(api.replace("/herdr-monitoring", "/projects"), {
    headers: { origin: new URL(page.url()).origin },
    data: { name: projectName, creationKey: randomUUID() },
  });
  expect(project.status()).toBe(201);

  await page.getByRole("link", { name: "Herdr devices" }).press("Enter");
  await page.getByRole("button", { name: "Enroll device" }).press("Enter");
  const credential = await page.getByLabel("New device credential", { exact: true }).inputValue();
  const [, deviceId, secret] = credential.split(".");
  const digest = createHash("sha256").update(secret!).digest("hex");
  await page.goBack();
  await monitoring.press("Enter");
  await expect(page.getByRole("heading", { name: "Herdr monitoring" })).toBeVisible();
  await expect(page.getByText("Awaiting baseline", { exact: true })).toBeVisible();
  await expect(page.getByText("Agent state unknown.", { exact: true })).toBeVisible();
  const connector = await playwright.request.newContext({ baseURL: new URL(page.url()).origin });
  const base = herdrBaseline();
  const rawPath = "/SENSITIVE_local/path";
  const host = "SENSITIVE_private_host";
  const refresh = page.getByRole("button", { name: "Refresh observations" });
  try {
    const headers = { authorization: `Bearer ${credential}` };
    const intake = "/api/v1/herdr/intake";
    expect(
      (
        await connector.post(intake, {
          headers,
          data: {
            ...base,
            observations: [{ ...base.observations[0], cwd: rawPath, hostname: host }],
          },
        })
      ).status(),
    ).toBe(400);
    expect((await connector.post(intake, { headers, data: base })).status()).toBe(204);
    await refresh.press("Enter");
    await expect(page.getByText("Offline", { exact: true })).toBeVisible();
    await expect(page.getByText("Stale observations", { exact: true })).toBeVisible();
    await expect(page.getByText(/Last observed Working/)).toBeVisible();
    expect((await connector.post(intake, { headers, data: herdrSignal(base, 1) })).status()).toBe(
      204,
    );
    await refresh.press("Enter");
    await expect(page.getByText("Online", { exact: true })).toBeVisible();
    await expect(page.getByText("Current stream", { exact: true })).toBeVisible();
    await expectNoHorizontalScroll(page);

    const agent = page.getByRole("combobox", { name: "Agent session", exact: true });
    const target = page.getByRole("combobox", { name: "Target", exact: true });
    await expect(target.locator("option")).toHaveCount(2);
    await agent.press("ArrowDown");
    await agent.press("Tab");
    await expect(target).toBeFocused();
    await target.press("ArrowDown");
    const save = page.getByRole("button", { name: "Link agent session" });
    await target.press("Tab");
    await expect(save).toBeFocused();
    await save.press("Enter");
    const links = page.getByRole("list", { name: "Saved agent links" });
    await expect(links.getByRole("listitem")).toHaveCount(1);
    await expect(links.getByText(`Project · ${projectName}`, { exact: true })).toBeVisible();
    await expect(links.locator("b")).toHaveCount(0);

    await agent.press("End");
    await save.press("Enter");
    await expect(links.getByRole("listitem")).toHaveCount(2);
    await links.getByRole("button", { name: "Remove link" }).first().press("Enter");
    await expect(links.getByRole("listitem")).toHaveCount(1);

    expect(
      (await connector.post(intake, { headers, data: herdrSignal(base, 2, "gap") })).status(),
    ).toBe(204);
    await refresh.press("Enter");
    await expect(page.getByText("Stale observations", { exact: true })).toBeVisible();
    await page.locator("summary").filter({ hasText: "Recent history" }).press("Enter");
    await expect(page.getByText(/Observation gap/)).toBeVisible();
    const reconnect = herdrBaseline(
      [base.observations[0]!.agentSessionId],
      new Date().toISOString(),
    );
    expect((await connector.post(intake, { headers, data: reconnect })).status()).toBe(204);
    expect(
      (await connector.post(intake, { headers, data: herdrSignal(reconnect, 1) })).status(),
    ).toBe(204);
    await refresh.press("Enter");
    await expect(page.getByText("Current stream", { exact: true })).toBeVisible();
    await expect(links.getByRole("listitem")).toHaveCount(1);
    await expect(links.getByText(new RegExp(base.streamId.slice(0, 8)))).toBeVisible();
    await expectNoHorizontalScroll(page);

    const html = await page.request.get(page.url());
    const flight = await page.request.get(page.url(), { headers: { RSC: "1" } });
    const json = await page.request.get(api);
    const options = await page.request.get(`${api}/targets?type=project`);
    expect(json.headers()["cache-control"]).toBe("no-store");
    expect(flight.headers()["content-type"]).toContain("text/x-component");
    const bodies = await Promise.all(
      [html, flight, json, options].map(async (response) => {
        expect(response.ok()).toBe(true);
        return response.text();
      }),
    );
    expect(bodies[0]).toContain("Herdr monitoring");
    expect(bodies[1]).toContain(deviceId);
    expect(bodies[2]).toContain(deviceId);
    const serverLog = await readFile(process.env[SERVER_LOG_KEY]!, "utf8");
    for (const body of [...bodies, serverLog]) {
      for (const value of [credential, digest, rawPath, host, "credentialDigest"]) {
        expect(body.includes(value)).toBe(false);
      }
    }
    await expectPageCsp(page, await page.reload());
  } finally {
    await connector.dispose();
  }
});
