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
  smoke(): Promise<void>;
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
    return data.id as string;
  }

  async function waitForAssignment(expected: string | null) {
    for (let attempt = 0; attempt < 6; attempt++) {
      if ((await deployment(stableHost)) === expected) return;
      if (attempt < 5) await pause();
    }
    throw new Error("The stable domain has an unexpected deployment assignment.");
  }

  const previous = await deployment(stableHost);
  async function restoreAssignment() {
    if (previous !== null) {
      await changeAssignment(`/v9/projects/${VERCEL_PROJECT_ID}/rollback/${previous}`, "POST");
    } else {
      const current = await deployment(stableHost);
      if (current !== null) {
        const response = await api(`/now/aliases/${encodeURIComponent(stableHost)}`);
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error("Could not read the initial production alias.");
        }
        const alias = await response.json();
        if (
          alias?.alias !== stableHost ||
          (alias.projectId !== undefined && alias.projectId !== VERCEL_PROJECT_ID) ||
          (alias.deploymentId ?? alias.deployment?.id) !== current ||
          typeof alias.uid !== "string" ||
          !/^[A-Za-z0-9_-]+$/.test(alias.uid)
        ) {
          throw new Error("Could not verify the initial production alias.");
        }
        await changeAssignment(`/now/aliases/${alias.uid}`, "DELETE");
      }
    }
    await waitForAssignment(previous);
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
    if ((await deployment(stableHost)) !== previous) {
      throw new Error("Staging changed the stable domain assignment.");
    }
    const readiness = new URL("/api/v1/ready", candidate);
    const protectedResponse = await request(readiness, {
      headers: { Accept: "text/html, application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    const protectedByVercel = await isVercelAuthChallenge(protectedResponse, candidate.origin);
    await protectedResponse.body?.cancel().catch(() => undefined);
    if (!protectedByVercel) throw new Error("The candidate must require Vercel Authentication.");
    const response = await request(readiness, {
      headers: { "x-vercel-protection-bypass": VERCEL_AUTOMATION_BYPASS_SECRET },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("The protected production candidate failed readiness.");
    }
    if ((await response.json())?.data?.status !== "ready") {
      throw new Error("The protected production candidate failed readiness.");
    }
  } catch {
    // Restore the assignment if staging changed it unexpectedly.
    try {
      if ((await deployment(stableHost)) !== previous) await restoreAssignment();
    } catch {
      throw new ReleaseError(
        "Candidate verification failed and the previous assignment could not be verified.",
      );
    }
    throw new ReleaseError("Production candidate verification failed before promotion.");
  }

  try {
    await changeAssignment(`/v10/projects/${VERCEL_PROJECT_ID}/promote/${id}`, "POST");
    await waitForAssignment(id);
    await commands.smoke();
    await waitForAssignment(id);
  } catch {
    try {
      // Promotion can change the assignment even if the command reports failure.
      await restoreAssignment();
    } catch {
      throw new ReleaseError(
        "Production release failed and the previous assignment could not be verified.",
      );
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
      async smoke() {
        await exec(".github/scripts/smoke-production.sh", { env: childEnv });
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
