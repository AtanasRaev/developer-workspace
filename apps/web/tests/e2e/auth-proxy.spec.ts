import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { serverEnv } from "./support/env";
import { clearRateLimits, countRateLimits } from "./support/test-db";

const nextCli = fileURLToPath(import.meta.resolve("next/dist/bin/next"));
const authPath = "/api/auth/get-session";

test.beforeEach(clearRateLimits);

for (const [name, mode, hops] of [
  ["Vercel mode", "vercel", "0"],
  ["one-hop mode", "none", "1"],
] as const) {
  test(`checks forwarding and HSTS in ${name}`, async ({ request }) => {
    // Reuse the production build. Send an HTTP request with no forwarding header to Next.js.
    const server = spawn(process.execPath, [nextCli, "start", "-H", "127.0.0.1", "-p", "0"], {
      env: {
        ...serverEnv(),
        NODE_ENV: "production",
        VERCEL: mode === "vercel" ? "1" : "",
        AUTH_TRUSTED_PROXY: mode,
        TRUSTED_PROXY_HOPS: hops,
        // These requests only read sessions. The proxy servers require Resend configuration.
        MAIL_TRANSPORT: "",
        EMAIL_VERIFICATION_TRANSPORT: "resend",
        EMAIL_VERIFICATION_FROM: "proxy-test@example.invalid",
        RESEND_API_KEY: "re_synthetic",
      },
      stdio: ["ignore", "pipe", "ignore"],
    });
    const stopped = once(server, "close");
    const output = createInterface({ input: server.stdout });
    try {
      let origin: string | undefined;
      for await (const line of output) {
        origin = /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(line)?.[1];
        if (origin) break;
      }
      if (!origin) throw new Error("The proxy test server did not start.");

      const rejected = await request.get(origin + authPath);
      expect(rejected.status()).toBe(400);
      expect(await rejected.json()).toEqual({ message: "Bad request." });
      expect(await countRateLimits()).toBe(0);

      const accepted = await request.get(origin + authPath, {
        headers: { "X-Forwarded-For": "203.0.113.1" },
      });
      expect(accepted.status()).toBe(200);
      expect(await countRateLimits()).toBe(1);
      expect(accepted.headers()["strict-transport-security"]).toBeUndefined();

      for (const path of [authPath, "/api/v1/health"]) {
        const https = await request.get(origin + path, {
          headers: { "X-Forwarded-Proto": "https", "X-Forwarded-For": "203.0.113.1" },
        });
        expect(https.status()).toBe(200);
        expect(https.headers()["strict-transport-security"]).toBe("max-age=31536000");
      }

      for (const scheme of ["http", "https"]) {
        for (const method of ["OPTIONS", "PUT", "PATCH", "DELETE"]) {
          const response = await request.fetch(origin + authPath, {
            method,
            headers: { "X-Forwarded-Proto": scheme, "X-Forwarded-For": "203.0.113.1" },
          });
          expect(response.status(), `${scheme} ${method}`).toBe(method === "OPTIONS" ? 204 : 405);
          expect(response.headers().allow).toBe(
            method === "OPTIONS" ? "GET, HEAD, OPTIONS, POST" : undefined,
          );
          expect(response.headers()["strict-transport-security"], `${scheme} ${method}`).toBe(
            scheme === "https" ? "max-age=31536000" : undefined,
          );
        }
      }
      expect(await countRateLimits()).toBe(1);
    } finally {
      output.close();
      server.kill("SIGTERM");
      await stopped;
    }
  });
}

test("accepts a missing forwarding header in private zero-hop mode", async ({ request }) => {
  const response = await request.get(authPath);
  expect(response.status()).toBe(200);
  expect(await countRateLimits()).toBe(1);
});
