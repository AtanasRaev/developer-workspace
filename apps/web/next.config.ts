import { resolve } from "node:path";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_SERVER } from "next/constants";
import { validateMailEnv } from "./src/lib/env/mail";

import { ADMIN_DENIAL_HEADER, UNKNOWN_PAGE } from "./src/lib/security/admin-routing";
import { RESTRICTIVE_CSP } from "./src/lib/security/csp";

export function securityHeaders() {
  return [
    { key: "Content-Security-Policy", value: RESTRICTIVE_CSP },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  ];
}

const flightRequest = { type: "header", key: "rsc", value: "1" } as const;

export const nextConfig: NextConfig = {
  ...(process.env.DEVWS_STANDALONE === "1" && {
    output: "standalone",
  }),
  outputFileTracingRoot: resolve(import.meta.dirname, "../.."),
  outputFileTracingExcludes: { "**": ["./scripts/admin-role*.ts"] },
  outputFileTracingIncludes: { "/getting-started": ["../../docs/getting-started.md"] },
  reactStrictMode: true,
  poweredByHeader: false,
  logging: { incomingRequests: { ignore: [/^\/api\/v1\/github\/(?:callback|setup)(?:[/?]|$)/] } },
  skipTrailingSlashRedirect: true,
  // The shared contracts package is TypeScript source. Next.js compiles it.
  transpilePackages: ["@devws/contracts"],
  async rewrites() {
    return {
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
          destination: "/api/auth/_missing-forwarded-for/:path*",
        },
      ],
      afterFiles: [],
      fallback: [
        // Next sends its rewrite destination on flight responses. Use the same
        // destination for ordinary missing pages and for denied admin pages.
        { source: "/(.*)", has: [flightRequest], destination: UNKNOWN_PAGE },
      ],
    };
  },
  async headers() {
    return [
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
        has: [flightRequest],
        headers: [{ key: "x-nextjs-rewritten-path", value: UNKNOWN_PAGE }],
      },
    ];
  },
};

export default function configure(phase: string): NextConfig {
  if (phase === PHASE_DEVELOPMENT_SERVER || phase === PHASE_PRODUCTION_SERVER) {
    validateMailEnv(process.env);
  }
  return nextConfig;
}
