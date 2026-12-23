import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  parseGitHubAppConfig,
  resolveGitHubConnection,
} from "@/modules/github-repositories/connection";

const workspaceId = randomUUID();
const binding = {
  workspaceId,
  appId: 11,
  installationId: 22,
  accountId: 33,
  accountType: "User",
  repositoryId: 44,
};
const fingerprint = createHash("sha256").update(JSON.stringify(binding)).digest("hex");
const pilot = {
  workspaceId,
  binding: fingerprint,
  repositoryId: "44",
  appId: null,
  accessLost: false,
};
const empty = { ...pilot, binding: null, repositoryId: null };
const saved = { ...pilot, binding: "app", appId: "11" };
const verify = { purpose: "verify" } as const;

beforeEach(() => {
  vi.stubEnv("GITHUB_APP_ID", "11");
  vi.stubEnv("GITHUB_PILOT_BINDING", JSON.stringify(binding));
  vi.stubEnv("GITHUB_PILOT_PRIVATE_KEY", "synthetic");
});
afterEach(() => vi.unstubAllEnvs());

it.each([
  undefined,
  "",
  " ",
  "0",
  "01",
  "-1",
  "1.5",
  "1e2",
  "1\n",
  "9007199254740992",
  "11111111111111111",
])("keeps the App off for an absent or invalid ID (%s)", (value) => {
  expect(parseGitHubAppConfig(value)).toBeNull();
});
it.each(["1", "9007199254740991"])("accepts a canonical GitHub ID (%s)", (appId) => {
  expect(parseGitHubAppConfig(appId)).toEqual({ appId });
});

it.each(["read", "verify"] as const)(
  "never falls back to the pilot for saved slots during %s",
  (purpose) => {
    const options = { purpose };
    expect(resolveGitHubConnection(workspaceId, saved, { ...options, app: null })).toEqual({
      connection: null,
      reason: "app_disabled",
    });
    expect(
      resolveGitHubConnection(workspaceId, saved, { ...options, app: { appId: "12" } }),
    ).toEqual({ connection: null, reason: "wrong_app" });
    for (const slot of [
      saved,
      { ...saved, accessLost: true },
      { ...saved, binding: fingerprint },
    ]) {
      expect(resolveGitHubConnection(workspaceId, slot, options)).toEqual({
        connection: null,
        reason: "recheck_required",
      });
    }
    expect(resolveGitHubConnection(workspaceId, { ...saved, appId: null }, options).reason).toBe(
      "wrong_app",
    );
    expect(resolveGitHubConnection(randomUUID(), saved, options).reason).toBe("wrong_workspace");
    expect(resolveGitHubConnection(randomUUID(), pilot, options).reason).toBe("wrong_workspace");
    expect(
      resolveGitHubConnection(workspaceId, { ...pilot, binding: "b".repeat(64) }, options).reason,
    ).toBe("binding_changed");
    expect(resolveGitHubConnection(workspaceId, pilot, options)).toEqual({
      connection: { binding, fingerprint, privateKey: "synthetic" },
      reason: null,
    });
    vi.stubEnv("GITHUB_PILOT_PRIVATE_KEY", "");
    expect(resolveGitHubConnection(workspaceId, pilot, options).reason).toBe("pilot_unavailable");
  },
);

it("reserves new connections and recovery for pilot verification", () => {
  for (const slot of [null, empty]) {
    expect(resolveGitHubConnection(workspaceId, slot).reason).toBe("disconnected");
    expect(resolveGitHubConnection(workspaceId, slot, verify).connection?.fingerprint).toBe(
      fingerprint,
    );
  }
  const lost = { ...pilot, accessLost: true };
  expect(resolveGitHubConnection(workspaceId, lost).reason).toBe("access_lost");
  expect(resolveGitHubConnection(workspaceId, lost, verify).connection?.fingerprint).toBe(
    fingerprint,
  );
  expect(resolveGitHubConnection(workspaceId, { ...pilot, repositoryId: "45" }).reason).toBe(
    "binding_changed",
  );
  vi.stubEnv("GITHUB_PILOT_BINDING", "");
  expect(resolveGitHubConnection(workspaceId, empty, verify).reason).toBe("pilot_unavailable");
});
