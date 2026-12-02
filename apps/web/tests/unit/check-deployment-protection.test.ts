import { describe, expect, it, vi } from "vitest";
import {
  checkDeploymentProtection,
  isVercelAuthChallenge,
} from "../../scripts/check-deployment-protection";

const DEPLOYMENT = "https://deployment.example.test";
const ORIGIN = "https://origin.example.test";

function ssoUrl(origin: string): string {
  return `https://vercel.com/sso-api?url=${encodeURIComponent(`${origin}/api/v1/health`)}`;
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
}

describe("isVercelAuthChallenge", () => {
  it.each([
    redirect(ssoUrl(ORIGIN)),
    new Response(
      `<title>Authentication Required</title><a href="${ssoUrl(ORIGIN)}&amp;nonce=fixture">Sign in</a>`,
      { status: 401, headers: { "content-type": "text/html; charset=utf-8" } },
    ),
    Response.json(
      {
        error: { code: 401, message: "Protected deployment" },
        protection: { vercel_auth_callback: ssoUrl(ORIGIN) },
      },
      { status: 401 },
    ),
  ])("recognizes a Vercel challenge for the requested origin", async (response) => {
    await expect(isVercelAuthChallenge(response, ORIGIN)).resolves.toBe(true);
  });

  it.each([
    `blob:${ORIGIN}/fixture`,
    "http://origin.example.test",
    "ftp://origin.example.test",
    "data:text/plain,fixture",
  ])("rejects a non-HTTPS return URL (%s)", async (callback) => {
    await expect(isVercelAuthChallenge(redirect(ssoUrl(callback)), ORIGIN)).resolves.toBe(false);
  });

  it.each([
    redirect("https://origin.example.test/sign-in"),
    redirect("https://vercel.com/login"),
    redirect(ssoUrl(DEPLOYMENT)),
    redirect(ssoUrl(ORIGIN).replace("vercel.com", "vercel.com.example.test")),
    redirect(ssoUrl(ORIGIN).replace("https:", "http:")),
    new Response(null, { status: 304, headers: { location: ssoUrl(ORIGIN) } }),
    new Response("<title>Authentication Required</title>", {
      status: 401,
      headers: { "content-type": "text/html" },
    }),
    Response.json({ error: "Unauthorized" }, { status: 401 }),
    new Response(null, { status: 401, headers: { "x-vercel-error": "UNAUTHORIZED" } }),
    new Response("Forbidden", { status: 403 }),
    new Response("Unavailable", { status: 503 }),
    Response.json({ status: "ok" }),
  ])("rejects a response without a matching challenge", async (response) => {
    await expect(isVercelAuthChallenge(response, ORIGIN)).resolves.toBe(false);
  });
});

describe("checkDeploymentProtection", () => {
  const env = {
    DEVELOPMENT_ORIGIN: ORIGIN,
    DEPLOYMENT_URL: DEPLOYMENT,
    BYPASS: "unused-test-value",
  };

  it("requests health without credentials or redirects for both origins", async () => {
    const request = vi.fn<typeof fetch>();
    request.mockResolvedValueOnce(redirect(ssoUrl(DEPLOYMENT)));
    request.mockResolvedValueOnce(redirect(ssoUrl(ORIGIN)));
    const log = vi.fn();

    await expect(checkDeploymentProtection(env, request, log)).resolves.toBe(0);
    expect(request).toHaveBeenCalledTimes(2);
    for (const [index, origin] of [DEPLOYMENT, ORIGIN].entries()) {
      expect(request).toHaveBeenNthCalledWith(
        index + 1,
        new URL("/api/v1/health", origin),
        expect.objectContaining({
          credentials: "omit",
          redirect: "manual",
          headers: { Accept: "text/html, application/json" },
        }),
      );
    }
    expect(log).toHaveBeenCalledTimes(2);
    expect(log.mock.calls.flat().join(" ")).not.toContain("https://");
  });

  it("fails if either hostname fails its check", async () => {
    const request = vi.fn<typeof fetch>();
    request.mockResolvedValueOnce(Response.json({ status: "ok" }));
    request.mockResolvedValueOnce(redirect(ssoUrl(ORIGIN)));
    const log = vi.fn();

    await expect(checkDeploymentProtection(env, request, log)).resolves.toBe(1);
    expect(request).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("The deployment returned HTTP 200"));
    expect(log).toHaveBeenCalledWith(expect.stringContaining("origin: Vercel Authentication"));
  });

  it("fails on a request error and omits the error details", async () => {
    const request = vi.fn<typeof fetch>();
    request.mockResolvedValueOnce(redirect(ssoUrl(DEPLOYMENT)));
    request.mockRejectedValueOnce(new Error(`Request to ${ORIGIN} failed`));
    const log = vi.fn();

    await expect(checkDeploymentProtection(env, request, log)).resolves.toBe(1);
    expect(log.mock.calls.flat().join(" ")).not.toContain(ORIGIN);
  });
});
