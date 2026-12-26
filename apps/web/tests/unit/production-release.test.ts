import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Console } from "node:console";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { checkProductionConfig } from "../../../../.github/scripts/check-production-config.mts";
import { releaseProduction } from "../../../../.github/scripts/release-production.mts";
import {
  matchesProductionMigrationEndpoint,
  productionDatabaseUrl,
  productionRoles,
} from "@/lib/env/production";

const endpoint = "ep-production.region.aws.neon.tech";
const stable = "https://stable.example.com";
const candidate = "https://candidate.vercel.app";
const env = {
  DEPLOY_SHA: "a".repeat(40),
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
EMAIL_VERIFICATION_TRANSPORT=resend
EMAIL_VERIFICATION_FROM=sender@example.invalid
PRODUCTION_DB_ENDPOINT=${endpoint}
`;
const secrets = [
  "DATABASE_URL",
  "BETTER_AUTH_SECRET",
  "SIGNUP_ALLOWED_EMAILS",
  "RESEND_API_KEY",
].map((key) => ({
  key,
  target: ["production"],
  type: "sensitive",
}));
function checkSettings(payload: unknown) {
  return checkProductionConfig(env, "vercel", async () => Response.json(payload), settings);
}

it.each([
  "GITHUB_PILOT_BINDING",
  "GITHUB_PILOT_PRIVATE_KEY",
  "GITHUB_APP_ID",
  "GITHUB_APP_SLUG",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
  "GITHUB_WEBHOOK_SECRET",
])("blocks %s before production migration, including empty and hidden settings", async (key) => {
  const message = `Remove ${key} from production. GitHub connections are disabled.`;
  await expect(checkProductionConfig({ ...env, [key]: "synthetic" }, undefined)).resolves.toBe(
    message,
  );
  await expect(
    checkProductionConfig(env, "vercel", vi.fn(), () => settings() + key + "="),
  ).resolves.toBe(message);
  const check = (target: string[] | undefined) =>
    checkSettings({
      envs: [...secrets, { key, target, type: "sensitive" }],
      hiddenProductionEnvCount: 0,
    });
  await expect(check(["production", "preview"])).resolves.toBe(message);
  await expect(check(undefined)).resolves.toBe(message);
  await expect(check(["preview"])).resolves.toBeUndefined();
});

describe("production Stripe configuration", () => {
  const names = ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_PRO_PRICE_ID"];
  const prefixes = ["sk_live_", "rk_live_", "pk_live_"];

  it.each(names.flatMap((name) => prefixes.map((prefix) => [name, prefix] as const)))(
    "rejects %s with prefix %s in workflow inputs and Vercel settings",
    async (name, prefix) => {
      const value = `${prefix}synthetic`;
      const message = `${name} must not contain a Stripe live-mode key.`;
      const request = vi.fn<typeof fetch>();
      await expect(
        checkProductionConfig(
          { ...env, PRODUCTION_ENABLED: "true", [name]: value },
          undefined,
          request,
        ),
      ).resolves.toBe(message);
      await expect(
        checkProductionConfig(env, "vercel", request, () => `${settings()}\n${name}=${value}`),
      ).resolves.toBe(message);
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each(["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"])(
    "stops the release before migration when %s is a production Secret it cannot read",
    async (name) => {
      const message = `Remove ${name} from the Vercel production settings. Its Secret value cannot be checked before migration, and production billing is not enabled.`;
      const withSecret = {
        envs: [...secrets, { key: name, target: ["production"], type: "sensitive" }],
        hiddenProductionEnvCount: 0,
      };
      // Metadata only: the value is hidden, so a live key could not be detected here.
      await expect(checkSettings(withSecret)).resolves.toBe(message);
      // A pulled placeholder entry alone also stops the release.
      await expect(
        checkProductionConfig(
          env,
          "vercel",
          async () => Response.json({ envs: secrets, hiddenProductionEnvCount: 0 }),
          () => `${settings()}\n${name}=`,
        ),
      ).resolves.toBe(message);
      // A Preview-only variable does not affect production.
      await expect(
        checkSettings({
          envs: [...secrets, { key: name, target: ["preview"], type: "sensitive" }],
          hiddenProductionEnvCount: 0,
        }),
      ).resolves.toBeUndefined();
    },
  );

  it("accepts optional test-mode settings", async () => {
    await expect(
      checkProductionConfig(
        env,
        "vercel",
        async () => Response.json({ envs: secrets, hiddenProductionEnvCount: 0 }),
        () => `${settings()}\nSTRIPE_PRO_PRICE_ID=price_synthetic`,
      ),
    ).resolves.toBeUndefined();
  });
});

it(
  "runs the first production config check from a checkout without dependencies",
  { timeout: 30_000 },
  () => {
    const root = resolve(import.meta.dirname, "../../../..");
    const checkout = mkdtempSync(join(tmpdir(), "devws-clean-config-"));
    try {
      // Copy the checkout paths that the first workflow step can access before pnpm install.
      for (const file of [
        ".github/scripts/check-production-config.mts",
        "apps/web/scripts/vercel-env-metadata.ts",
        "apps/web/src/lib/env/production.ts",
        "apps/web/src/lib/env/mail.ts",
        "apps/web/src/lib/env/billing.ts",
      ]) {
        mkdirSync(dirname(join(checkout, file)), { recursive: true });
        cpSync(join(root, file), join(checkout, file));
      }
      const result = spawnSync(process.execPath, [".github/scripts/check-production-config.mts"], {
        cwd: checkout,
        env: { ...env, NODE_ENV: "test", PRODUCTION_ENABLED: "true" },
        encoding: "utf8",
      });
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Production configuration check passed.");
    } finally {
      rmSync(checkout, { recursive: true, force: true });
    }
  },
);

describe("Vercel v10 production settings", () => {
  it("accepts a complete v10 response", async () => {
    await expect(
      checkSettings({ envs: secrets, hiddenProductionEnvCount: 0 }),
    ).resolves.toBeUndefined();
  });

  it("requires the Resend key and rejects capture in production", async () => {
    await expect(
      checkSettings({
        envs: secrets.filter(({ key }) => key !== "RESEND_API_KEY"),
        hiddenProductionEnvCount: 0,
      }),
    ).resolves.toContain("RESEND_API_KEY Secret");
    await expect(
      checkSettings({
        envs: [...secrets, { key: "EMAIL_CAPTURE_DIR", target: ["production"] }],
        hiddenProductionEnvCount: 0,
      }),
    ).resolves.toContain("Remove EMAIL_CAPTURE_DIR");
  });

  it.each([200, 206])("rejects a partial response with status %s", async (status) => {
    await expect(
      checkProductionConfig(
        env,
        "vercel",
        async () =>
          Response.json(
            { envs: secrets, hiddenProductionEnvCount: 0 },
            {
              status,
              headers: { "Content-Range": "items 0-2/4" },
            },
          ),
        settings,
      ),
    ).resolves.toContain("Could not check the Vercel production variables");
  });

  it("requires HTTP 200 for a complete response", async () => {
    await expect(
      checkProductionConfig(
        env,
        "vercel",
        async () => Response.json({ envs: secrets, hiddenProductionEnvCount: 0 }, { status: 201 }),
        settings,
      ),
    ).resolves.toContain("Could not check the Vercel production variables");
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

it(
  "keeps the encoded and decoded migration password out of local output",
  { timeout: 30_000 },
  () => {
    const password = "synthetic-mask@value";
    const encoded = encodeURIComponent(password);
    const script = fileURLToPath(
      new URL("../../../../.github/scripts/check-production-config.mts", import.meta.url),
    );
    const child = spawnSync(process.execPath, [script], {
      env: {
        ...env,
        NODE_ENV: "test",
        PRODUCTION_ENABLED: "true",
        GITHUB_ACTIONS: "false",
        DIRECT_URL: env.DIRECT_URL.replace(":synthetic@", `:${encoded}@`),
      },
      encoding: "utf8",
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toBe("Production configuration check passed.\n");
    for (const stream of [child.stdout, child.stderr]) {
      expect(stream).not.toContain(encoded);
      expect(stream).not.toContain(password);
    }
    expect(child.stderr).toBe("");
  },
);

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

it("permits an explicit Prisma test schema without relaxing production URL checks", () => {
  expect(
    matchesProductionMigrationEndpoint(
      "postgresql://dev:synthetic@127.0.0.1/devws_test?schema=fixture",
      undefined,
    ),
  ).toBe(true);
  expect(matchesProductionMigrationEndpoint(`${env.DIRECT_URL}&schema=fixture`, endpoint)).toBe(
    false,
  );
});

type AliasRequest = {
  type: string;
  toDeploymentId: string;
  requestedAt: number;
  jobStatus: string;
};

function releaseFixture(initial: string | null = "dpl_Previous") {
  let assignment = initial;
  let job: AliasRequest | undefined;
  const calls: string[] = [];
  const controls = {
    candidateInfo: { meta: { githubCommitSha: env.DEPLOY_SHA } } as Record<string, unknown>,
    stage() {},
    promote: () => {
      controls.finishPromotion();
    },
    finishPromotion: () => {
      job = { type: "promote", toDeploymentId: "dpl_New", requestedAt: 1, jobStatus: "succeeded" };
      assignment = "dpl_New";
    },
    setJob: (value: AliasRequest) => {
      job = value;
    },
    assign: (id: string | null) => {
      assignment = id;
    },
    stableDeployment: () => assignment,
    aliasDeployment: () => assignment,
    pause: async () => {},
    appResponse: (() => undefined) as (origin: string, path: string) => Response | undefined,
  };
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (url.hostname === "api.vercel.com") {
      expect(url.searchParams.get("teamId")).toBe(env.VERCEL_ORG_ID);
      expect(headers.get("Authorization")).toBe(`Bearer ${env.VERCEL_TOKEN}`);
      if (init?.method === "POST") {
        if (url.pathname === "/v10/projects/prj_Example/promote/dpl_New") {
          calls.push("promote");
          controls.promote();
        } else {
          calls.push("restore");
          expect(url.pathname).toBe(`/v9/projects/prj_Example/rollback/${initial}`);
          assignment = initial;
        }
        return new Response(null, { status: 202 });
      }
      if (url.pathname === "/v9/projects/prj_Example") {
        expect(url.searchParams.get("rollbackInfo")).toBe("true");
        return Response.json({ id: env.VERCEL_PROJECT_ID, lastAliasRequest: job });
      }
      if (init?.method === "DELETE") {
        calls.push("restore");
        expect(url.pathname).toBe("/now/aliases/alias_Stable");
        assignment = null;
        return new Response(null, { status: 204 });
      }
      if (url.pathname === "/now/aliases/stable.example.com") {
        return Response.json({
          alias: "stable.example.com",
          deploymentId: controls.aliasDeployment(),
          projectId: env.VERCEL_PROJECT_ID,
          uid: "alias_Stable",
        });
      }
      expect(url.pathname).toMatch(/^\/v13\/deployments\//);
      const id = url.pathname.endsWith("candidate.vercel.app")
        ? "dpl_New"
        : controls.stableDeployment();
      return id
        ? Response.json({
            id,
            projectId: env.VERCEL_PROJECT_ID,
            ...(url.pathname.endsWith("candidate.vercel.app") ? controls.candidateInfo : {}),
            readyState: "READY",
            target: "production",
          })
        : new Response(null, { status: 404 });
    }

    expect([candidate, stable]).toContain(url.origin);
    expect(headers.get("Authorization")).toBeNull();
    const bypass = headers.get("x-vercel-protection-bypass");
    if (init?.redirect === "manual") {
      expect(url.href).toBe(`${candidate}/api/v1/ready`);
      expect(bypass).toBeNull();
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
    const staged = url.origin === candidate;
    calls.push(`${staged ? "candidate" : "stable"}${url.pathname}`);
    expect(bypass).toBe(staged ? env.VERCEL_AUTOMATION_BYPASS_SECRET : null);
    if (!staged) expect(assignment).toBe("dpl_New");
    const override = controls.appResponse(url.origin, url.pathname);
    if (override) return override;
    switch (url.pathname) {
      case "/api/v1/health":
        return Response.json({ data: { status: "ok" } });
      case "/api/v1/ready":
        return Response.json({ data: { status: "ready" } });
      case "/sign-in":
        return new Response("<title>Sign in · Developer Workspace</title>");
      case "/api/v1/workspaces":
        return Response.json({ error: { code: "UNAUTHENTICATED" } }, { status: 401 });
      default:
        throw new Error("Unexpected request");
    }
  };
  return {
    controls,
    setJob: controls.setJob,
    assign: controls.assign,
    calls,
    assignment: () => assignment,
    run: () =>
      releaseProduction(
        env,
        {
          async stage() {
            calls.push("stage");
            controls.stage();
            return candidate;
          },
        },
        request,
        () => controls.pause(),
      ),
  };
}

const smokePaths = ["/api/v1/health", "/api/v1/ready", "/sign-in", "/api/v1/workspaces"];
const candidateChecks = ["stage", "challenge", ...smokePaths.map((path) => `candidate${path}`)];
const publicChecks = smokePaths.map((path) => `stable${path}`);
const pendingPromotion = {
  type: "promote",
  toDeploymentId: "dpl_New",
  requestedAt: 1,
  jobStatus: "pending",
};

it.each([
  {},
  { meta: {} },
  { meta: { githubCommitSha: "b".repeat(40) } },
  { meta: { githubCommitSha: env.DEPLOY_SHA }, gitSource: { sha: "b".repeat(40) } },
  { meta: { githubCommitSha: env.DEPLOY_SHA, gitCommitSha: "b".repeat(40) } },
])("stops before promotion without a matching candidate commit %#", async (info) => {
  const release = releaseFixture();
  release.controls.candidateInfo = info;
  await expect(release.run()).rejects.toThrow("candidate verification failed");
  expect(release.calls).toEqual(["stage"]);
  expect(release.assignment()).toBe("dpl_Previous");
});

it.each([{ gitSource: { sha: env.DEPLOY_SHA } }, { meta: { gitCommitSha: env.DEPLOY_SHA } }])(
  "accepts a matching Vercel commit field %#",
  async (info) => {
    const release = releaseFixture();
    release.controls.candidateInfo = info;
    await release.run();
    expect(release.calls).toContain("promote");
  },
);

it("requires the run SHA before staging", async () => {
  const stage = vi.fn();
  await expect(releaseProduction({ ...env, DEPLOY_SHA: "" }, { stage }, vi.fn())).rejects.toThrow(
    "Invalid production release configuration",
  );
  expect(stage).not.toHaveBeenCalled();
});

it("checks the protected candidate before promotion and the public deployment afterward", async () => {
  const release = releaseFixture();
  await release.run();
  expect(release.calls).toEqual([...candidateChecks, "promote", ...publicChecks]);
  expect(release.assignment()).toBe("dpl_New");
});

it.each([false, true])(
  "keeps the bypass secret out of both streams, with a failed request: %s",
  async (fails) => {
    const release = releaseFixture();
    const bypass = env.VERCEL_AUTOMATION_BYPASS_SECRET;
    let healthRequests = 0;
    release.controls.appResponse = (origin, path) => {
      if (origin !== candidate || path !== "/api/v1/health") return;
      healthRequests++;
      if (fails && healthRequests === 1) throw new Error(`Candidate request failed: ${bypass}`);
      return Response.json(
        { data: { status: "ok" }, message: bypass },
        { status: fails ? 500 : 200 },
      );
    };

    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    vi.stubGlobal("console", new Console(process.stdout, process.stderr));
    try {
      if (fails) {
        await expect(release.run()).rejects.toThrow("candidate verification failed");
        expect(healthRequests).toBe(6);
      } else {
        await expect(release.run()).resolves.toBeUndefined();
        expect(healthRequests).toBe(1);
      }
      expect(stdout.mock.calls.map(([chunk]) => String(chunk)).join("")).not.toContain(bypass);
      expect(stderr.mock.calls.map(([chunk]) => String(chunk)).join("")).not.toContain(bypass);
    } finally {
      vi.unstubAllGlobals();
      stdout.mockRestore();
      stderr.mockRestore();
    }
  },
);

it("sends no promotion request when candidate readiness fails", async () => {
  const release = releaseFixture();
  release.controls.appResponse = (_, path) =>
    path === "/api/v1/ready" ? Response.json({ data: { status: "invalid" } }) : undefined;
  await expect(release.run()).rejects.toThrow("candidate verification failed");
  expect(release.calls).toEqual(candidateChecks.slice(0, 4));
  expect(release.assignment()).toBe("dpl_Previous");
});

it("sends no promotion request when a ready candidate fails the sign-in check", async () => {
  const release = releaseFixture();
  release.controls.appResponse = (_, path) =>
    path === "/sign-in" ? new Response("Unexpected sign-in page") : undefined;
  await expect(release.run()).rejects.toThrow("candidate verification failed");
  expect(release.calls).toEqual(candidateChecks.slice(0, 5));
  expect(release.assignment()).toBe("dpl_Previous");
});

it.each([false, true])(
  "waits for the first promotion and assignment, with a lost POST response: %s",
  async (lost) => {
    const release = releaseFixture(null);
    release.controls.promote = () => {
      release.setJob(pendingPromotion);
      if (lost) throw new Error("Connection reset after provider accepted the request");
    };
    let pauses = 0;
    release.controls.pause = async () => {
      pauses++;
      expect(release.calls).toEqual([...candidateChecks, "promote"]);
      if (pauses === 9) release.setJob({ ...pendingPromotion, jobStatus: "succeeded" });
      if (pauses === 10) release.assign("dpl_New");
    };
    await release.run();
    expect(pauses).toBe(10);
    expect(release.calls).toEqual([...candidateChecks, "promote", ...publicChecks]);
  },
);

it.each(["dpl_New", "dpl_Other"])(
  "requires owner action for an unconfirmed promotion when the provider reports %s",
  async (id) => {
    const release = releaseFixture(null);
    release.controls.promote = () => {
      release.setJob({
        ...pendingPromotion,
        toDeploymentId: id,
        jobStatus: id === "dpl_New" ? "pending" : "succeeded",
      });
      throw new Error("Lost POST response");
    };
    await expect(release.run()).rejects.toThrow("Owner action required");
    expect(release.calls).toEqual([...candidateChecks, "promote"]);
    expect(release.assignment()).toBeNull();
  },
);

it("requires owner action when a lost POST assigns the candidate but reports success for another deployment", async () => {
  const release = releaseFixture(null);
  release.controls.promote = () => {
    release.assign("dpl_New");
    release.setJob({ ...pendingPromotion, toDeploymentId: "dpl_Other", jobStatus: "succeeded" });
    throw new Error("Lost POST response");
  };
  await expect(release.run()).rejects.toThrow("Owner action required");
  expect(release.calls).toEqual([...candidateChecks, "promote"]);
  expect(release.assignment()).toBe("dpl_New");
});

it("requires owner action when a lost POST leaves the same failed candidate request in place", async () => {
  const release = releaseFixture();
  release.setJob({ ...pendingPromotion, jobStatus: "failed" });
  release.controls.promote = () => {
    throw new Error("Lost POST response");
  };
  await expect(release.run()).rejects.toThrow("Owner action required");
  expect(release.calls).toEqual([...candidateChecks, "promote"]);
  expect(release.assignment()).toBe("dpl_Previous");
});

it("verifies the previous assignment after the candidate's promotion fails", async () => {
  const release = releaseFixture(null);
  release.controls.promote = () => {
    release.setJob({ ...pendingPromotion, jobStatus: "failed" });
  };
  await expect(release.run()).rejects.toThrow("previous assignment was verified");
  expect(release.calls).toEqual([...candidateChecks, "promote"]);
  expect(release.assignment()).toBeNull();
});

it.each([
  ["dpl_Previous", "failed"],
  ["dpl_Previous", "skipped"],
  [null, "failed"],
  [null, "skipped"],
])(
  "stops at the first recovery conflict with previous deployment %s and promotion result %s",
  async (initial, jobStatus) => {
    const release = releaseFixture(initial);
    const recoveryLookup = vi
      .fn(() => release.assignment())
      .mockImplementationOnce(() => {
        release.assign("dpl_New");
        return "dpl_Other";
      });
    release.controls.promote = () => {
      release.setJob({ ...pendingPromotion, jobStatus });
      release.controls.stableDeployment = recoveryLookup;
    };
    await expect(release.run()).rejects.toThrow("Owner action required");
    expect(release.calls).toEqual([...candidateChecks, "promote"]);
    expect(recoveryLookup).toHaveBeenCalledTimes(1);
  },
);

it("leaves a concurrent first assignment in place when staging completes", async () => {
  const release = releaseFixture(null);
  release.controls.stage = () => release.assign("dpl_Other");
  await expect(release.run()).rejects.toThrow("Owner action required");
  expect(release.calls).toEqual(["stage"]);
  expect(release.assignment()).toBe("dpl_Other");
});

it("checks the stable assignment again after the protected smoke checks", async () => {
  const release = releaseFixture(null);
  release.controls.appResponse = (_, path) => {
    if (path === "/api/v1/workspaces") release.assign("dpl_Other");
    return undefined;
  };
  await expect(release.run()).rejects.toThrow("Owner action required");
  expect(release.calls).toEqual(candidateChecks);
  expect(release.assignment()).toBe("dpl_Other");
});

it.each(["dpl_Other", "unverified"])(
  "makes no recovery request if the public check sees assignment %s",
  async (assignment) => {
    const release = releaseFixture();
    release.controls.appResponse = (origin, path) => {
      if (origin === stable && path === "/sign-in") {
        release.assign(assignment);
        return new Response("Unexpected sign-in page");
      }
    };
    await expect(release.run()).rejects.toThrow("Owner action required");
    expect(release.calls).toEqual([...candidateChecks, "promote", ...publicChecks.slice(0, 3)]);
    expect(release.assignment()).toBe(assignment);
  },
);

it("does not recover over a new provider assignment request while the candidate still serves", async () => {
  const release = releaseFixture();
  release.controls.appResponse = (origin, path) => {
    if (origin === stable && path === "/sign-in") {
      release.setJob({ ...pendingPromotion, toDeploymentId: "dpl_Other", requestedAt: 2 });
      return new Response("Unexpected sign-in page");
    }
  };
  await expect(release.run()).rejects.toThrow("Owner action required");
  expect(release.calls).toEqual([...candidateChecks, "promote", ...publicChecks.slice(0, 3)]);
  expect(release.assignment()).toBe("dpl_New");
});

it("keeps the first release alias when it points to another deployment", async () => {
  const release = releaseFixture(null);
  release.controls.appResponse = (origin, path) => {
    if (origin === stable && path === "/sign-in") return new Response("Unexpected sign-in page");
  };
  release.controls.aliasDeployment = () => "dpl_Other";

  await expect(release.run()).rejects.toThrow("Owner action required");
  expect(release.calls).toEqual([...candidateChecks, "promote", ...publicChecks.slice(0, 3)]);
  expect(release.assignment()).toBe("dpl_New");
});

it("keeps the first release alias when the stable assignment changes after the alias lookup", async () => {
  const release = releaseFixture(null);
  release.controls.appResponse = (origin, path) => {
    if (origin === stable && path === "/sign-in") return new Response("Unexpected sign-in page");
  };
  release.controls.aliasDeployment = () => {
    const id = release.assignment();
    release.assign("dpl_Other");
    return id;
  };

  await expect(release.run()).rejects.toThrow("Owner action required");
  expect(release.calls).toEqual([...candidateChecks, "promote", ...publicChecks.slice(0, 3)]);
  expect(release.assignment()).toBe("dpl_Other");
});

it.each(["dpl_Previous", null])(
  "restores the original assignment %s when stable checks fail and the candidate owns the domain",
  async (initial) => {
    const release = releaseFixture(initial);
    release.controls.appResponse = (origin, path) => {
      if (origin === stable && path === "/sign-in") return new Response("Unexpected sign-in page");
    };
    await expect(release.run()).rejects.toThrow("previous assignment was verified");
    expect(release.calls).toEqual([
      ...candidateChecks,
      "promote",
      ...publicChecks.slice(0, 3),
      "restore",
    ]);
    expect(release.assignment()).toBe(initial);
  },
);

it(
  "catches an idle client error before it can expose a synthetic PostgreSQL detail",
  { timeout: 30_000 },
  () => {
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
  },
);
