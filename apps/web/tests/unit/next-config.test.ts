import { MISSING_FORWARDED_FOR } from "@/lib/forwarded-for";
import { describe, expect, it } from "vitest";
import { nextConfig, SECURITY_HEADERS } from "../../next.config";

describe("next.config headers", () => {
  it("sends the security headers on every path", async () => {
    const rules = await nextConfig.headers!();
    expect(rules).toEqual([{ source: "/:path*", headers: [...SECURITY_HEADERS] }]);
    expect(Object.fromEntries(SECURITY_HEADERS.map(({ key, value }) => [key, value]))).toEqual({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "X-Frame-Options": "DENY",
    });
  });
});

it("marks missing forwarding before Next.js can fill the header", async () => {
  expect(await nextConfig.rewrites?.()).toEqual({
    beforeFiles: [
      {
        source: "/getting-started",
        has: [{ type: "header", key: "accept", value: ".*text/html.*" }],
        missing: [{ type: "query", key: "format", value: "text" }],
        destination: "/getting-started/guide",
      },
      {
        source: "/api/auth/:path*",
        missing: [{ type: "header", key: "x-forwarded-for" }],
        destination: `/api/auth/${MISSING_FORWARDED_FOR}/:path*`,
      },
    ],
    afterFiles: [],
    fallback: [],
  });
});
