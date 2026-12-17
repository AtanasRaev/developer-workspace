import { resolve } from "node:path";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_SERVER } from "next/constants";
import { validateMailEnv } from "./src/lib/env/mail";

/**
 * Security headers on every response: pages, `/api/*` (JSON, error envelopes, 404 and 405) and
 * static files. The Content Security Policy is not here: `src/proxy.ts` sends it with a new nonce
 * for each page request. See docs/security.md, "Security headers".
 */
export const SECURITY_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
];

export const nextConfig: NextConfig = {
  ...(process.env.DEVWS_STANDALONE === "1" && {
    output: "standalone",
  }),
  outputFileTracingRoot: resolve(import.meta.dirname, "../.."),
  outputFileTracingIncludes: { "/getting-started": ["../../docs/getting-started.md"] },
  reactStrictMode: true,
  poweredByHeader: false,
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
    return [{ source: "/:path*", headers: [...SECURITY_HEADERS] }];
  },
};

export default function configure(phase: string): NextConfig {
  if (phase === PHASE_DEVELOPMENT_SERVER || phase === PHASE_PRODUCTION_SERVER) {
    validateMailEnv(process.env);
  }
  return nextConfig;
}
