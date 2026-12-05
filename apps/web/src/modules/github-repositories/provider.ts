import "server-only";
import { createHash, createPrivateKey, randomUUID, sign, type KeyObject } from "node:crypto";
import { GitHubRepositoryName, githubRepositoryUrl } from "@devws/contracts";
import { z } from "zod";
import { getLogger } from "@/lib/logger";

const githubId = z.int().positive();
const accountType = z.enum(["User", "Organization"]);
const metadataRead = z.strictObject({ metadata: z.literal("read") });
const bindingSchema = z.strictObject({
  workspaceId: z.uuid(),
  appId: githubId,
  installationId: githubId,
  accountId: githubId,
  accountType,
  repositoryId: githubId,
});

type Binding = z.infer<typeof bindingSchema>;
type Pilot = { binding: Binding; fingerprint: string; privateKey: string };

export function getGitHubPilot(
  workspaceId: string,
  { diagnoseMissingKey = false } = {},
): Pilot | null {
  const raw = process.env.GITHUB_PILOT_BINDING;
  if (!raw || raw.length > 1024) return null;
  try {
    const binding = bindingSchema.parse(JSON.parse(raw));
    if (binding.workspaceId !== workspaceId) return null;
    const privateKey = process.env.GITHUB_PILOT_PRIVATE_KEY;
    if (!privateKey) {
      if (diagnoseMissingKey) {
        logVerificationFailure(randomUUID(), "pem_signing", "missing_input");
      }
      return null;
    }
    if (privateKey.length > 16384) return null;
    const fingerprint = createHash("sha256").update(JSON.stringify(binding)).digest("hex");
    return { binding, fingerprint, privateKey };
  } catch {
    return null;
  }
}

const installationSchema = z.object({
  id: githubId,
  app_id: githubId,
  account: z.object({ id: githubId, type: accountType }),
  suspended_at: z.string().nullable(),
  repository_selection: z.enum(["all", "selected"]),
  permissions: z.record(z.string(), z.string()),
});
const tokenCredential = z.object({
  token: z
    .string()
    .min(1)
    .max(4096)
    .refine((value) => !/[^A-Za-z0-9._-]/.test(value)),
});
const tokenDetails = z.object({
  expires_at: z.iso.datetime(),
  permissions: z.record(z.string(), z.string()),
});
const repositoriesSchema = z.object({
  total_count: z.int().nonnegative(),
  repositories: z
    .array(
      z.object({
        id: githubId,
        owner: z.object({ id: githubId, type: accountType }),
        full_name: GitHubRepositoryName,
        html_url: z.string().max(159),
      }),
    )
    .max(2),
});

const API_ORIGIN = "https://api.github.com";
const MAX_RESPONSE_BYTES = 64 * 1024;

type Verification =
  | { status: "verified"; name: string; url: string }
  | { status: "access_lost" | "temporary_failure" };

type VerificationStage =
  | "pem_signing"
  | "installation_lookup"
  | "installation_validation"
  | "token_issuance"
  | "repository_lookup"
  | "repository_validation"
  | "token_cleanup";

type VerificationOutcome =
  | "missing_input"
  | "pem_parse_error"
  | "unsupported_key_type"
  | "signing_error"
  | "request_error"
  | "unexpected_http_status"
  | "invalid_response"
  | "scope_mismatch"
  | "expired_token"
  | "invalid_repository_url"
  | "cleanup_error";

function logVerificationFailure(
  correlationId: string,
  stage: VerificationStage,
  outcome: VerificationOutcome,
  status?: number,
) {
  const httpStatus =
    status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599
      ? status
      : undefined;
  try {
    getLogger({ bindRequest: false }).warn(
      { event: "github.pilot_verification_failure", correlationId, stage, outcome, httpStatus },
      "GitHub pilot verification stage failed",
    );
  } catch {
    // A diagnostic write must not change the verification result.
  }
}

function appToken(appId: number, key: KeyObject) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: appId, iat: now - 60, exp: now + 120 };
  const encoded = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64url");
  const payload = `${encoded({ alg: "RS256", typ: "JWT" })}.${encoded(claims)}`;
  return `${payload}.${sign("RSA-SHA256", Buffer.from(payload), key).toString("base64url")}`;
}

function request(path: string, token: string, signal: AbortSignal, method = "GET", body?: object) {
  return fetch(`${API_ORIGIN}${path}`, {
    method,
    signal,
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2026-03-10",
      ...(body && { "content-type": "application/json" }),
    },
    body: body && JSON.stringify(body),
  });
}

