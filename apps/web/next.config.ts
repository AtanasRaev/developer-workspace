import { resolve } from "node:path";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_SERVER } from "next/constants";
import { validateMailEnv } from "./src/lib/env/mail";

import { RESTRICTIVE_CSP } from "./src/lib/security/csp";

export function securityHeaders(production: boolean) {
  return [
    { key: "Content-Security-Policy", value: RESTRICTIVE_CSP },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    ...(production ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }] : []),
  ];
}

export const nextConfig: NextConfig = {
  ...(process.env.DEVWS_STANDALONE === "1" && {
    output: "standalone",
  }),
  outputFileTracingRoot: resolve(import.meta.dirname, "../.."),
  outputFileTracingIncludes: { "/getting-started": ["../../docs/getting-started.md"] },
  reactStrictMode: true,
  poweredByHeader: false,
  skipTrailingSlashRedirect: true,
  // The shared contracts package is TypeScript source. Next.js compiles it.
  transpilePackages: ["@devws/contracts"],
  async rewrites() {
    return {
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
          destination: "/api/auth/_missing-forwarded-for/:path*",
        },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders(process.env.NODE_ENV === "production") }];
  },
};

export default function configure(phase: string): NextConfig {
  if (phase === PHASE_DEVELOPMENT_SERVER || phase === PHASE_PRODUCTION_SERVER) {
    validateMailEnv(process.env);
  }
  return nextConfig;
}
