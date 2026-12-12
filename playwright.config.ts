import { resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const e2eDatabaseUrl = `file:${resolve(process.cwd(), "storage/db/marble-e2e.db").replaceAll("\\", "/")}`;
const apiPort = 4400;
const webPort = 5273;

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${webPort}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: [
    {
      command: "pnpm --filter @marble-studio/api dev",
      url: `http://127.0.0.1:${apiPort}/api/health`,
      env: {
        API_PORT: String(apiPort),
        WEB_ORIGIN: `http://localhost:${webPort}`,
        DATABASE_URL: e2eDatabaseUrl,
      },
      reuseExistingServer: false,
      timeout: 120_000,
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
