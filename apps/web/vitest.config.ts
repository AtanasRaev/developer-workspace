import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": fromRoot("./src"),
      "server-only": fromRoot("./tests/setup/server-only.ts"),
    },
  },
  test: {
    environment: "node",
    // Keep mock calls from setup hooks until a test clears them.
    clearMocks: false,
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/unit/**/*.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          setupFiles: ["tests/setup/integration.ts"],
          // Integration tests share one database. Run the files one after the other.
          fileParallelism: false,
          testTimeout: 30_000,
        },
      },
    ],
  },
});
