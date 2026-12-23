import { MISSING_FORWARDED_FOR } from "@/lib/forwarded-for";
import { ADMIN_DENIAL_HEADER, UNKNOWN_PAGE } from "@/lib/security/admin-routing";
import { describe, expect, it } from "vitest";
import { nextConfig, securityHeaders } from "../../next.config";

describe("next.config headers", () => {
  it("sends the security headers on every path", async () => {
    const rules = await nextConfig.headers!();
    expect(rules).toEqual([
      { source: "/:path*", headers: securityHeaders() },
      {
        source: "/api/v1/github/:route(callback|setup)",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "no-store" },
        ],
      },
      {
        source: UNKNOWN_PAGE,
        has: [{ type: "header", key: "rsc", value: "1" }],
        headers: [{ key: "x-nextjs-rewritten-path", value: UNKNOWN_PAGE }],
      },
    ]);
  });
});

it("marks missing forwarding before Next.js can fill the header", async () => {
  expect(await nextConfig.rewrites?.()).toEqual({
    beforeFiles: [
      {
        source: "/admin{/(.*)}?",
        has: [{ type: "header", key: ADMIN_DENIAL_HEADER, value: "1" }],
        destination: UNKNOWN_PAGE,
      },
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
    fallback: [
      {
        source: "/(.*)",
        has: [{ type: "header", key: "rsc", value: "1" }],
        destination: UNKNOWN_PAGE,
      },
    ],
  });
});
