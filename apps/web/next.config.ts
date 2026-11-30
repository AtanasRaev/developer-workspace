import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // The shared contracts package is TypeScript source. Next.js compiles it.
  transpilePackages: ["@devws/contracts"],
};

export default nextConfig;
