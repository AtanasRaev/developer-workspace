import { interceptEnrollment } from "./support/enrollment";
import { herdrTargetSearchMaxLength } from "@devws/contracts/herdr-target-values";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { ProjectItem, TaskItem } from "@devws/contracts";
import type { APIRequest, Page } from "@playwright/test";
import {
  herdrBaseline,
  herdrObservation,
  herdrObservationBatch,
  herdrSignal,
} from "../fixtures/herdr-monitoring";
import { E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";
import { SERVER_LOG_KEY } from "./support/start-server";
import { ageGitHubE2eTimer, seedAlertEvents, seedHerdrAlertFixtureLinks } from "./support/test-db";

test.use({ viewport: { width: 320, height: 640 } });

// API requests in the test process can include the server credential.
test.use({ trace: "off", screenshot: "off" });

test("shows the empty device message for each filter", async ({ page }) => {
  await signUp(page, E2E_USERS.herdrEmptyDevices);
  const path = (await page.getByRole("link", { name: "AI agents" }).getAttribute("href"))!;
  const origin = new URL(page.url()).origin;

  await page.goto(path);
  await expect(page.getByText("No enrolled devices.", { exact: true })).toBeVisible();
  await page.goto(`${path}?deviceLimit=1`);
  await expect(page.getByText("No matching device.", { exact: true })).toBeVisible();

  const enrollment = await page.request.post(
    path.replace("/app/", "/api/v1/").replace("/herdr-monitoring", "/herdr-devices"),
    { headers: { origin }, data: { enroll: true } },
  );
  expect(enrollment.status()).toBe(201);
  await page.goto(`${path}?deviceId=${randomUUID()}`);
  await expect(page.getByText("No matching device.", { exact: true })).toBeVisible();
});

test("MCP reports history truncation only when the server omits entries", async ({
  page,
  request,
}) => {
  await signUp(page, E2E_USERS.herdrHistory);
  const path = (await page.getByRole("link", { name: "AI agents" }).getAttribute("href"))!;
  const workspaceId = path.split("/").at(-2)!;
  const origin = new URL(page.url()).origin;
  const enrolled = await page.request.post(`/api/v1/workspaces/${workspaceId}/herdr-devices`, {
    headers: { origin },
    data: { enroll: true },
  });
  expect(enrolled.status()).toBe(201);
  const { id: deviceId, credential } = (await enrolled.json()).data as {
    id: string;
    credential: string;
  };
  const session = (await page.context().cookies()).find(
    ({ name }) => name === "better-auth.session_token",
  );
  if (!session) throw new Error("Missing synthetic monitoring session.");
  const sessionCookie = `${session.name}=${session.value}`;
  const mcpOrigin = new URL(origin);
  mcpOrigin.hostname = "127.0.0.1";
  const cli = fileURLToPath(new URL("../../../cli/src/workspace.ts", import.meta.url));

  async function readHistory() {
    const running = promisify(execFile)(
      process.execPath,
      [cli, "herdr", "mcp", "--server", mcpOrigin.origin, "--workspace", workspaceId],
      { env: { NODE_ENV: "test", DEVWS_MCP_SESSION_COOKIE: sessionCookie }, timeout: 8_000 },
    );
    const frames = [
      {
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "herdr-history-test", version: "1" },
        },
      },
      { method: "notifications/initialized" },
      { id: 2, method: "tools/call", params: { name: "monitor_device", arguments: { deviceId } } },
    ];
    running.child.stdin!.end(
      frames.map((frame) => JSON.stringify({ jsonrpc: "2.0", ...frame })).join("\n") + "\n",
    );
    const { stdout, stderr } = await running;
    expect(stderr).toBe("");
    const response = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .find(({ id }) => id === 2);
    expect(response?.result?.isError).toBe(false);
    return response.result.structuredContent.device.history;
  }

  async function submit(data: unknown) {
    const response = await request.post(`${origin}/api/v1/herdr/intake`, {
      headers: { authorization: `Bearer ${credential}` },
      data,
    });
    expect(response.status()).toBe(204);
  }

  const { observations, ...envelope } = herdrBaseline(
    Array.from({ length: 49 }, () => randomUUID()),
  );
  const base = { ...envelope, observations: [] };
  await submit(base);
  await submit(herdrSignal(base, 1));
  for (const [index, observation] of observations.entries()) {
    await submit(herdrObservationBatch(base, [observation], index + 2, "working"));
  }
  const complete = await readHistory();
  expect(complete.truncated).toBe(false);
  expect(complete.items).toHaveLength(50);
  expect(complete.items[49].kind).toBe("baseline");

  await submit(herdrObservationBatch(base, observations.slice(0, 1), 51, "blocked"));
  const truncated = await readHistory();
  expect(truncated.truncated).toBe(true);
  expect(truncated.items).toHaveLength(50);
  expect(truncated.items[0]).toMatchObject({ kind: "observation", status: "blocked" });
  expect(truncated.items.slice(1)).toEqual(complete.items.slice(0, 49));
  await page.goto(path);
  await page.locator("summary").filter({ hasText: "Recent history" }).click();
  const history = page
    .locator("details")
    .filter({ has: page.locator("summary", { hasText: "Recent history" }) });
  await expect(
    history.getByRole("heading", { name: `Stream ${base.streamId.slice(0, 8)}` }),
  ).toBeVisible();
  await expect(history.getByRole("listitem")).toHaveCount(50);
  await expect(history.getByRole("listitem").first()).toContainText("Observed Blocked");
  await expect(history.getByText("Shows the latest 50 history entries.")).toBeVisible();
});

