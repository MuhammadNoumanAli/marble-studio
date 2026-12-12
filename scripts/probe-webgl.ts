import { chromium } from "@playwright/test";
import { resolve } from "node:path";
import {
  appendBenchmarkSection,
  type BrowserRunResult,
  ensureEvidenceDir,
  environmentSummary,
  formatMs,
  GPU_ARGS,
  slugify,
  startWebServer,
} from "./lib/web-harness.js";

interface ProbeConfig {
  label: string;
  headless: boolean;
  args: string[];
}

const COMMON_ARGS = GPU_ARGS.filter((argument) => argument !== "--use-angle=d3d11");

const CONFIGS: ProbeConfig[] = [
  { label: "headless · ANGLE D3D11", headless: true, args: GPU_ARGS },
  {
    label: "headless · default flags",
    headless: true,
    args: COMMON_ARGS,
  },
  {
    label: "headless · ANGLE GL",
    headless: true,
    args: [...COMMON_ARGS, "--use-angle=gl"],
  },
  {
    label: "headless · SwiftShader fallback",
    headless: true,
    args: [...COMMON_ARGS, "--use-angle=swiftshader"],
  },
  { label: "headed · ANGLE D3D11", headless: false, args: GPU_ARGS },
];

interface ProbeOutcome {
  label: string;
  headless: boolean;
  args: string[];
  result: BrowserRunResult | null;
  error: string | null;
}

