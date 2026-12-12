import { resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// Keep in sync with GPU_ARGS in scripts/lib/web-harness.ts. The config is loaded
// through Playwright's CJS transpiler, so the ESM harness module cannot be imported.
const GPU_ARGS = [
  "--use-angle=d3d11",
  "--ignore-gpu-blocklist",
  "--enable-gpu-rasterization",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  "--force-device-scale-factor=1",
];

const e2eDatabaseUrl = `file:${resolve(process.cwd(), "storage/db/marble-e2e.db").replaceAll("\\", "/")}`;
const apiPort = 4400;
const webPort = 5273;

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  // The first Vite page load pays dependency optimization on this low-power
  // machine; the 30 s Playwright default was not enough for the cold start.
  timeout: 120_000,
  // One worker: the documented 15 W target machine cannot render two 720p WebGL
  // scenes and a benchmark diagnostic concurrently without distorting timings.
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${webPort}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  expect: {
    // The documented target machine takes longer than the 5 s default to load
    // Vite modules, start Rapier and fetch dashboard aggregates.
    timeout: 20_000,
  },
  projects: [
    {
      name: "chromium",
      // docs/08 §8.3.7: ANGLE over D3D11 is the tested GPU path. Without an
      // explicit backend this machine falls back to SwiftShader in headless mode.
      use: { ...devices["Desktop Chrome"], launchOptions: { args: GPU_ARGS } },
    },
  ],
  webServer: [
    {
      // `nest start --watch` compiles for minutes on the documented low-power
      // machine; test:e2e builds the API first and runs the compiled output.
      command: "pnpm --filter @marble-studio/api start",
      url: `http://127.0.0.1:${apiPort}/api/health`,
      env: {
        API_PORT: String(apiPort),
        WEB_ORIGIN: `http://localhost:${webPort}`,
        DATABASE_URL: e2eDatabaseUrl,
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `pnpm --filter @marble-studio/web exec vite --port ${webPort} --strictPort`,
      url: `http://localhost:${webPort}`,
      env: {
        VITE_API_URL: `http://127.0.0.1:${apiPort}`,
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