test("monitors a private device and manages exact links with the keyboard", async ({
  page,
  playwright,
}) => {
  await signUp(page, E2E_USERS.herdrMonitoring);
  const monitoring = page.getByRole("link", { name: "AI agents" });
  const path = (await monitoring.getAttribute("href"))!;
  const api = path.replace("/app/", "/api/v1/");
  const projectName = "Fixture <b>target</b>";
  const project = await page.request.post(api.replace("/herdr-monitoring", "/projects"), {
    headers: { origin: new URL(page.url()).origin },
    data: { name: projectName, creationKey: randomUUID() },
  });
  expect(project.status()).toBe(201);
  const { id: projectId } = (await project.json()).data as ProjectItem;

  await page.getByRole("link", { name: "Herdr devices" }).press("Enter");
  const enrollment = await interceptEnrollment(page);
  const enrollButton = page.getByRole("button", { name: "Enroll device", exact: true });
  await expect(enrollButton).toBeEnabled();
  await enrollButton.press("Enter");
  const field = page.getByLabel("New device credential", { exact: true });
  await expect(field).toBeVisible();
  const { credential, marker } = enrollment();
  expect((await field.inputValue()) === marker && marker !== credential).toBe(true);
  const [, deviceId, secret] = credential.split(".");
  const digest = createHash("sha256").update(secret!).digest("hex");
  await page.getByRole("button", { name: "Hide credential" }).press("Enter");
  await page.goBack();
  await monitoring.press("Enter");
  await expect(page.getByRole("heading", { name: "AI agents" })).toBeVisible();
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
    await expect(
      links.getByText(`Project · ${projectName} · ID ${projectId}`, { exact: true }),
    ).toBeVisible();
    await expect(links.locator("b")).toHaveCount(0);
    await expect(links.getByRole("button")).toHaveAccessibleName(/for codex /);

    await agent.press("End");
    await expect(save).toBeEnabled();
    await save.press("Enter");
    await expect(links.getByRole("listitem")).toHaveCount(2);
    await links.getByRole("button", { name: "Remove link" }).first().press("Enter");
    await expect(links.getByRole("listitem")).toHaveCount(1);

    const blocked = herdrObservation(
      base,
      base.observations[0]!,
      2,
      "blocked",
      new Date().toISOString(),
    );
    expect((await connector.post(intake, { headers, data: blocked })).status()).toBe(204);
    await refresh.press("Enter");
    await expect(
      page.getByRole("list", { name: "Herdr notifications" }).getByText("Needs attention"),
    ).toBeVisible();
    await page.locator("summary").filter({ hasText: "Recent observed activity" }).press("Enter");
    await expect(
      page.getByText("2 sessions · 3 observations · 1 attention event", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Activity by agent type", level: 4 }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "codex", level: 5 })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Activity by project", level: 4 }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: projectName, level: 5 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "codex", level: 6 })).toBeVisible();
    await expectNoHorizontalScroll(page);

    const changed = herdrObservationBatch(
      base,
      base.observations.flatMap((observation, index) => [
        { ...observation, agentType: "unknown" as const, order: 2 * index + 1 },
        { ...observation, agentType: "claude" as const, order: 2 * index + 2 },
      ]),
      3,
      "working",
    );
    expect((await connector.post(intake, { headers, data: changed })).status()).toBe(204);
    await refresh.press("Enter");
    const removeLink = links.getByRole("button", { name: /^Remove link/ });
    const currentAgentLabel = new RegExp(`^claude .*stream ${base.streamId.slice(0, 8)}`);
    await expect(links.getByText(currentAgentLabel)).toBeVisible();
    await expect(removeLink).toHaveAccessibleName(
      new RegExp(`ID ${projectId.slice(-8)} for claude`),
    );

    expect(
      (await connector.post(intake, { headers, data: herdrSignal(base, 4, "gap") })).status(),
    ).toBe(204);
    await refresh.press("Enter");
    await expect(page.getByText("Stale observations", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Herdr notifications" }).getByText("Needs attention"),
    ).toHaveCount(0);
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
    const savedAgentLabel = new RegExp(`^codex .*stream ${base.streamId.slice(0, 8)}`);
    await expect(links.getByText(savedAgentLabel)).toBeVisible();
    await expect(removeLink).toHaveAccessibleName(
      new RegExp(`ID ${projectId.slice(-8)} for codex`),
    );
    await expect(removeLink).not.toHaveAccessibleName(new RegExp(projectId));
    const history = page
      .locator("details")
      .filter({ has: page.locator("summary", { hasText: "Recent history" }) });
    await expect(history.getByRole("heading", { level: 4 })).toHaveText([
      `Stream ${reconnect.streamId.slice(0, 8)}`,
      `Stream ${base.streamId.slice(0, 8)}`,
    ]);
    await expect(history.getByRole("listitem").first()).toContainText("Baseline accepted");
    await expect(history.locator("time").first()).toHaveAttribute("datetime", /T.*\.\d{3}Z$/);
    await expect(history.locator("time").first()).toHaveText(/UTC$/);
    expect(await scanAccessibility(page)).toEqual([]);
    // The old link still has its type when its observations are outside the 50-entry view.
    const newerBaseline = herdrBaseline(
      Array.from({ length: 50 }, () => randomUUID()),
      new Date().toISOString(),
    );
    expect((await connector.post(intake, { headers, data: newerBaseline })).status()).toBe(204);
    await refresh.press("Enter");
    await expect(history.getByRole("heading", { level: 4 })).toHaveText([
      `Stream ${newerBaseline.streamId.slice(0, 8)}`,
    ]);
    await expect(history.getByRole("listitem")).toHaveCount(50);
    await expect(links.getByText(savedAgentLabel)).toBeVisible();
    await expectNoHorizontalScroll(page);

    await links.getByRole("button", { name: "Remove link" }).press("Enter");
    await expect(links.getByRole("listitem")).toHaveCount(0);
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
    expect(bodies[0]).toContain("AI agents");
    expect(bodies[1]).toContain(deviceId);
    expect(bodies[2]).toContain(deviceId);
    for (const body of bodies.slice(0, 3)) {
      expect(body).not.toContain(projectId);
      expect(body).not.toContain(blocked.observations[0].observationId);
      expect(body).not.toContain(blocked.submissionId);
    }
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

async function openLinkPicker(
  page: Page,
  request: APIRequest,
  user: { email: string; name: string },
  provider: "herdr" | "herdr-core" = "herdr",
) {
  await signUp(page, user);
  const path = (await page.getByRole("link", { name: "AI agents" }).getAttribute("href"))!;
  const workspaceApi = path.replace("/app/", "/api/v1/").replace(/\/herdr-monitoring$/, "");
  const projects = `${workspaceApi}/projects`;
  const origin = new URL(page.url()).origin;
  const headers = { origin };
  const enrolled = await page.request.post(`${workspaceApi}/herdr-devices`, {
    headers,
    data: { enroll: true },
  });
  expect(enrolled.status()).toBe(201);
  const { credential, id: deviceId } = (await enrolled.json()).data as {
    credential: string;
    id: string;
  };
  const connector = await request.newContext({
    baseURL: origin,
    extraHTTPHeaders: { authorization: `Bearer ${credential}` },
  });
  const baseline = herdrBaseline([randomUUID()]);
  try {
    baseline.observations[0]!.provider = provider;
    for (const data of [baseline, herdrSignal(baseline, 1)]) {
      expect((await connector.post("/api/v1/herdr/intake", { data })).status()).toBe(204);
    }
  } finally {
    await connector.dispose();
  }
  await page.goto(path);
  await page.getByRole("combobox", { name: "Agent session", exact: true }).press("ArrowDown");
  return {
    target: page.getByRole("combobox", { name: "Target", exact: true }),
    deviceId,
    baseline,
    credential,
    save: page.getByRole("button", { name: "Link agent session" }),
    projects,
    headers,
    async createProject(name: string) {
      const response = await page.request.post(projects, {
        headers,
        data: { name, creationKey: randomUUID() },
      });
      expect(response.status()).toBe(201);
      return (await response.json()).data as ProjectItem;
    },
  };
}

test("the monitor shows a herdr-core agent after refresh", async ({ page, playwright }) => {
  const { projects, createProject, headers, deviceId, baseline } = await openLinkPicker(
    page,
    playwright.request,
    E2E_USERS.herdrCore,
    "herdr-core",
  );
  const project = await createProject("Beacon");
  const agentSessionId = baseline.observations[0]!.agentSessionId;
  const response = await page.request.post(
    projects.replace("/projects", "/herdr-monitoring/associations"),
    {
      headers,
      data: {
        agent: { deviceId, streamId: baseline.streamId, agentSessionId },
        target: { type: "project", projectId: project.id },
      },
    },
  );
  expect(response.status()).toBe(201);
  await expect(page.getByText("No saved links.")).toBeVisible();
  await page.getByRole("button", { name: "Refresh observations" }).click();
  const links = page.getByRole("list", { name: "Saved agent links" });
  await expect(links).toContainText("codex " + agentSessionId.slice(0, 8));
  await expect(links.getByRole("button")).toHaveAccessibleName(
    /Remove link to Project · Beacon .*for codex /,
  );
  await expect(
    page.getByRole("table", { name: "Agents" }).getByText("Working", { exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("combobox", { name: "Agent session", exact: true })
      .getByRole("option", { name: /codex/ }),
  ).toHaveCount(1);
});

test("refresh clears a renamed or archived target and keeps a target with the same ID and label", async ({
  page,
  playwright,
}) => {
  const { target, save, projects, headers, createProject } = await openLinkPicker(
    page,
    playwright.request,
    E2E_USERS.herdrRefresh,
  );
  const refresh = page.getByRole("button", { name: "Refresh observations" });
  const project = await createProject("Alpha");
  await createProject("Beta");
  await refresh.click();
  await target.selectOption(project.id);
  await expect(save).toBeEnabled();

  const renamed = await page.request.patch(`${projects}/${project.id}`, {
    headers,
    data: { name: "Gamma", revision: project.revision },
  });
  expect(renamed.status()).toBe(200);
  await refresh.click();
  await expect(target.getByRole("option", { name: /Gamma/ })).toHaveCount(1);
  await expect(target.getByRole("option", { name: /Alpha/ })).toHaveCount(0);
  await expect(target).toHaveValue("");
  await expect(save).toBeDisabled();

  await target.selectOption(project.id);
  await createProject("Delta");
  await refresh.click();
  await expect(target.getByRole("option", { name: /Delta/ })).toHaveCount(1);
  await expect(target).toHaveValue(project.id);
  await expect(save).toBeEnabled();

  const { revision } = (await renamed.json()).data as ProjectItem;
  const archived = await page.request.patch(`${projects}/${project.id}`, {
    headers,
    data: { archive: true, revision },
  });
  expect(archived.status()).toBe(200);
  const replacement = await createProject("Gamma");
  await refresh.click();
  await expect(target.getByRole("option", { name: `Gamma · ID ${replacement.id}` })).toHaveCount(1);
  await expect(target.getByRole("option", { name: `Gamma · ID ${project.id}` })).toHaveCount(0);
  await expect(target).toHaveValue("");
  await expect(save).toBeDisabled();
});

test("a failed device read cannot preserve a renamed project as a link target", async ({
  page,
  playwright,
}) => {
  await page.clock.install();
  const { target, save, projects, headers, createProject, deviceId } = await openLinkPicker(
    page,
    playwright.request,
    E2E_USERS.herdrStaleTarget,
  );
  const refresh = page.getByRole("button", { name: "Refresh observations" });
  const first = await createProject("Atlas");
  await refresh.click();
  await target.selectOption(first.id);
  await expect(save).toBeEnabled();
  expect(
    (
      await page.request.patch(projects + "/" + first.id, {
        headers,
        data: { name: "NewScope", revision: first.revision },
      })
    ).status(),
  ).toBe(200);
  const second = await createProject("Atlas");
  let failDevices!: () => void;
  let releaseTargets!: () => void;
  const devices = new Promise<void>((resolve) => {
    failDevices = resolve;
  });
  const targets = new Promise<void>((resolve) => {
    releaseTargets = resolve;
  });
  await page.route(
    "**/herdr-devices",
    async (route) => {
      await devices;
      await route.fulfill({ status: 503 });
    },
    { times: 1 },
  );
  await page.route("**/herdr-monitoring/targets?*", async (route) => {
    await targets;
    await route.continue();
  });
  const requested = page.waitForRequest("**/herdr-monitoring/targets?*");
  await refresh.click();
  await expect(save).toBeDisabled();
  await expect(target).toHaveValue("");
  failDevices();
  await requested;
  const stale = page.getByText(/Data are old/);
  await expect(stale).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(target).toHaveValue("");
  releaseTargets();
  await expect(target.getByRole("option", { name: "NewScope · ID " + first.id })).toHaveCount(1);
  await expect(target.getByRole("option", { name: "Atlas · ID " + second.id })).toHaveCount(1);
  const device = projects.replace("/projects", "/herdr-devices/") + deviceId;
  expect(
    (await page.request.patch(device, { headers, data: { name: "West desk" } })).status(),
  ).toBe(200);
  const renamed = page.getByRole("heading", { name: /West desk/ });
  await page.clock.fastForward(60001);
  await expect(stale).toHaveCount(0);
  await expect(target).toHaveValue("");
  await expect(save).toBeDisabled();
  await expect(renamed).toHaveCount(0);
  await refresh.click();
  await expect(renamed).toBeVisible();
});

test("automatic updates keep focus when a link action becomes unavailable or disappears", async ({
  page,
  playwright,
  request,
}) => {
  await page.clock.install();
  const { target, save, projects, headers, createProject, baseline, credential } =
    await openLinkPicker(page, playwright.request, E2E_USERS.herdrFocus);
  const project = await createProject("Harbor");
  await page.getByRole("button", { name: "Refresh observations" }).click();
  await target.selectOption(project.id);
  const saved = page.waitForResponse("**/herdr-monitoring/associations");
  await save.click();
  const { id } = (await (await saved).json()).data;
  const remove = page.getByRole("button", { name: /^Remove link/ });
  await expect(remove).toBeEnabled();
  await expect(save).toBeEnabled();
  await remove.focus();
  const path = projects.replace("/projects", "/herdr-monitoring/associations/") + id;
  expect((await page.request.delete(path, { headers, data: {} })).status()).toBe(200);
  await page.clock.fastForward(60001);
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Agent links" })).toBeFocused();

  await save.focus();
  expect(
    (
      await request.post("/api/v1/herdr/intake", {
        headers: { authorization: "Bearer " + credential },
        data: herdrSignal(baseline, 2, "gap"),
      })
    ).status(),
  ).toBe(204);
  await page.clock.fastForward(60001);
  await expect(save).toBeDisabled();
  await expect(save).toBeFocused();
  await expect(save).toHaveAttribute("aria-disabled", "true");
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST") writes.push(r.url());
  });
  await page.keyboard.press("Enter");
  await expect(save).toBeFocused();
  await expect(page.getByText("No saved links.")).toBeVisible();
  expect(writes).toEqual([]);
});

test("refreshes target options after a save, removal, or rejected write", async ({
  page,
  playwright,
}) => {
  const { target, save, projects, createProject } = await openLinkPicker(
    page,
    playwright.request,
    E2E_USERS.herdrLinkRefresh,
  );
  const linked = await createProject("Linked project");
  await page.getByRole("button", { name: "Refresh observations" }).click();
  await target.selectOption(linked.id);
  const other = await createProject("Alpha");
  const links = page.getByRole("list", { name: "Saved agent links" });
  await save.click();
  await expect(links.getByRole("listitem")).toHaveCount(1);
  await expect(target.getByRole("option", { name: `Alpha · ID ${other.id}` })).toHaveCount(1);
  await expect(target).toHaveValue(linked.id);

  await target.selectOption(other.id);
  const otherTab = await page.context().newPage();
  await otherTab.goto(`${projects.replace("/api/v1/", "/app/")}/${other.id}`);
  await otherTab.getByLabel("Project name").fill("Gamma");
  await otherTab.getByRole("button", { name: "Save name" }).click();
  await expect(otherTab.getByRole("heading", { level: 1 })).toHaveText("Gamma");
  await expect(target).toHaveValue(other.id);
  await expect(save).toBeEnabled();

  await links.getByRole("button", { name: /^Remove link/ }).click();
  await expect(links.getByRole("listitem")).toHaveCount(0);
  const renamed = target.getByRole("option", { name: `Gamma · ID ${other.id}` });
  await expect(renamed).toHaveCount(1);
  await expect(target).toHaveValue("");
  await expect(save).toBeDisabled();

  await target.selectOption(other.id);
  await otherTab.getByRole("button", { name: "Archive project" }).click();
  await expect(otherTab.getByText("Archived", { exact: true })).toBeVisible();
  const rejected = page.waitForResponse(
    (response) =>
      response.url().endsWith("/herdr-monitoring/associations") &&
      response.request().method() === "POST",
  );
  await page.route("**/herdr-devices", (route) => route.fulfill({ status: 503 }), { times: 1 });
  await save.click();
  await expect(page.getByText(/Data are old/)).toBeVisible();
  expect((await rejected).status()).toBe(409);
  await expect(
    page.getByText("The server did not confirm the change.", { exact: false }),
  ).toBeVisible();
  await expect(
    target.getByRole("option", { name: `Linked project · ID ${linked.id}` }),
  ).toHaveCount(1);
  await expect(renamed).toHaveCount(0);
  await expect(target).toHaveValue("");
  await expect(save).toBeDisabled();
  await expect(links.getByRole("listitem")).toHaveCount(0);
});

test("shows distinct project and task references as the keyboard selection changes", async ({
  page,
  playwright,
}) => {
  const { target, save, projects, headers, createProject } = await openLinkPicker(
    page,
    playwright.request,
    E2E_USERS.herdrDuplicateTargets,
  );
  const projectName = "Monthly customer billing reconciliation for the Western region";
  const first = await createProject(projectName);
  const second = await createProject(projectName);
  const taskIds: string[] = [];
  for (let count = 0; count < 2; count++) {
    const response = await page.request.post(`${projects}/${first.id}/tasks`, {
      headers,
      data: { title: "Build", type: "FEATURE", creationKey: randomUUID() },
    });
    expect(response.status()).toBe(201);
    taskIds.push(((await response.json()).data as TaskItem).id);
  }
  await page.getByRole("button", { name: "Refresh observations" }).click();
  const links = page.getByRole("list", { name: "Saved agent links" });
  async function saveTargets(ids: string[], label: string, type: string) {
    const [firstId, secondId] = [...ids].sort();
    const firstReference = `${label} · ID ${firstId}`;
    const secondReference = `${label} · ID ${secondId}`;
    const firstText = page.getByText(firstReference, { exact: true }).and(page.locator("p"));
    const secondText = page.getByText(secondReference, { exact: true }).and(page.locator("p"));
    await expect(target.locator("option")).toHaveCount(3);
    await target.press("ArrowDown");
    await expect(target).toHaveValue(firstId!);
    await expect(firstText).toBeVisible();
    await expectNoHorizontalScroll(page);
    await save.click();
    await expect(links.getByText(`${type} · ${firstReference}`, { exact: true })).toBeVisible();
    await expect(save).toBeEnabled();

    await target.press("ArrowDown");
    await expect(target).toHaveValue(secondId!);
    await expect(secondText).toBeVisible();
    await expect(firstText).toHaveCount(0);
    await expectNoHorizontalScroll(page);
    await save.click();
    await expect(links.getByText(`${type} · ${secondReference}`, { exact: true })).toBeVisible();
  }

  await saveTargets([first.id, second.id], projectName, "Project");
  await page.getByRole("combobox", { name: "Target type" }).selectOption("task");
  await saveTargets(taskIds, `${projectName} / Build`, "Task");
  await expect(links.getByRole("listitem")).toHaveCount(4);
  await expectNoHorizontalScroll(page);

  for (const [remove, keep] of [[first.id, second.id], taskIds]) {
    const removeButton = links.getByRole("button", {
      name: new RegExp(`^Remove link to .* ID ${remove!.slice(-8)} for `),
    });
    await removeButton.click();
    await expect(links.getByText(new RegExp(remove!))).toHaveCount(0);
    await expect(links.getByText(new RegExp(keep!))).toBeVisible();
  }
  await expect(links.getByRole("listitem")).toHaveCount(2);
});

test("finds one target when a displayed reference is copied and pasted", async ({
  page,
  playwright,
}) => {
  const { target, projects, headers, createProject } = await openLinkPicker(
    page,
    playwright.request,
    E2E_USERS.herdrTargetSearch,
  );
  const projectName = "Alpha  East";
  const project = await createProject(projectName);
  await createProject(projectName);
  const taskTitle = "Build  now\nthen\ttest";
  const taskIds: string[] = [];
  for (let count = 0; count < 2; count++) {
    const response = await page.request.post(`${projects}/${project.id}/tasks`, {
      headers,
      data: { title: taskTitle, type: "FEATURE", creationKey: randomUUID() },
    });
    expect(response.status()).toBe(201);
    taskIds.push(((await response.json()).data as TaskItem).id);
  }
  await page.getByRole("button", { name: "Refresh observations" }).click();

  const targetType = page.getByRole("combobox", { name: "Target type" });
  const find = page.getByRole("searchbox", { name: "Find target" });
  for (const { type, id, label } of [
    { type: "project", id: project.id, label: "Alpha East" },
    { type: "task", id: taskIds[0]!, label: "Alpha East / Build now then test" },
  ]) {
    await targetType.selectOption(type);
    await expect(target.locator("option")).toHaveCount(3);
    await target.selectOption(id);
    const reference = `${label} · ID ${id}`;
    const displayed = page.getByText(reference, { exact: true }).and(page.locator("p"));
    await displayed.click();
    await displayed.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.keyboard.press("ControlOrMeta+C");
    await find.press("ControlOrMeta+V");
    await expect(find).toHaveValue(reference);
    await find.press("Enter");
    await expect(target.locator('option[value]:not([value=""])')).toHaveCount(1);
    await expect(target.getByRole("option", { name: reference, exact: true })).toHaveAttribute(
      "value",
      id,
    );
  }
});

for (const [count, owner, clearNewer] of [
  [21, E2E_USERS.herdrAlertsOnePage, false],
  [41, E2E_USERS.herdrAlertsTwoPages, false],
  [41, E2E_USERS.herdrAlertsNewerClear, true],
] as const) {
  const title = clearNewer
    ? "review 240 hides Newer alerts after all 20 newer alerts clear"
    : `returns to the correct page after the oldest of ${count} alerts clears`;
  test(title, async ({ page, playwright }) => {
    await signUp(page, owner);
    const path = (await page.getByRole("link", { name: "AI agents" }).getAttribute("href"))!;
    const origin = new URL(page.url()).origin;
    const enrolled = await page.request.post(
      path.replace("/app/", "/api/v1/").replace("/herdr-monitoring", "/herdr-devices"),
      { headers: { origin }, data: { enroll: true } },
    );
    expect(enrolled.status()).toBe(201);
    const { credential } = (await enrolled.json()).data as { credential: string };
    const connector = await playwright.request.newContext({
      baseURL: origin,
      extraHTTPHeaders: { authorization: `Bearer ${credential}` },
    });
    const ids = Array.from({ length: count }, () => randomUUID());
    const base = herdrBaseline(ids);
    base.observations = base.observations.map((observation) => ({
      ...observation,
      status: "working",
    }));
    try {
      async function send(data: unknown) {
        expect((await connector.post("/api/v1/herdr/intake", { data })).status()).toBe(204);
      }
      await send(base);
      await send(herdrSignal(base, 1));
      await send(herdrObservationBatch(base, base.observations, 2, "blocked"));

      await page.goto(path);
      const alerts = page.getByRole("list", { name: "Herdr notifications" }).getByRole("listitem");
      const older = page.getByRole("link", { name: "Older alerts" });
      const newer = page.getByRole("link", { name: "Newer alerts" });
      if (clearNewer) {
        const notice = page.getByText("More attention alerts are available.");
        const alertLabels = alerts.locator("p");
        const labels = (agents: string[]) =>
          agents.reverse().map((id) => `codex ${id.slice(0, 8)} · Observed Blocked`);
        await expect(alertLabels).toHaveText(labels(ids.slice(21)));
        const savedOlder = (await older.getAttribute("href"))!;

        await send(herdrObservationBatch(base, base.observations.slice(21), 3, "idle"));
        await expect(older).toHaveAttribute("href", savedOlder);
        await older.press("Enter");
        await expect(alertLabels).toHaveText(labels(ids.slice(1, 21)));
        await expect(notice).toBeVisible();
        await expect(older).toBeVisible();
        await expect(newer).toHaveCount(0);
        await expectNoHorizontalScroll(page);

        await older.press("Enter");
        await expect(alertLabels).toHaveText(labels(ids.slice(0, 1)));
        await expect(older).toHaveCount(0);
        await expect(newer).toBeVisible();

        await send(herdrObservationBatch(base, base.observations.slice(0, 1), 4, "idle"));
        await page.reload();
        await expect(alerts).toHaveCount(0);
        await expect(newer).toBeVisible();

        await send(herdrObservationBatch(base, base.observations.slice(1, 21), 5, "idle"));
        await page.reload();
        await expect(alerts).toHaveCount(0);
        await expect(older).toHaveCount(0);
        await expect(newer).toHaveCount(0);
        return;
      }
      await older.press("Enter");
      if (count === 21) {
        await expect(alerts).toHaveCount(1);
        await expect(alerts.first()).toContainText(ids[0]!.slice(0, 8));
      } else {
        await expect(alerts.first()).toContainText(ids[20]!.slice(0, 8));
      }
      await send(
        herdrObservation(base, base.observations[0]!, 3, "idle", new Date().toISOString()),
      );
      if (count === 41) {
        await older.press("Enter");
        await expect(alerts).toHaveCount(0);
      }
      await newer.press("Enter");
      await expect(alerts).toHaveCount(20);
      await expect(alerts.first()).toContainText(ids[20]!.slice(0, 8));
      await expect(alerts.last()).toContainText(ids[1]!.slice(0, 8));
      await expect(older).toHaveCount(0);
      await expect(page.getByText("More attention alerts are available.")).toHaveCount(0);
      await expectNoHorizontalScroll(page);
    } finally {
      await connector.dispose();
    }
  });
}

test("keeps monitoring data in scope when paging alerts or rejecting invalid queries", async ({
  page,
  request,
}) => {
  await signUp(page, E2E_USERS.herdrFilteredAlerts);
  const path = (await page.getByRole("link", { name: "AI agents" }).getAttribute("href"))!;
  const api = path.replace("/app/", "/api/v1/");
  const origin = new URL(page.url()).origin;
  const headers = { origin };

  async function enroll() {
    const response = await page.request.post(api.replace("/herdr-monitoring", "/herdr-devices"), {
      headers,
      data: { enroll: true },
    });
    expect(response.status()).toBe(201);
    return (await response.json()).data as { id: string; credential: string };
  }

  async function submit(credential: string, data: unknown) {
    const response = await request.post(`${origin}/api/v1/herdr/intake`, {
      headers: { authorization: `Bearer ${credential}` },
      data,
    });
    expect(response.status()).toBe(204);
  }

  const olderDevice = await enroll();
  const linkedAgents = Array.from({ length: 76 }, () => randomUUID());
  const olderBaseline = herdrBaseline(linkedAgents);
  await submit(olderDevice.credential, olderBaseline);
  await submit(olderDevice.credential, herdrSignal(olderBaseline, 1));
  const project = await page.request.post(api.replace("/herdr-monitoring", "/projects"), {
    headers,
    data: { name: "Project linked to the older device", creationKey: randomUUID() },
  });
  expect(project.status()).toBe(201);
  const { id: projectId } = (await project.json()).data as ProjectItem;
  await seedHerdrAlertFixtureLinks(olderDevice.id, olderBaseline.streamId, projectId, linkedAgents);

  const newerDevice = await enroll();
  const newerBaseline = herdrBaseline(Array.from({ length: 21 }, () => randomUUID()));
  for (const observation of newerBaseline.observations) observation.status = "working";
  await submit(newerDevice.credential, newerBaseline);
  await submit(newerDevice.credential, herdrSignal(newerBaseline, 1));
  await submit(
    newerDevice.credential,
    herdrObservationBatch(newerBaseline, newerBaseline.observations, 2, "blocked"),
  );

  const olderHeading = page.getByRole("heading", { name: `Device ${olderDevice.id}` });
  const newerHeading = page.getByRole("heading", { name: `Device ${newerDevice.id}` });
  const links = page.getByRole("list", { name: "Saved agent links" }).getByRole("listitem");
  const alerts = page.getByRole("list", { name: "Herdr notifications" }).getByRole("listitem");
  await page.goto(path);
  await expect(olderHeading).toBeVisible();
  await expect(links).toHaveCount(76);

  for (const [filter, value] of [
    ["deviceLimit", "1"],
    ["deviceId", newerDevice.id],
  ] as const) {
    await page.goto(`${path}?${filter}=${value}`);
    await expect(alerts).toHaveCount(20);
    await expect(newerHeading).toBeVisible();
    await expect(olderHeading).toHaveCount(0);
    await expect(links).toHaveCount(0);
    for (const [label, cursor, count] of [
      ["Older alerts", "olderAlerts", 1],
      ["Newer alerts", "newerAlerts", 20],
    ] as const) {
      await page.getByRole("link", { name: label }).click();
      await expect(alerts).toHaveCount(count);
      await expect(newerHeading).toBeVisible();
      await expect(olderHeading).toHaveCount(0);
      await expect(links).toHaveCount(0);
      const { searchParams } = new URL(page.url());
      expect(searchParams.get(filter)).toBe(value);
      expect(searchParams.get(cursor)).toBeTruthy();
      expect([...searchParams.keys()].sort()).toEqual([filter, cursor].sort());
      const reading = page.waitForRequest((r) => new URL(r.url()).pathname === api);
      await page.getByRole("button", { name: "Refresh observations" }).click();
      const query = new URL((await reading).url()).searchParams;
      expect(Object.fromEntries(query)).toEqual({
        profiles: "true",
        [cursor]: searchParams.get(cursor),
        ...(filter === "deviceId" ? { deviceId: value } : {}),
      });
    }

    for (const invalid of ["olderAlerts=invalid", "utm_source=bookmark"]) {
      await test.step(`rejects ${invalid} with ${filter}`, async () => {
        const query = `?${filter}=${value}&${invalid}`;
        expect((await page.request.get(`${api}${query}`)).status()).toBe(400);
        const response = await page.goto(`${path}${query}`);
        const html = await response!.text();
        expect(html.includes(olderDevice.id)).toBe(false);
        expect(html.includes(projectId)).toBe(false);
        await expect(page.getByText("Invalid monitoring query.")).toBeVisible();
        await expect(olderHeading).toHaveCount(0);
        await expect(newerHeading).toHaveCount(0);
        await expect(links).toHaveCount(0);
      });
    }
  }
});

test("shows both limits and links an alerting agent outside the agent list", async ({
  page,
  playwright,
}) => {
  await signUp(page, E2E_USERS.herdrAlerts);
  const path = (await page.getByRole("link", { name: "AI agents" }).getAttribute("href"))!;
  const api = path.replace("/app/", "/api/v1/");
  const origin = new URL(page.url()).origin;
  const enrolled = await page.request.post(api.replace("/herdr-monitoring", "/herdr-devices"), {
    headers: { origin },
    data: { enroll: true },
  });
  expect(enrolled.status()).toBe(201);
  const { id: deviceId, credential } = (await enrolled.json()).data as {
    id: string;
    credential: string;
  };
  const created = await page.request.post(api.replace("/herdr-monitoring", "/projects"), {
    headers: { origin },
    data: { name: "Alert project", creationKey: randomUUID() },
  });
  expect(created.status()).toBe(201);
  const { id: projectId } = (await created.json()).data as ProjectItem;

  const ids = Array.from({ length: 257 }, () => randomUUID()).sort();
  const base = herdrBaseline(ids.slice(0, 256));
  base.observations = base.observations.map((observation) => ({
    ...observation,
    status: "working",
  }));
  const overflow = herdrBaseline([ids[256]!]).observations[0]!;
  const connector = await playwright.request.newContext({
    baseURL: origin,
    extraHTTPHeaders: { authorization: `Bearer ${credential}` },
  });
  try {
    async function send(data: unknown) {
      expect((await connector.post("/api/v1/herdr/intake", { data })).status()).toBe(204);
    }
    await send(base);
    await send(herdrSignal(base, 1));
    await send(herdrObservation(base, overflow, 2, "working", new Date().toISOString()));
    const blocked = herdrSignal(base, 3);
    await send({
      ...blocked,
      kind: "observations",
      observations: base.observations.map((observation) => ({
        ...observation,
        status: "blocked",
        observedAt: blocked.sentAt,
        observationId: randomUUID(),
      })),
    });
    await send(herdrObservation(base, overflow, 4, "blocked", new Date().toISOString()));
  } finally {
    await connector.dispose();
  }

  await page.goto(path);
  const alerts = page.getByRole("list", { name: "Herdr notifications" });
  const agent = page.getByRole("combobox", { name: "Agent session", exact: true });
  const overflowKey = `${deviceId}/${base.streamId}/${overflow.agentSessionId}`;
  await expect(page.getByRole("button", { name: "Needs attention 256" })).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(256);
  await expect(page.getByText(/Counts and list include only the first 256/)).toBeVisible();
  await expect(page.getByText("Shows the first 256 observed agents.")).toBeVisible();
  await expect(page.getByText("More attention alerts are available.")).toBeVisible();
  await expect(alerts.getByRole("listitem")).toHaveCount(20);
  await expect(alerts.getByText(new RegExp(overflow.agentSessionId.slice(0, 8)))).toBeVisible();

  await page.getByRole("link", { name: "Older alerts" }).press("Enter");
  await expect(page.getByRole("link", { name: "Newer alerts" })).toBeVisible();
  await expect(alerts.getByText(new RegExp(ids[236]!.slice(0, 8)))).toBeVisible();
  await expect(agent.locator(`option[value="${overflowKey}"]`)).toHaveCount(0);
  await page.getByRole("link", { name: "Newer alerts" }).press("Enter");
  await expect(agent.locator(`option[value="${overflowKey}"]`)).toHaveCount(1);

  await agent.selectOption(overflowKey);
  await page.getByRole("combobox", { name: "Target", exact: true }).selectOption(projectId);
  await page.getByRole("button", { name: "Link agent session" }).press("Enter");
  await expect(
    page.getByRole("list", { name: "Saved agent links" }).getByRole("listitem"),
  ).toContainText(overflow.agentSessionId.slice(0, 8));
  await expectNoHorizontalScroll(page);
});

test("live agents show confirmed profiles, scoped links and lost coverage", async ({
  page,
  request,
}) => {
  await signUp(page, E2E_USERS.herdrLive);
  const link = page.getByRole("link", { name: "AI agents", exact: true });
  const path = (await link.getAttribute("href"))!;
  const api = path.replace("/app/", "/api/v1/").replace("/herdr-monitoring", "");
  const headers = { origin: new URL(page.url()).origin };
  async function post(suffix: string, data: object) {
    const r = await page.request.post(api + suffix, { headers, data });
    expect(r.ok(), suffix + " " + r.status()).toBe(true);
    return (await r.json()).data;
  }
  async function inspect(label: string) {
    for (const width of [1440, 360]) {
      await page.setViewportSize({ width, height: 900 });
      for (const colorScheme of ["dark", "light"] as const) {
        await page.emulateMedia({ colorScheme });
        await expectNoHorizontalScroll(page);
        await page.screenshot({
          fullPage: true,
          animations: "disabled",
          path: test.info().outputPath(label + "-" + width + "-" + colorScheme + ".png"),
        });
        expect(await scanAccessibility(page)).toEqual([]);
      }
    }
  }
  await expectPageCsp(page, await page.goto(path));
  await expect(page.getByRole("link", { name: "Open Herdr devices" })).toHaveAttribute(
    "href",
    path.replace("monitoring", "devices"),
  );
  const project = await post("/projects", { name: "Aurora", creationKey: randomUUID() });
  const projectId = project.id;
  const timer = api + "/timer";
  expect(
    (
      await page.request.patch(timer, {
        headers,
        data: { action: "start", projectId, revision: 0, requestKey: randomUUID() },
      })
    ).ok(),
  ).toBe(true);
  await inspect("empty");
  await ageGitHubE2eTimer(projectId, "herdrLive");
  expect(
    (
      await page.request.patch(timer, {
        headers,
        data: { action: "stop", billable: false, revision: 1, requestKey: randomUUID() },
      })
    ).ok(),
  ).toBe(true);
  const legacy = await post("/herdr-devices", { enroll: true, name: "Studio" });
  const core = await post("/herdr-devices", {
    enroll: true,
    name: "Engineering workstation in the north office",
  });
  await page.reload();
  await expect(page.getByText("Awaiting baseline", { exact: true })).toHaveCount(2);
  await expect(page.getByText("All active devices are offline.")).toBeVisible();
  await expect(page.getByText("No agent observations.")).toBeVisible();
  const task = await post("/projects/" + projectId + "/tasks", {
    title: "Draft",
    type: "FEATURE",
    creationKey: randomUUID(),
  });
  const sessions = await page.request.get(api + "/herdr-monitoring/targets?type=workSession");
  async function send(credential: string, data: unknown) {
    expect(
      (
        await request.post("/api/v1/herdr/intake", {
          headers: { authorization: "Bearer " + credential },
          data,
        })
      ).status(),
    ).toBe(204);
  }
  const base = herdrBaseline();
  await send(legacy.credential, base);
  await send(legacy.credential, herdrSignal(base, 1));
  for (const [i, target] of [
    { type: "task", projectId, taskId: task.id },
    (await sessions.json()).data.items[0].target,
  ].entries()) {
    await post("/herdr-monitoring/associations", {
      agent: {
        deviceId: legacy.id,
        streamId: base.streamId,
        agentSessionId: base.observations[i]!.agentSessionId,
      },
      target,
    });
  }
  const states = ["working", "blocked", "done", "idle", "unknown"] as const;
  async function assign(batch: typeof base, name: string, index: number) {
    const profile = await post("/herdr-profiles", { name, role: "REVIEWER" });
    await post("/herdr-profiles/assignments", {
      action: "assign",
      deviceId: core.id,
      firstStreamId: batch.streamId,
      agentSessionId: batch.observations[index]!.agentSessionId,
      assignmentRevision: 0,
      profileId: profile.id,
    });
  }
  const prior = herdrBaseline([randomUUID()]);
  const current = herdrBaseline(
    states.map(() => randomUUID()),
    new Date().toISOString(),
  );
  for (const batch of [prior, current]) {
    batch.durableSessions = true;
    batch.observations.forEach((row, i) => {
      row.provider = "herdr-core";
      row.slotId = String(i).repeat(64);
      row.agentType = "claude";
      row.status = states[i]!;
    });
  }
  await send(core.credential, prior);
  await assign(prior, "Earlier", 0);
  current.endedSessionIds = [prior.observations[0]!.agentSessionId];
  current.observations[1]!.projectId = projectId;
  await send(core.credential, current);
  await send(core.credential, herdrSignal(current, 1));
  await assign(current, "Orion", 1);
  const detail = await page.request.get(api + "/herdr-monitoring?profiles=true");
  expect(
    JSON.stringify(
      (await detail.json()).data.devices.flatMap((d: { readings: unknown[] }) => d.readings),
    ),
  ).toContain("Earlier");
  expect(
    (
      await page.request.patch(api + "/projects/" + projectId, {
        headers,
        data: { archive: true, revision: project.revision },
      })
    ).ok(),
  ).toBe(true);
  await page.goto(path + "?deviceLimit=1");
  const table = page.getByRole("table", { name: "Agents" });
  await expect(table).toContainText("Orion");
  const name = "Engineering workstation in the north office · Desk";
  expect(
    (await page.request.patch(api + "/herdr-devices/" + core.id, { headers, data: { name } })).ok(),
  ).toBe(true);
  await page.getByRole("button", { name: "Refresh observations" }).click();
  await expect(table).toContainText(name);
  await expect(table.locator("tbody tr")).toHaveCount(5);
  await expect(table).not.toContainText("Studio");
  await expect(table).not.toContainText("Earlier");
  await expect(table.locator("tbody tr").first()).toContainText("Orion");
  await expect(table.locator("tbody tr").first()).toContainText("Reviewer");
  await expect(
    page.getByRole("list", { name: "Saved agent links" }).getByRole("listitem"),
  ).toHaveCount(1);
  await page.getByRole("link", { name: "Show all devices" }).click();
  const rows = table.locator("tbody tr");
  await expect(rows).toHaveCount(7);
  await expect(rows.locator("td:nth-child(2) > div")).toHaveText([
    "Needs attention",
    "Needs attention",
    "Working",
    "Working",
    "Finished turn",
    "Idle",
    "Unknown",
  ]);
  await expect(rows.first()).toContainText("Orion");
  await expect(rows.first()).toContainText("Automatic link to Aurora");
  await expect(table.getByText(/· Archived/)).toHaveCount(3);
  await expect(table).toContainText("Draft");
  await expect(table).toContainText("Work session");
  await expect(rows.nth(2)).toContainText("Unassigned");
  await expect(table).not.toContainText("Earlier");
  const choice = page.getByRole("combobox", { name: "Agent session" });
  await expect(
    choice
      .locator("option")
      .filter({ hasText: current.observations[0]!.agentSessionId.slice(0, 8) }),
  ).toContainText("Unassigned");
  await expect(choice).toContainText("Orion · Reviewer");
  await expect(page.getByText("Online devices").locator("..").getByRole("strong")).toHaveText(
    "2 / 2",
  );
  await expect(table.getByText(/^Claude Code · /)).toHaveCount(5);
  await expect(table.getByText(/^Codex · /)).toHaveCount(2);
  await expect(table.getByText("Herdr Core", { exact: true })).toHaveCount(5);
  await expect(table.getByText("Herdr", { exact: true })).toHaveCount(2);
  await inspect("full-list");
  const live = page.getByRole("region", { name: "Live agents" });
  const search = live.getByRole("searchbox");
  for (const [term, n] of [
    ["orion", 1],
    ["CLAUDE", 5],
    ["Claude Code", 5],
    ["herdr-core", 5],
    ["Herdr Core", 5],
    ["codex", 2],
    ["reviewer", 1],
    ["studio", 2],
    ["aurora", 3],
  ] as const) {
    await search.fill(term);
    await search.press("Enter");
    await expect(rows).toHaveCount(n);
  }
  await expect(live.getByRole("combobox", { name: "Agent type" }).locator("option")).toHaveText([
    "Agent type",
    "Claude Code",
    "Codex",
  ]);
  const attention = live.getByRole("button", { name: "Needs attention 2" });
  await attention.press("Enter");
  await expect(rows).toHaveCount(2);
  await expect(attention).toHaveAttribute("aria-pressed", "true");
  await attention.press("Enter");
  await expect(attention).toHaveAttribute("aria-pressed", "false");
  await expect(rows).toHaveCount(3);
  await expect(search).toHaveValue("aurora");
  await attention.press("Enter");
  await expect(rows).toHaveCount(2);
  for (const [name, value] of Object.entries({
    Device: core.id,
    Project: projectId,
    Role: "Reviewer",
    "Agent type": "claude",
    State: "blocked",
  })) {
    await live.getByRole("combobox", { name, exact: true }).selectOption(value);
    await expect(live.getByText("1 of 7 agents")).toBeVisible();
  }
  await search.fill("Earlier");
  await expect(live.getByText("No matching agents.")).toBeVisible();
  await live.getByRole("button", { name: "Clear filters" }).click();
  await expect(rows).toHaveCount(7);
  expect(new URL(page.url()).search).toBe("");
  await send(
    legacy.credential,
    herdrObservationBatch(
      base,
      base.observations.map((row, i) => ({ ...row, agentType: i === 0 ? "pi" : "opencode" })),
      2,
      "working",
    ),
  );
  await page.getByRole("button", { name: "Refresh observations" }).click();
  for (const label of ["OpenCode", "Pi"]) {
    await expect(table.getByText(new RegExp("^" + label + " · "))).toBeVisible();
    await expect(
      live
        .getByRole("combobox", { name: "Agent type" })
        .getByRole("option", { name: label, exact: true }),
    ).toHaveCount(1);
  }
  await send(core.credential, herdrSignal(current, 2, "gap"));
  expect(
    (await page.request.delete(api + "/herdr-devices/" + legacy.id, { headers, data: {} })).ok(),
  ).toBe(true);
  await page.goto(path);
  await expect(rows.locator("td:nth-child(2) > div")).toHaveText(Array(7).fill("Unknown"));
  for (const label of ["Working", "Idle", "Needs attention", "Finished turn", "Unknown"])
    await expect(table).toContainText(new RegExp("Last observed " + label + " · .*UTC"));
  await expect(live.getByRole("button", { name: "Working 0" })).toBeVisible();
  await expect(page.getByText("Revoked", { exact: true })).toBeVisible();
  await expect(page.getByText("Stale observations", { exact: true })).toHaveCount(2);
  await expect(page.getByText("Online devices").locator("..").getByRole("strong")).toHaveText(
    /\/ 1/,
  );
  await inspect("lost-coverage");
  const initialSession = page.waitForResponse("/api/v1/me");
  await page.goto("/app");
  expect((await initialSession).ok()).toBe(true);
  const navigation = page.waitForRequest((r) => r.isNavigationRequest() && r.url().endsWith(path));
  const liveSession = page.waitForResponse("/api/v1/me");
  await link.click();
  await navigation;
  expect((await liveSession).ok()).toBe(true);
  // Finish the dashboard session check before sign-out can redirect it during Forward.
  const dashboardSession = page.waitForResponse("/api/v1/me");
  await page.goBack();
  expect((await dashboardSession).ok()).toBe(true);
  await expect(link).toHaveAttribute("href", path);
  expect((await page.request.post("/api/auth/sign-out", { headers, data: {} })).ok()).toBe(true);
  await page.goForward();
  await expect(page).toHaveURL(/sign-in/);
  await expect(page.locator("body")).not.toContainText("Orion");
});

test("automatic reads preserve edits, stop when hidden or offline and report old data", async ({
  page,
  playwright,
  request,
}) => {
  await page.clock.install();
  const { deviceId, baseline, credential, projects, headers, target, save, createProject } =
    await openLinkPicker(page, playwright.request, E2E_USERS.herdrAuto);
  const project = await createProject("Polar");
  await page.getByRole("button", { name: "Refresh observations" }).click();
  await target.selectOption(project.id);
  const field = page.getByRole("searchbox", { name: "Find target" });
  const filter = page.getByRole("searchbox", { name: "Search agents" });
  await filter.fill("codex");
  await field.fill("x".repeat(herdrTargetSearchMaxLength + 1));
  await field.press("Enter");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(target).toHaveValue(project.id);
  await field.fill("draft");
  const y = await page.evaluate(() => scrollY);
  const reads: string[] = [];
  let linkChange = false;
  const devices = projects.replace("/projects", "/herdr-devices");
  const monitoring = projects.replace("/projects", "/herdr-monitoring");
  page.on("request", (r) => {
    const { pathname, search } = new URL(r.url());
    if (
      linkChange &&
      (pathname === monitoring + "/associations" || pathname === monitoring + "/targets")
    )
      return;
    if (r.resourceType() === "fetch" || pathname.endsWith("/herdr-monitoring"))
      reads.push(r.method() + " " + pathname + search);
  });
  const expectReads = (updates: number, names: number) =>
    expect([...reads].sort()).toEqual([
      ...Array(names).fill("GET " + devices),
      ...Array(updates).fill("GET " + monitoring + "?profiles=true"),
    ]);
  let fail = false;
  await page.route("**/herdr-devices", (route) =>
    fail ? route.fulfill({ status: 503 }) : route.continue(),
  );
  const observation = herdrObservation(
    baseline,
    baseline.observations[0]!,
    2,
    "idle",
    new Date().toISOString(),
  );
  expect(
    (
      await request.post("/api/v1/herdr/intake", {
        headers: { authorization: "Bearer " + credential },
        data: observation,
      })
    ).status(),
  ).toBe(204);
  const minute = () => page.clock.fastForward(60001);
  await minute();
  await expect(page.getByRole("button", { name: "Idle 1" })).toBeAttached();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("draft");
  await expect(filter).toHaveValue("codex");
  await expect(target).toHaveValue(project.id);
  await expect(save).toBeEnabled();
  expect(await page.evaluate(() => scrollY)).toBe(y);
  const hide = (value: boolean) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
      document.dispatchEvent(new Event("visibilitychange"));
    }, value);
  await hide(true);
  await minute();
  expectReads(1, 0);
  const time = page.locator("main p time").first();
  const checked = await time.getAttribute("datetime");
  expect(
    (
      await request.post("/api/v1/herdr/intake", {
        headers: { authorization: "Bearer " + credential },
        data: herdrObservation(
          baseline,
          baseline.observations[0]!,
          3,
          "working",
          new Date().toISOString(),
        ),
      })
    ).status(),
  ).toBe(204);
  expect(
    (
      await page.request.post(devices, { headers, data: { enroll: true, name: "Second desk" } })
    ).status(),
  ).toBe(201);
  const desk = page.getByRole("heading", { name: /Second desk/ });
  fail = true;
  await hide(false);
  await expect(page.getByText(/Data are old. Checked at/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Idle 1" })).toBeAttached();
  expect(await time.getAttribute("datetime")).toBe(checked);
  await expect(desk).toHaveCount(0);
  expectReads(2, 1);
  await expect(field).toBeFocused();
  fail = false;
  await minute();
  await expect(desk).toBeVisible();
  await expect(page.getByText(/Data are old/)).toHaveCount(0);
  expectReads(3, 2);
  // Start the write just before the next tick. Its timeout is 30 seconds.
  await page.clock.fastForward(50000);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/herdr-monitoring/associations", async (route) => {
    await gate;
    await route.fulfill({ status: 201, json: { data: {} } });
  });
  linkChange = true;
  const changing = page.waitForRequest("**/herdr-monitoring/associations");
  await save.press("Enter");
  await changing;
  await page.clock.fastForward(15000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(save).toBeDisabled();
  await expect(target).toHaveValue("");
  expectReads(3, 2);
  release();
  const notice = page.getByText(/The server did not confirm the change/);
  await expect(notice).toBeFocused();
  await expect(save).toBeEnabled();
  expectReads(4, 3);
  await expect(page.getByRole("button", { name: "Working 1" })).toBeAttached();
  await field.focus();
  const path = projects.replace("/projects", "/herdr-devices/") + deviceId;
  expect((await page.request.delete(path, { headers, data: {} })).ok()).toBe(true);
  await minute();
  await expect(page.getByText("Revoked", { exact: true })).toBeVisible();
  await expect(page.getByText(/Data are old/)).toHaveCount(0);
  await expect(field).toHaveValue("draft");
  await expect(save).toBeDisabled();
  await minute();
  expectReads(5, 3);
  await expect(field).toBeFocused();
  expect((await page.request.post("/api/auth/sign-out", { headers, data: {} })).ok()).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page).toHaveURL(/sign-in/);
});

