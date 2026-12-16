import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { checkProductionConfig } from "../../../../.github/scripts/check-production-config.mts";
import { releaseProduction } from "../../../../.github/scripts/release-production.mts";
import { parseAuthEnv } from "@/lib/env/server";
import {
  matchesProductionMigrationEndpoint,
  productionDatabaseUrl,
  productionRoles,
} from "@/lib/env/production";

const endpoint = "ep-production.region.aws.neon.tech";
const stable = "https://stable.example.com";
const candidate = "https://candidate.vercel.app";
const env = {
  PRODUCTION_DB_ENDPOINT: endpoint,
  PRODUCTION_ORIGIN: stable,
  DIRECT_URL: `postgresql://devws_prod_migrate:synthetic@${endpoint}/devws_prod?sslmode=verify-full`,
  VERCEL_PROJECT_ID: "prj_Example",
  VERCEL_ORG_ID: "team_Example",
  VERCEL_TOKEN: "synthetic-token",
  VERCEL_AUTOMATION_BYPASS_SECRET: "synthetic-bypass",
};
const settings = () => `
DEVWS_DEPLOYMENT=production
BETTER_AUTH_URL=${stable}
AUTH_TRUSTED_PROXY=vercel
PRODUCTION_DB_ENDPOINT=${endpoint}
`;
const secrets = ["DATABASE_URL", "BETTER_AUTH_SECRET", "SIGNUP_ALLOWED_EMAILS"].map((key) => ({
  key,
  target: ["production"],
  type: "sensitive",
}));
function checkSettings(payload: unknown) {
  return checkProductionConfig(env, "vercel", async () => Response.json(payload), settings);
}

describe("Vercel v10 production settings", () => {
  it("accepts a complete v10 response", async () => {
    await expect(
      checkSettings({ envs: secrets, hiddenProductionEnvCount: 0 }),
    ).resolves.toBeUndefined();
  });

  it.each([
    secrets,
    { envs: secrets },
    { envs: secrets, hiddenProductionEnvCount: 1 },
    { envs: secrets, pagination: { count: 3, next: 1, prev: null } },
    { envs: secrets, pagination: { count: 99, next: null, prev: null } },
  ])("rejects a response without a complete list", async (payload) => {
    await expect(checkSettings(payload)).rejects.toThrow("invalid_vercel_setting");
  });

  it.each([
    { target: ["production", "preview"] },
    { target: ["production", "development"] },
    { customEnvironmentIds: ["env_Custom"] },
    { type: "encrypted", visibility: "secret" },
  ])("rejects a secret with another scope or type", async (changes) => {
    const envs = [{ ...secrets[0], ...changes }, ...secrets.slice(1)];
    await expect(checkSettings({ envs, hiddenProductionEnvCount: 0 })).resolves.toContain(
      "Production only",
    );
  });

  it("rejects a duplicate stored only in Preview", async () => {
    const envs = [...secrets, { ...secrets[0], target: ["preview"] }];
    await expect(checkSettings({ envs, hiddenProductionEnvCount: 0 })).resolves.toContain(
      "exactly one",
    );
  });
});

it.each(["runtime", "migration", "backup"] as const)(
  "rejects a cloned branch for the %s URL",
  (role) => {
    const host = role === "runtime" ? endpoint.replace(".", "-pooler.") : endpoint;
    const url = `postgresql://${productionRoles[role]}:synthetic@${host}/devws_prod?sslmode=verify-full`;
    expect(productionDatabaseUrl(url, role, endpoint)).not.toBeNull();
    expect(
      productionDatabaseUrl(url.replace("ep-production", "ep-clone"), role, endpoint),
    ).toBeNull();
    expect(productionDatabaseUrl(url, role, undefined)).toBeNull();
  },
);

it("requires the endpoint for a manual production migration", () => {
  expect(matchesProductionMigrationEndpoint(env.DIRECT_URL, undefined)).toBe(false);
  expect(matchesProductionMigrationEndpoint(env.DIRECT_URL, endpoint)).toBe(true);
  expect(
    matchesProductionMigrationEndpoint("postgresql://dev:synthetic@127.0.0.1/devws_dev", undefined),
  ).toBe(true);
});

