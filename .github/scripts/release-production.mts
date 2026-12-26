import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { isVercelAuthChallenge } from "../../apps/web/scripts/check-deployment-protection.ts";
import { productionDatabaseUrl } from "../../apps/web/src/lib/env/production.ts";

class ReleaseError extends Error {}

type ReleaseCommands = {
  stage(): Promise<string>;
};

function httpsOrigin(value: string | undefined) {
  const url = URL.parse(value ?? "");
  return url?.protocol === "https:" && !url.port && url.origin === value ? url : null;
}

export async function releaseProduction(
  env: Readonly<Record<string, string | undefined>>,
  commands: ReleaseCommands,
  request: typeof fetch = fetch,
  pause = () => new Promise<void>((resolve) => setTimeout(resolve, 10_000)),
) {
  const stable = httpsOrigin(env.PRODUCTION_ORIGIN);
  const { VERCEL_TOKEN, VERCEL_ORG_ID, VERCEL_PROJECT_ID, VERCEL_AUTOMATION_BYPASS_SECRET } = env;
  if (
    !stable ||
    !/^[0-9a-f]{40}$/.test(env.DEPLOY_SHA ?? "") ||
    !VERCEL_TOKEN ||
    !VERCEL_AUTOMATION_BYPASS_SECRET ||
    !/^team_[A-Za-z0-9]+$/.test(VERCEL_ORG_ID ?? "") ||
    !/^prj_[A-Za-z0-9]+$/.test(VERCEL_PROJECT_ID ?? "") ||
    !productionDatabaseUrl(env.DIRECT_URL, "migration", env.PRODUCTION_DB_ENDPOINT)
  ) {
    throw new ReleaseError("Invalid production release configuration.");
  }

  const stableHost = stable.hostname;
  async function api(path: string, method = "GET") {
    const url = new URL(path, "https://api.vercel.com");
    url.searchParams.set("teamId", VERCEL_ORG_ID!);
    return request(url, {
      method,
      headers: {
        Authorization: `Bearer ${VERCEL_TOKEN}`,
        ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
      },
      body: method === "POST" ? "{}" : undefined,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  }

  async function changeAssignment(path: string, method: "POST" | "DELETE") {
    const response = await api(path, method);
    await response.body?.cancel();
    if (!response.ok) throw new Error("Could not change the production deployment assignment.");
  }

  async function deployment(hostname: string) {
    const response = await api(`/v13/deployments/${encodeURIComponent(hostname)}`);
    if (response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Could not check the production deployment assignment.");
    }
    const data = await response.json();
    if (
      typeof data?.id !== "string" ||
      !/^dpl_[A-Za-z0-9]+$/.test(data.id) ||
      data.projectId !== VERCEL_PROJECT_ID ||
      data.readyState !== "READY" ||
      data.target !== "production"
    ) {
      throw new Error("Unexpected production deployment assignment.");
    }
    if (hostname !== stableHost) {
      // GET /v13/deployments reports the GitHub commit in deployment metadata.
      const commits = [
        data.meta?.githubCommitSha,
        data.meta?.gitCommitSha,
        data.gitSource?.sha,
      ].filter((sha) => sha !== undefined);
      if (!commits.length || commits.some((sha) => sha !== env.DEPLOY_SHA)) {
        throw new Error("The candidate commit does not match the run.");
      }
    }
    return data.id as string;
  }

  const projectPath = `/v9/projects/${VERCEL_PROJECT_ID}`;
  async function promotionStatus() {
    // Match the project lookup used by the pinned Vercel CLI.
    const response = await api(`${projectPath}?rollbackInfo=true`);
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new Error("Could not check the production promotion.");
    }
    const project = await response.json();
    if (project?.id !== VERCEL_PROJECT_ID) throw new Error("Unexpected production project.");
    return project.lastAliasRequest;
  }

  async function waitForPromotion(id: string, previousRequestTime: unknown) {
    for (let attempt = 0; attempt < 19; attempt++) {
      const job = await promotionStatus().catch(() => undefined);
      if (
        job?.type === "promote" &&
        job.toDeploymentId === id &&
        typeof job.requestedAt === "number" &&
        job.requestedAt > 0 &&
        (typeof previousRequestTime !== "number" || job.requestedAt > previousRequestTime)
      ) {
        const { jobStatus, requestedAt } = job;
        if (jobStatus === "succeeded" || jobStatus === "failed" || jobStatus === "skipped") {
          return { jobStatus, requestedAt };
        }
      }
      if (attempt < 18) await pause();
    }
    throw new ReleaseError("The production promotion result is uncertain. Owner action required.");
  }

  async function stableAssignment() {
    try {
      return await deployment(stableHost);
    } catch {
      throw new ReleaseError("The stable domain assignment is unknown. Owner action required.");
    }
  }

  function unexpectedAssignment() {
    return new ReleaseError("The stable domain assignment has changed. Owner action required.");
  }

  async function waitForAssignment(expected: string | null, whilePending: string | null) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const current = await stableAssignment();
      if (current === expected) return;
      if (current !== whilePending) throw unexpectedAssignment();
      if (attempt < 5) await pause();
    }
    throw new ReleaseError(
      "The expected stable domain assignment is unconfirmed. Owner action required.",
    );
  }

  async function smoke(origin: URL, bypass?: string) {
    const headers = bypass ? { "x-vercel-protection-bypass": bypass } : undefined;
    const checks: [string, number, (response: Response) => Promise<boolean>][] = [
      ["/api/v1/health", 200, async (response) => (await response.json())?.data?.status === "ok"],
      ["/api/v1/ready", 200, async (response) => (await response.json())?.data?.status === "ready"],
      [
        "/sign-in",
        200,
        async (response) => (await response.text()).includes("Sign in · Developer Workspace"),
      ],
      [
        "/api/v1/workspaces",
        401,
        async (response) => {
          const body = await response.json();
          return body?.error?.code === "UNAUTHENTICATED" && !Object.hasOwn(body, "data");
        },
      ],
    ];
    for (const [path, status, validate] of checks) {
      let passed = false;
      for (let attempt = 0; attempt < 6; attempt++) {
        const response = await request(new URL(path, origin), {
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
        }).catch(() => null);
        if (response?.status === status) {
          passed = await validate(response).catch(() => false);
          break;
        }
        await response?.body?.cancel();
        if (attempt < 5) await pause();
      }
      if (!passed) throw new Error("Production smoke check failed.");
    }
  }

  const previous = await stableAssignment();
  async function restoreAssignment(id: string) {
    if ((await stableAssignment()) !== id) throw unexpectedAssignment();
    if (previous !== null) {
      await changeAssignment(`${projectPath}/rollback/${previous}`, "POST");
    } else {
      const response = await api(`/now/aliases/${encodeURIComponent(stableHost)}`);
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Could not read the initial production alias.");
      }
      const alias = await response.json();
      if (
        alias?.alias !== stableHost ||
        (alias.projectId !== undefined && alias.projectId !== VERCEL_PROJECT_ID) ||
        (alias.deploymentId ?? alias.deployment?.id) !== id ||
        typeof alias.uid !== "string" ||
        !/^[A-Za-z0-9_-]+$/.test(alias.uid) ||
        (await stableAssignment()) !== id
      ) {
        throw unexpectedAssignment();
      }
      await changeAssignment(`/now/aliases/${alias.uid}`, "DELETE");
    }
    await waitForAssignment(previous, id);
  }

  let id: string;
  try {
    const candidate = httpsOrigin(await commands.stage());
    if (
      !candidate ||
      !/^[a-z0-9-]+\.vercel\.app$/.test(candidate.hostname) ||
      candidate.hostname === stable.hostname
    ) {
      throw new Error("The CLI did not return a valid candidate URL.");
    }
    const candidateId = await deployment(candidate.hostname);
    if (!candidateId || candidateId === previous) {
      throw new Error("Could not identify the new production deployment.");
    }
    id = candidateId;
    if ((await stableAssignment()) !== previous) throw unexpectedAssignment();
    const protectedResponse = await request(new URL("/api/v1/ready", candidate), {
      headers: { Accept: "text/html, application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    const protectedByVercel = await isVercelAuthChallenge(protectedResponse, candidate.origin);
    await protectedResponse.body?.cancel().catch(() => undefined);
    if (!protectedByVercel) throw new Error("The candidate must require Vercel Authentication.");
    await smoke(candidate, VERCEL_AUTOMATION_BYPASS_SECRET);
  } catch {
    if ((await stableAssignment()) !== previous) throw unexpectedAssignment();
    throw new ReleaseError("Production candidate verification failed before promotion.");
  }

  const baseline = await promotionStatus().catch(() => {
    throw new ReleaseError("The production promotion state is unknown. Owner action required.");
  });
  if (baseline?.jobStatus === "pending" || baseline?.jobStatus === "in-progress") {
    throw new ReleaseError(
      "A production assignment request is in progress. Owner action required.",
    );
  }
  if ((await stableAssignment()) !== previous) throw unexpectedAssignment();

  try {
    await changeAssignment(`/v10/projects/${VERCEL_PROJECT_ID}/promote/${id}`, "POST");
  } catch {
    // The provider can accept a request even when its response is lost.
  }
  const promotion = await waitForPromotion(id, baseline?.requestedAt);
  if (promotion.jobStatus === "succeeded") {
    await waitForAssignment(id, previous);
    try {
      await smoke(stable);
    } catch {
      await recover();
    }
    if ((await stableAssignment()) !== id) throw unexpectedAssignment();
  } else {
    const current = await stableAssignment();
    if (current === previous) {
      throw new ReleaseError("Production promotion failed. The previous assignment was verified.");
    }
    if (current !== id) throw unexpectedAssignment();
    await recover();
  }

  async function recover() {
    try {
      const job = await promotionStatus();
      if (
        job?.type !== "promote" ||
        job.toDeploymentId !== id ||
        job.requestedAt !== promotion.requestedAt ||
        job.jobStatus !== promotion.jobStatus
      ) {
        throw unexpectedAssignment();
      }
      await restoreAssignment(id);
    } catch {
      throw new ReleaseError("Production release recovery is unconfirmed. Owner action required.");
    }
    throw new ReleaseError("Production release failed. The previous assignment was verified.");
  }
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), "production-release-"));
  const stdout = join(directory, "url");
  const exec = promisify(execFile);
  const childEnv = { ...process.env };
  delete childEnv.DIRECT_URL;
  delete childEnv.VERCEL_AUTOMATION_BYPASS_SECRET;
  async function vercel(...args: string[]) {
    await exec(".github/scripts/vercel-cli.sh", ["Production Vercel command", ...args], {
      env: { ...childEnv, VERCEL_STDOUT: stdout },
    });
  }
  try {
    await releaseProduction(process.env, {
      async stage() {
        await vercel(
          "deploy",
          "--prebuilt",
          "--prod",
          "--skip-domain",
          "--archive=tgz",
          "--env",
          "DEVWS_DEPLOYMENT=production",
          "--env",
          `PRODUCTION_DB_ENDPOINT=${process.env.PRODUCTION_DB_ENDPOINT}`,
        );
        return (await readFile(stdout, "utf8")).trim();
      },
    });
    console.log("The production domain serves the verified deployment. Smoke checks passed.");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    const message =
      error instanceof ReleaseError
        ? error.message
        : "Production release failed. Check the candidate and stable domain assignment.";
    console.error(`::error::${message}`);
    process.exitCode = 1;
  });
}