test("Refresh queues one fresh read after delayed names or failed observations", async ({
  page,
  playwright,
}) => {
  await page.clock.install();
  const { projects, deviceId, headers } = await openLinkPicker(
    page,
    playwright.request,
    E2E_USERS.herdrQueue,
  );
  const devices = projects.replace("/projects", "/herdr-devices");
  expect((await page.request.post(devices, { headers, data: { enroll: true } })).ok()).toBe(true);
  const refresh = page.getByRole("button", { name: "Refresh observations" });
  let names = 0;
  page.on("request", (r) => {
    if (r.url().endsWith(devices)) names++;
  });
  for (const [pattern, name] of [
    ["**/herdr-devices", "Elm"],
    ["**/herdr-monitoring?*", "Birch"],
  ] as const) {
    let start!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      pattern,
      async (route) => {
        const response = await route.fetch();
        start();
        await gate;
        await route.fulfill(name === "Elm" ? { response } : { status: 503 });
      },
      { times: 1 },
    );
    await page.clock.fastForward(60001);
    await started;
    expect(
      (await page.request.patch(devices + "/" + deviceId, { headers, data: { name } })).ok(),
    ).toBe(true);
    await refresh.click();
    await refresh.click();
    release();
    await expect(page.getByRole("heading", { name: new RegExp(name) })).toBeVisible();
    await expect(page.getByText(/Data are old/)).toHaveCount(0);
    expect(names).toBe(name === "Elm" ? 2 : 3);
  }
});

