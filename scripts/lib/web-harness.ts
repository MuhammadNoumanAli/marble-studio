import { execFileSync, execSync, spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { cpus, freemem, totalmem } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const BENCHMARK_LOG = resolve(ROOT, "docs", "benchmarks.md");

export const GPU_ARGS = [
  "--use-angle=d3d11",
  "--ignore-gpu-blocklist",
  "--enable-gpu-rasterization",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  "--force-device-scale-factor=1",
];

export interface WebServerHandle {
  url: string;
  stop: () => void;
}

function stopChild(child: ChildProcess): void {
  if (child.exitCode !== null || child.killed || child.pid === undefined) {
    return;
  }
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    child.kill();
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

export async function startWebServer(port: number): Promise<WebServerHandle> {
  const child = spawn(
    "pnpm",
    [
      "--filter",
      "@marble-studio/web",
      "exec",
      "vite",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
    ],
    { cwd: ROOT, shell: true, stdio: ["ignore", "pipe", "pipe"] },
  );

  let log = "";
  child.stdout?.on("data", (chunk: Buffer | string) => {
    log += String(chunk);
  });
  child.stderr?.on("data", (chunk: Buffer | string) => {
    log += String(chunk);
  });

  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Vite exited before serving ${url}:\n${log}`);
    }
    try {
      const response = await fetch(url, { method: "GET" });
      if (response.ok) {
        return { url, stop: () => stopChild(child) };
      }
    } catch {
      // server not up yet
    }
    await delay(250);
  }

  stopChild(child);
  throw new Error(`Timed out waiting for ${url}:\n${log}`);
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function ensureEvidenceDir(): string {
  const dir = resolve(ROOT, "test-results", "gpu");
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function gitCommit(): string {
  try {
    return execSync("git rev-parse --short HEAD", { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return "uncommitted";
  }
}

export function environmentSummary(): string {
  const cpu = cpus()[0]?.model.trim() ?? "unknown CPU";
  const memoryGb = totalmem() / 1024 ** 3;
  const freeGb = freemem() / 1024 ** 3;
  return [
    `- Date: ${new Date().toISOString()}`,
    `- Commit: ${gitCommit()}`,
    `- Machine: ${cpu}, ${memoryGb.toFixed(1)} GiB RAM (${freeGb.toFixed(1)} GiB free)`,
    `- OS: ${process.platform} ${process.arch}, Node ${process.version}`,
    `- Browser: Playwright Chromium (see package.json), viewport 1280×720, DPR 1`,
  ].join("\n");
}

export function appendBenchmarkSection(title: string, body: string): void {
  if (!existsSync(BENCHMARK_LOG)) {
    writeFileSync(
      BENCHMARK_LOG,
      [
        "# Benchmarks",
        "",
        "Measured results only. Every entry records the date, commit, machine, versions and",
        "browser flags. Nothing here is a target or a prediction; failed or slow measurements",
        "are recorded as measured.",
        "",
      ].join("\n"),
      "utf8",
    );
  }
  appendFileSync(BENCHMARK_LOG, `\n## ${title}\n\n${body.trim()}\n`, "utf8");
}

export interface BrowserRunResult {
  done: boolean;
  scenario: string;
  marbles: number;
  preset: string;
  width: number;
  height: number;
  targetFps: number;
  frames: number;
  measuredSeconds: number;
  effectiveFps: number;
  frameP50Ms: number | null;
  frameP95Ms: number | null;
  simP50Ms: number | null;
  simP95Ms: number | null;
  renderP50Ms: number | null;
  renderP95Ms: number | null;
  drawCalls: number;
  triangles: number;
  nonBlackRatio: number | null;
  diagnostics: {
    webglVersion: number;
    rendererString: string;
    maxTextureSize: number;
    maxSamples: number;
    gpuTimerAvailable: boolean;
    contextLosses: number;
  };
  classification: { rendererClass: string; label: string };
  contextLosses: number;
  hardwareConcurrency: number;
  error: string | null;
}

export function formatMs(value: number | null): string {
  return value === null ? "—" : value.toFixed(1);
}
