import { rm } from "node:fs/promises";
import path from "node:path";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type CDPSession,
  type Page,
} from "@playwright/test";
import { runProcess } from "../process.js";

export interface RenderBrowserOptions {
  width: number;
  height: number;
  profileDir: string;
  pageUrl: string;
  log: (line: string) => void;
  onCrash: (message: string) => void;
}

export interface RenderBrowser {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  pid: number | null;
  jsHeapBytes(): Promise<number | null>;
  close(): Promise<void>;
}

const LAUNCH_ARGS = [
  "--enable-gpu",
  "--ignore-gpu-blocklist",
  "--enable-unsafe-swiftshader",
  "--use-angle=d3d11",
  "--disable-dev-shm-usage",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  "--disable-features=CalculateNativeWinOcclusion",
  "--autoplay-policy=no-user-gesture-required",
  "--force-device-scale-factor=1",
  "--no-first-run",
  "--no-default-browser-check",
];

/** Kills a browser process tree; used when Playwright's close hangs. */
export async function killProcessTree(pid: number | null): Promise<void> {
  if (!pid) {
    return;
  }
  if (process.platform === "win32") {
    await runProcess("taskkill", ["/PID", String(pid), "/T", "/F"], { timeoutMs: 10_000 }).catch(
      () => undefined,
    );
    return;
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

export async function launchRenderBrowser(options: RenderBrowserOptions): Promise<RenderBrowser> {
  await rm(options.profileDir, { recursive: true, force: true });
  const executablePath = chromium.executablePath();
  options.log(`Launching Chromium at ${executablePath}`);
  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: [...LAUNCH_ARGS, `--window-size=${options.width},${options.height}`],
    downloadsPath: path.dirname(options.profileDir),
  });
  const pid = await browserProcessId(browser);
  const context = await browser.newContext({
    viewport: { width: options.width, height: options.height },
    deviceScaleFactor: 1,
    acceptDownloads: false,
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page).catch(() => null);
  if (cdp) {
    await cdp.send("Performance.enable").catch(() => undefined);
  }
  page.on("crash", () => options.onCrash("The Chromium page crashed during capture"));
  page.on("pageerror", (error) => options.log(`Page exception: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") {
      options.log(`Page console error: ${message.text()}`);
    }
  });
  page.on("close", () => options.log("Render page closed"));

  options.log(`Opening render page ${options.pageUrl}`);
  await page.goto(options.pageUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });

  return {
    browser,
    context,
    page,
    pid,
    async jsHeapBytes(): Promise<number | null> {
      if (!cdp) {
        return null;
      }
      const metrics = (await cdp.send("Performance.getMetrics").catch(() => null)) as {
        metrics?: Array<{ name: string; value: number }>;
      } | null;
      const metric = metrics?.metrics?.find((entry) => entry.name === "JSHeapUsedSize");
      return metric ? metric.value : null;
    },
    async close(): Promise<void> {
      await context.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
      if (pid) {
        // Playwright normally reaps the tree; this covers a wedged exit.
        const stillAlive = await isProcessAlive(pid);
        if (stillAlive) {
          await killProcessTree(pid);
        }
      }
    },
  };
}

async function isProcessAlive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Playwright no longer exposes the browser PID. The CDP SystemInfo domain
 * reports the OS process table for the browser, which the memory monitor uses
 * to measure the whole Chromium tree.
 */
async function browserProcessId(browser: Browser): Promise<number | null> {
  try {
    const session = await browser.newBrowserCDPSession();
    try {
      const info = (await session.send("SystemInfo.getProcessInfo")) as {
        processInfo?: Array<{ type?: string; id?: number }>;
      };
      const browserProcess = info.processInfo?.find((entry) => entry.type === "browser");
      return typeof browserProcess?.id === "number" ? browserProcess.id : null;
    } finally {
      await session.detach().catch(() => undefined);
    }
  } catch {
    return null;
  }
}

export type { CDPSession };