test("keeps the requested unread count when a link interrupts Refresh", async ({
  page,
  playwright,
}) => {
  const { target, save, createProject, deviceId } = await openLinkPicker(
    page,
    playwright.request,
    E2E_USERS.herdrLinkCount,
  );
  const project = await createProject("North");
  const alerts = page.getByRole("link", { name: /^Alerts/ });
  await expect(alerts).toHaveAccessibleName("Alerts");
  await seedAlertEvents(deviceId, new Date());
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let summaries = 0,
    observations = 0;
  page.on("request", (r) => {
    if (r.url().includes("/herdr-monitoring?profiles=true")) observations++;
  });
  await page.route("**/herdr-alerts/summary", async (route) => {
    const response = await route.fetch();
    if (++summaries === 1) await gate;
    await route.fulfill({ response });
  });
  await page.getByRole("button", { name: "Refresh observations" }).click();
  await target.selectOption(project.id);
  await expect.poll(() => summaries).toBe(1);
  await expect(save).toBeEnabled();
  await save.press("Enter");
  await expect(save).toBeDisabled();
  release();
  await expect(page.getByRole("button", { name: /^Remove link to Project · North/ })).toBeVisible();
  await expect(alerts).toHaveAccessibleName("Alerts 1 unread");
  expect(summaries).toBe(2);
  expect(observations).toBe(2);
});
