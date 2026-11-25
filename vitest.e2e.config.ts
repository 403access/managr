import path from "path";
import { defineConfig } from "vitest/config";

/**
 * End-to-end tests against a running desk and real model providers. They are
 * not part of `bun run test`; run `bun run test:e2e` (builds first). Tests use
 * the cheapest models only: Claude Code `haiku` and a free opencode model.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["e2e/**/*.e2e.test.ts"],
    globalSetup: ["e2e/setup.ts"],
    fileParallelism: false,
    testTimeout: 240_000,
    hookTimeout: 240_000,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