function releaseFixture(allowlist: string, initial: string | null = "dpl_Previous") {
  let assignment = initial;
  const calls: string[] = [];
  const commands = {
    stage: vi.fn(async () => {
      calls.push("stage");
      return candidate;
    }),
    smoke: vi.fn(async () => {
      calls.push("smoke");
      expect(assignment).toBe("dpl_New");
    }),
  };
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "api.vercel.com") {
      expect(url.searchParams.get("teamId")).toBe(env.VERCEL_ORG_ID);
      expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${env.VERCEL_TOKEN}`);
      if (init?.method === "POST") {
        if (url.pathname === "/v10/projects/prj_Example/promote/dpl_New") {
          calls.push("promote");
          assignment = "dpl_New";
        } else {
          expect(url.pathname).toBe(`/v9/projects/prj_Example/rollback/${initial}`);
          calls.push("restore");
          assignment = initial;
        }
        return new Response(null, { status: 202 });
      }
      if (url.pathname === "/now/aliases/stable.example.com") {
        return Response.json({
          alias: "stable.example.com",
          deploymentId: assignment,
          projectId: env.VERCEL_PROJECT_ID,
          uid: "alias_Stable",
        });
      }
      if (init?.method === "DELETE") {
        expect(url.pathname).toBe("/now/aliases/alias_Stable");
        calls.push("restore");
        assignment = null;
        return new Response(null, { status: 204 });
      }
      expect(url.pathname).toMatch(/^\/v13\/deployments\//);
      const id = url.pathname.endsWith("candidate.vercel.app") ? "dpl_New" : assignment;
      return id
        ? Response.json({
            id,
            projectId: env.VERCEL_PROJECT_ID,
            readyState: "READY",
            target: "production",
          })
        : new Response(null, { status: 404 });
    }
    expect(url.href).toBe(`${candidate}/api/v1/ready`);
    const bypass = new Headers(init?.headers).get("x-vercel-protection-bypass");
    if (!bypass) {
      calls.push("challenge");
      return Response.json(
        {
          error: { code: 401, message: "Protected deployment" },
          protection: {
            vercel_auth_callback: `https://vercel.com/sso-api?url=${encodeURIComponent(candidate)}`,
          },
        },
        { status: 401 },
      );
    }
    expect(bypass).toBe(env.VERCEL_AUTOMATION_BYPASS_SECRET);
    expect(assignment).toBe(initial);
    calls.push("ready");
    try {
      parseAuthEnv({
        DEVWS_DEPLOYMENT: "production",
        BETTER_AUTH_URL: stable,
        AUTH_TRUSTED_PROXY: "vercel",
        BETTER_AUTH_SECRET: "s".repeat(32),
        SIGNUP_ALLOWED_EMAILS: allowlist,
      });
      return Response.json({ data: { status: "ready" } });
    } catch {
      return new Response(null, { status: 503 });
    }
  };
  return {
    calls,
    commands,
    assignment: () => assignment,
    run: () => releaseProduction(env, commands, request, async () => {}),
  };
}

it("leaves the previous release live when an invalid runtime secret fails readiness", async () => {
  const release = releaseFixture("invalid-secret");
  await expect(release.run()).rejects.toThrow("candidate verification failed");
  expect(release.calls).toEqual(["stage", "challenge", "ready"]);
  expect(release.assignment()).toBe("dpl_Previous");
});

it("checks candidate readiness before promotion and checks the stable deployment afterward", async () => {
  const release = releaseFixture("owner@example.com");
  await release.run();
  expect(release.calls).toEqual(["stage", "challenge", "ready", "promote", "smoke"]);
  expect(release.assignment()).toBe("dpl_New");
});

it.each(["dpl_Previous", null])(
  "restores the original assignment %s when stable checks fail",
  async (initial) => {
    const release = releaseFixture("owner@example.com", initial);
    release.commands.smoke.mockImplementationOnce(async () => {
      release.calls.push("smoke");
      throw new Error("synthetic smoke failure");
    });
    await expect(release.run()).rejects.toThrow("previous assignment was verified");
    expect(release.calls).toEqual(["stage", "challenge", "ready", "promote", "smoke", "restore"]);
    expect(release.assignment()).toBe(initial);
  },
);

it("catches an idle client error before it can expose a synthetic PostgreSQL detail", () => {
  const source = `
    import { EventEmitter } from "node:events";
    import { withGuardedClient } from ${JSON.stringify(new URL("../../scripts/guarded-pg-client.ts", import.meta.url).href)};
    const client = new EventEmitter();
    client.connect = async () => {};
    client.end = async () => {};
    try {
      await withGuardedClient(client, (signal) => new Promise((resolve) => {
        signal.addEventListener("abort", () => process.stdout.write("Operation stopped.\\n"));
        setImmediate(() => client.emit("error", Object.assign(new Error("Connection stopped"), {
          detail: "SYNTHETIC_DATABASE_ERROR_DETAIL",
        })));
      }));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", source], {
    encoding: "utf8",
  });
  expect(child.status).toBe(1);
  expect(child.stdout).toBe("Operation stopped.\n");
  expect(child.stderr).toBe("Database connection failed.\n");
});
