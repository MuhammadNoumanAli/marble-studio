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
const storageRoot = resolve(process.cwd(), "storage").replaceAll("\\", "/");
const apiPort = 4400;
const webPort = 5273;
const mockGooglePort = 4410;
// Test-only constants shared with tests/e2e/youtube.spec.ts. They override the
// local .env values for the spawned API process only; no secret file changes.
const E2E_WORKER_TOKEN = "e2e-worker-token-marble-studio-phase10";
const E2E_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 0x5a).toString("base64");
const E2E_GOOGLE_CLIENT_ID = "test-google-client-id";
const E2E_GOOGLE_CLIENT_SECRET = "test-google-client-secret";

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
      command: "pnpm exec tsx scripts/mock-google-server.ts",
      url: `http://127.0.0.1:${mockGooglePort}/health`,
      env: {
        MOCK_GOOGLE_PORT: String(mockGooglePort),
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // `nest start --watch` compiles for minutes on the documented low-power
      // machine; test:e2e builds the API first and runs the compiled output.
      command: "pnpm --filter @marble-studio/api start",
      url: `http://127.0.0.1:${apiPort}/api/health`,
      env: {
        NODE_ENV: "test",
        API_HOST: "127.0.0.1",
        API_PORT: String(apiPort),
        WEB_ORIGIN: `http://localhost:${webPort}`,
        DATABASE_URL: e2eDatabaseUrl,
        STORAGE_ROOT: storageRoot,
        WORKER_API_TOKEN: E2E_WORKER_TOKEN,
        RENDER_MIN_FREE_GB: "0",
        AUDIO_ASSETS_DIR: resolve(process.cwd(), "assets/audio").replaceAll("\\", "/"),
        TOKEN_ENCRYPTION_KEY: E2E_TOKEN_ENCRYPTION_KEY,
        GOOGLE_CLIENT_ID: E2E_GOOGLE_CLIENT_ID,
        GOOGLE_CLIENT_SECRET: E2E_GOOGLE_CLIENT_SECRET,
        GOOGLE_REDIRECT_URI: `http://127.0.0.1:${apiPort}/api/youtube/oauth/callback`,
        GOOGLE_AUTH_URL: `http://127.0.0.1:${mockGooglePort}/o/oauth2/auth`,
        GOOGLE_TOKEN_URL: `http://127.0.0.1:${mockGooglePort}/token`,
        GOOGLE_REVOKE_URL: `http://127.0.0.1:${mockGooglePort}/revoke`,
        GOOGLE_YOUTUBE_API_URL: `http://127.0.0.1:${mockGooglePort}/youtube/v3`,
        GOOGLE_YOUTUBE_UPLOAD_URL: `http://127.0.0.1:${mockGooglePort}/upload/youtube/v3`,
        YOUTUBE_CHUNK_BYTES: "262144",
        YOUTUBE_RETRY_ATTEMPTS: "2",
        YOUTUBE_RETRY_BASE_MS: "20",
        YOUTUBE_REQUEST_TIMEOUT_MS: "15000",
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