async function readJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing GitHub response");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_RESPONSE_BYTES) throw new Error("GitHub response exceeds limit");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function unavailable(response: Response): Promise<Verification> {
  await response.body?.cancel().catch(() => undefined);
  // A rate limit, invalid credential or ambiguous validation error does not prove access loss.
  return { status: response.status === 404 ? "access_lost" : "temporary_failure" };
}

export async function verifyGitHubRepository(pilot: Pilot): Promise<Verification> {
  const { binding } = pilot;
  const signal = AbortSignal.timeout(6000);
  const installationPath = `/app/installations/${binding.installationId}`;
  const correlationId = randomUUID();
  let stage: VerificationStage = "pem_signing";
  let signingFailure: "pem_parse_error" | "signing_error" = "pem_parse_error";
  let httpStatus: number | undefined;
  let token: string | undefined;
  const logFailure = (outcome: VerificationOutcome) =>
    logVerificationFailure(correlationId, stage, outcome, httpStatus);

  try {
    const key = createPrivateKey(pilot.privateKey);
    signingFailure = "signing_error";
    if (key.asymmetricKeyType !== "rsa") {
      logFailure("unsupported_key_type");
      return { status: "temporary_failure" };
    }
    const jwt = appToken(binding.appId, key);
    stage = "installation_lookup";
    const installResponse = await request(installationPath, jwt, signal);
    httpStatus = installResponse.status;
    if (httpStatus !== 200) {
      logFailure("unexpected_http_status");
      return await unavailable(installResponse);
    }

    stage = "installation_validation";
    const installation = installationSchema.parse(await readJson(installResponse));
    if (
      installation.id !== binding.installationId ||
      installation.app_id !== binding.appId ||
      installation.account.id !== binding.accountId ||
      installation.account.type !== binding.accountType ||
      installation.suspended_at !== null ||
      installation.repository_selection !== "selected" ||
      !metadataRead.safeParse(installation.permissions).success
    ) {
      logFailure("scope_mismatch");
      return { status: "access_lost" };
    }

    stage = "token_issuance";
    httpStatus = undefined;
    const tokenResponse = await request(`${installationPath}/access_tokens`, jwt, signal, "POST", {
      repository_ids: [binding.repositoryId],
      permissions: { metadata: "read" },
    });
    httpStatus = tokenResponse.status;
    if (httpStatus !== 201) {
      logFailure("unexpected_http_status");
      return await unavailable(tokenResponse);
    }
    const tokenBody = await readJson(tokenResponse);
    token = tokenCredential.parse(tokenBody).token;
    const issued = tokenDetails.parse(tokenBody);
    if (!metadataRead.safeParse(issued.permissions).success) {
      logFailure("scope_mismatch");
      return { status: "access_lost" };
    }
    if (Date.parse(issued.expires_at) <= Date.now()) {
      logFailure("expired_token");
      return { status: "temporary_failure" };
    }

    stage = "repository_lookup";
    httpStatus = undefined;
    const repositoryResponse = await request(
      "/installation/repositories?per_page=2",
      token,
      signal,
    );
    httpStatus = repositoryResponse.status;
    if (httpStatus !== 200) {
      logFailure("unexpected_http_status");
      return await unavailable(repositoryResponse);
    }

    stage = "repository_validation";
    const { total_count, repositories } = repositoriesSchema.parse(
      await readJson(repositoryResponse),
    );
    const [repository] = repositories;
    if (
      total_count !== 1 ||
      repositories.length !== 1 ||
      !repository ||
      repository.id !== binding.repositoryId ||
      repository.owner.id !== binding.accountId ||
      repository.owner.type !== binding.accountType
    ) {
      logFailure("scope_mismatch");
      return { status: "access_lost" };
    }
    const url = githubRepositoryUrl(repository.full_name, repository.html_url);
    if (!url) {
      logFailure("invalid_repository_url");
      return { status: "temporary_failure" };
    }
    return { status: "verified", name: repository.full_name, url };
  } catch {
    // Exceptions can contain credentials. Record only the stage and a fixed outcome.
    if (stage === "pem_signing") logFailure(signingFailure);
    else logFailure(httpStatus === undefined ? "request_error" : "invalid_response");
    return { status: "temporary_failure" };
  } finally {
    if (token) {
      stage = "token_cleanup";
      httpStatus = undefined;
      try {
        const response = await request(
          "/installation/token",
          token,
          AbortSignal.timeout(1000),
          "DELETE",
        );
        httpStatus = response.status;
        await response.body?.cancel();
        if (httpStatus !== 204) logFailure("unexpected_http_status");
      } catch {
        // GitHub also expires the token. Never return or log it.
        logFailure("cleanup_error");
      }
    }
  }
}