async function runProbe(
  baseUrl: string,
  config: ProbeConfig,
  evidenceDir: string,
): Promise<ProbeOutcome> {
  let browser;
  const started = Date.now();
  try {
    browser = await chromium.launch({
      headless: config.headless,
      args: config.args,
      timeout: 60_000,
    });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    // `commit` avoids counting Vite's first-load dependency optimisation and GPU
    // process start-up against the navigation; the result wait below bounds the run.
    await page.goto(
      `${baseUrl}/bench.html?scenario=diagnostic&frames=120&warmupMs=1000&preset=low`,
      {
        waitUntil: "commit",
        timeout: 120_000,
      },
    );
    await page.waitForFunction("window.__marbleBench && window.__marbleBench.done === true", null, {
      timeout: 240_000,
    });
    const result = (await page.evaluate("window.__marbleBench")) as BrowserRunResult | undefined;
    const elapsedSeconds = (Date.now() - started) / 1000;
    await page.screenshot({
      path: resolve(evidenceDir, `${slugify(config.label)}.png`),
      timeout: 30_000,
    });
    if (!result) {
      return { ...config, result: null, error: "benchmark page produced no result" };
    }
    console.log(`  completed in ${elapsedSeconds.toFixed(1)} s`);
    return { ...config, result, error: result.error };
  } catch (error) {
    return {
      ...config,
      result: null,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    await browser?.close().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const server = await startWebServer(5292);
  const evidenceDir = ensureEvidenceDir();
  const outcomes: ProbeOutcome[] = [];
  try {
    for (const config of CONFIGS) {
      console.log(`Probing ${config.label}…`);
      const outcome = await runProbe(server.url, config, evidenceDir);
      outcomes.push(outcome);
      if (outcome.error) {
        console.log(`  failed: ${outcome.error.split("\n")[0]}`);
      } else if (outcome.result) {
        const result = outcome.result;
        console.log(
          `  ${result.diagnostics.rendererString} | ${result.classification.label} | ` +
            `non-black ${((result.nonBlackRatio ?? 0) * 100).toFixed(1)}% | ` +
            `p95 ${formatMs(result.frameP95Ms)} ms`,
        );
      }
    }
  } finally {
    server.stop();
  }

  const rendered = outcomes.filter(
    (outcome) =>
      outcome.result !== null &&
      (outcome.result.nonBlackRatio ?? 0) > 0.005 &&
      outcome.result.diagnostics.webglVersion >= 2,
  );
  const hardware = rendered.filter(
    (outcome) => outcome.result?.classification.rendererClass === "hardware-verified",
  );

  const rows = outcomes.map((outcome) => {
    if (outcome.error || !outcome.result) {
      return `| ${outcome.label} | — | — | — | — | — | failed: ${(outcome.error ?? "unknown")
        .split("\n")[0]
        .replaceAll("|", "/")} |`;
    }
    const result = outcome.result;
    const renderedNonBlack = (result.nonBlackRatio ?? 0) > 0.005;
    return [
      "|",
      outcome.label,
      "|",
      `WebGL ${result.diagnostics.webglVersion}`,
      "|",
      (result.diagnostics.rendererString || "unavailable").replaceAll("|", "/"),
      "|",
      result.classification.label.replaceAll("|", "/"),
      "|",
      `${((result.nonBlackRatio ?? 0) * 100).toFixed(1)}%`,
      "|",
      `${formatMs(result.frameP95Ms)} ms`,
      "|",
      renderedNonBlack ? "yes" : "no",
      "|",
    ].join(" ");
  });

  const best = hardware[0] ?? rendered[0] ?? null;
  const headlessResult = rendered.find((outcome) => outcome.headless && outcome.result) ?? null;
  const headedResult = rendered.find((outcome) => !outcome.headless && outcome.result) ?? null;
  const headlessVerified =
    headlessResult?.result?.classification.rendererClass === "hardware-verified";

  const conclusion = [
    "### Phase 2 gate reading",
    "",
    best?.result
      ? `Best measured configuration: **${best.label}** — ${best.result.diagnostics.rendererString}, ` +
        `${best.result.classification.label}, diagnostic p95 ${formatMs(best.result.frameP95Ms)} ms.`
      : "No configuration produced a non-black WebGL2 frame.",
    "",
    `- G2.1 (WebGL renderer and flags): ${
      hardware.length > 0
        ? "a hardware-classified configuration exists (see table)."
        : "no configuration classified as hardware-accelerated on this machine."
    }`,
    `- G2.5 (headless capture viability): ${
      headlessResult?.result
        ? `headless Chromium rendered a non-black frame (${(
            (headlessResult.result.nonBlackRatio ?? 0) * 100
          ).toFixed(1)}% non-black, ${headlessResult.result.classification.label}).`
        : "headless Chromium did not produce a usable frame."
    }`,
    `- G2.6 (WebGL2 + texture size): ${
      headlessResult?.result &&
      headlessResult.result.diagnostics.webglVersion >= 2 &&
      headlessResult.result.diagnostics.maxTextureSize >= 2048
        ? `WebGL2 with MAX_TEXTURE_SIZE ${headlessResult.result.diagnostics.maxTextureSize}.`
        : "headless WebGL2 / MAX_TEXTURE_SIZE ≥ 2048 was not confirmed."
    }`,
    headedResult?.result
      ? `- Headed Chromium: ${headedResult.result.diagnostics.rendererString}, ${headedResult.result.classification.label}.`
      : "- Headed Chromium did not run or did not render (may be unavailable in this session).",
    "",
    headlessVerified
      ? "Measured headless capture is hardware-verified on this machine. Phase 7 may plan on headless"
      : "Measured headless capture is not hardware-verified. Phase 7 must not assume headless hardware",
    headlessVerified
      ? "Chromium with these flags, but must still re-run the paired diagnostic at job start; the claim"
      : "capture: the capture path needs either a verified headed Chromium with an off-screen window or",
    headlessVerified
      ? "is per job and per machine, never permanent (docs/08 §8.3.5)."
      : "an explicit software-rendering fallback before capture work starts.",
  ].join("\n");

  const markdown = [
    environmentSummary(),
    "",
    "Diagnostic scene: demo arena, 10 marbles, 120 rendered frames, 1 s warm-up, 1280×720.",
    "",
    "| Configuration | API | Renderer | Classification | Non-black pixels | Frame p95 | Rendered |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
    conclusion,
  ].join("\n");

  appendBenchmarkSection("Phase 2 — WebGL probe (G2.1, G2.5, G2.6)", markdown);

  if (rendered.length === 0) {
    console.error("No configuration rendered a non-black WebGL2 frame.");
    process.exitCode = 1;
    return;
  }
  console.log(`\nScreenshots and results saved under ${evidenceDir}`);
  console.log(`Benchmark log: docs/benchmarks.md`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
