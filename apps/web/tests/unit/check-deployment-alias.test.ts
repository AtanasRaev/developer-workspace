import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { checkDeploymentAlias } from "../../scripts/check-deployment-alias";

const ENV = {
  VERCEL_TOKEN: randomBytes(24).toString("base64url"),
  VERCEL_ORG_ID: "team_test123",
  VERCEL_PROJECT_ID: "prj_test123",
  DEPLOYMENT_URL: "https://generated.example.com",
  DEVELOPMENT_ORIGIN: "https://stable.example.com",
};
const READY = { id: "dpl_test123", projectId: ENV.VERCEL_PROJECT_ID, readyState: "READY" };

async function run(request: typeof fetch, env = ENV) {
  const logs: string[] = [];
  const pause = vi.fn(async () => undefined);
  const code = await checkDeploymentAlias(env, request, pause, (s) => logs.push(s));
  return { code, logs, pause };
}

describe("deployment alias API check", () => {
  it("resolves both hosts through the fixed API with a scoped token and compares IDs", async () => {
    const request = vi.fn<typeof fetch>(async () => Response.json(READY));
    const result = await run(request);
    expect(result.code).toBe(0);
    expect(result.pause).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.map(([url]) => String(url))).toEqual([
      "https://api.vercel.com/v13/deployments/generated.example.com?teamId=team_test123",
      "https://api.vercel.com/v13/deployments/stable.example.com?teamId=team_test123",
    ]);
    for (const [, options] of request.mock.calls) {
      expect(options?.headers).toEqual({ Authorization: `Bearer ${ENV.VERCEL_TOKEN}` });
      expect(options?.redirect).toBe("error");
      expect(options?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("retries a stale origin and both failed lookups, then accepts propagation", async () => {
    const request = vi.fn<typeof fetch>();
    request.mockResolvedValueOnce(Response.json(READY));
    request.mockResolvedValueOnce(Response.json({ ...READY, id: "dpl_old" }));
    request.mockRejectedValueOnce(new Error("synthetic private URL"));
    request.mockResolvedValueOnce(Response.json(READY));
    request.mockImplementation(async () => Response.json(READY));
    const result = await run(request);
    expect(result.code).toBe(0);
    expect(result.pause.mock.calls).toEqual([[10_000], [10_000]]);
    expect(request).toHaveBeenCalledTimes(6);
  });

  it.each([
    null,
    [],
    {},
    { ...READY, id: "not-an-id" },
    { ...READY, projectId: "prj_other" },
    { ...READY, readyState: "BUILDING" },
    { ...READY, readyState: "ERROR" },
    { id: READY.id, readyState: "READY" },
  ])("fails closed for invalid deployment data %#", async (data) => {
    const result = await run(vi.fn<typeof fetch>(async () => Response.json(data)));
    expect(result.code).toBe(1);
    expect(result.pause).toHaveBeenCalledTimes(5);
  });

  it.each([401, 403, 404, 429, 500])(
    "rejects API HTTP %i without logging payloads",
    async (status) => {
      const request = vi.fn<typeof fetch>(
        async () => new Response(`${ENV.VERCEL_TOKEN} ${ENV.DEVELOPMENT_ORIGIN}`, { status }),
      );
      const result = await run(request);
      expect(result.code).toBe(1);
      for (const value of Object.values(ENV)) expect(result.logs.join("\n")).not.toContain(value);
    },
  );

  it("rejects malformed JSON and private exception messages without printing them", async () => {
    const request = vi.fn<typeof fetch>(async () => new Response("private malformed response"));
    expect((await run(request)).code).toBe(1);
    request.mockImplementation(async () => {
      throw new Error(ENV.VERCEL_TOKEN);
    });
    const result = await run(request);
    expect(result.code).toBe(1);
    expect(result.logs.join("\n")).not.toContain(ENV.VERCEL_TOKEN);
  });

  it.each([
    { DEVELOPMENT_ORIGIN: "blob:https://stable.example.com/uuid" },
    { DEPLOYMENT_URL: "http://generated.example.com" },
    { DEVELOPMENT_ORIGIN: "https://stable.example.com/path" },
    { DEVELOPMENT_ORIGIN: "https://stable.example.com:9443" },
    { DEPLOYMENT_URL: "https://generated.example.com:8443" },
    { VERCEL_TOKEN: "" },
    { VERCEL_ORG_ID: "invalid" },
    { VERCEL_PROJECT_ID: "invalid" },
  ])("rejects invalid configuration before any request %#", async (change) => {
    const request = vi.fn<typeof fetch>();
    expect((await run(request, { ...ENV, ...change })).code).toBe(1);
    expect(request).not.toHaveBeenCalled();
  });
});
