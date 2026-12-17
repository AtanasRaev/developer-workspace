import { MISSING_FORWARDED_FOR } from "@/lib/forwarded-for";
import { describe, expect, it } from "vitest";
import { nextConfig, securityHeaders } from "../../next.config";

describe("next.config headers", () => {
  it("sends the security headers on every path", async () => {
    const rules = await nextConfig.headers!();
    expect(rules).toEqual([{ source: "/:path*", headers: securityHeaders(false) }]);
  });

  it("adds HSTS only in production", () => {
    expect(securityHeaders(false).some(({ key }) => key === "Strict-Transport-Security")).toBe(
      false,
    );
    expect(securityHeaders(true)).toContainEqual({
      key: "Strict-Transport-Security",
      value: "max-age=31536000",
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
