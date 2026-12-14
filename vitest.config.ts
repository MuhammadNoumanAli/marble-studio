import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "packages/**/src/**/*.test.ts",
      "apps/api/test/**/*.test.ts",
      "apps/render-worker/src/**/*.test.ts",
      "apps/web/src/**/*.test.ts",
    ],
    testTimeout: 30_000,
    hookTimeout: 120_000,
    // The API suite boots a real Nest server; running it beside every physics
    // file starves startup on CI-class machines. Files run one at a time so the
    // gate is deterministic without changing any test.
    fileParallelism: false,
  },
});
