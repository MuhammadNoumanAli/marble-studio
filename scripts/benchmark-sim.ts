import { chromium, type Browser, type Page } from "@playwright/test";
import {
  appendBenchmarkSection,
  type BrowserRunResult,
  environmentSummary,
  formatMs,
  GPU_ARGS,
  startWebServer,
} from "./lib/web-harness.js";

const MARBLE_COUNTS = [10, 20, 50, 100] as const;
const PORT = 5293;

interface Options {
  headed: boolean;
  preset: string;
  warmupMs: number;
  measureMs: number;
  marbles: number[];
}

function parseOptions(argv: string[]): Options {
  const options: Options = {
    headed: false,
    preset: "low",
    warmupMs: 2_000,
    measureMs: 10_000,
    marbles: [...MARBLE_COUNTS],
  };
  for (const argument of argv) {
    if (argument === "--headed") {
      options.headed = true;
    } else if (argument.startsWith("--preset=")) {
      options.preset = argument.slice("--preset=".length);
    } else if (argument.startsWith("--warmupMs=")) {
      options.warmupMs = Math.max(0, Number.parseInt(argument.slice("--warmupMs=".length), 10));
    } else if (argument.startsWith("--measureMs=")) {
      options.measureMs = Math.max(500, Number.parseInt(argument.slice("--measureMs=".length), 10));
    } else if (argument.startsWith("--marbles=")) {
      options.marbles = argument
        .slice("--marbles=".length)
        .split(",")
        .map((value) => Number.parseInt(value, 10))
        .filter((value) => Number.isFinite(value) && value > 0);
    }
  }
  return options;
}

interface RunOutcome {
  marbles: number;
  result: BrowserRunResult | null;
  error: string | null;
}

// Physics step budgets from docs/08-performance.md §8.1.1 (p95 per tick).
const SIM_STEP_BUDGET_MS: Record<number, number> = {
  10: 2,
  20: 3,
  50: 6,
  100: 9,
};

function stepBudgetVerdict(marbles: number, simP95Ms: number | null): string {
  const budget = SIM_STEP_BUDGET_MS[marbles];
  if (budget === undefined || simP95Ms === null) {
    return "no budget";
  }
  if (simP95Ms <= budget) {
    return `within ${budget} ms`;
  }
  if (simP95Ms <= budget * 4) {
    return `over ${budget} ms budget`;
  }
  return `severely over ${budget} ms budget`;
}

async function runCount(
  browser: Browser,
  baseUrl: string,
  options: Options,
  marbles: number,
): Promise<RunOutcome> {
  const query = new URLSearchParams({
    scenario: "benchmark",
    marbles: String(marbles),
    preset: options.preset,
    warmupMs: String(options.warmupMs),
    measureMs: String(options.measureMs),
  });
  let page: Page | undefined;
  try {
    page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const consoleErrors: string[] = [];
    page.on("pageerror", (error) => consoleErrors.push(error.message));
    await page.goto(`${baseUrl}/bench.html?${query.toString()}`, {
      waitUntil: "commit",
      timeout: 120_000,
    });
    await page.waitForFunction("window.__marbleBench && window.__marbleBench.done === true", null, {
      // 10 s measurement + 2 s warm-up + Wasm/scene startup; generous but bounded.
      timeout: 240_000,
    });
    const result = (await page.evaluate("window.__marbleBench")) as BrowserRunResult | undefined;
    if (!result) {
      return { marbles, result: null, error: "benchmark page produced no result" };
    }
    if (result.error) {
      return { marbles, result, error: result.error };
    }
    if (result.frames <= 0) {
      return {
        marbles,
        result,
        error: consoleErrors[0] ?? "no frames were rendered during the measurement window",
      };
    }
    return { marbles, result, error: null };
  } catch (error) {
    return {
      marbles,
      result: null,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    await page?.close().catch(() => undefined);
  }
}

function buildMarkdown(outcomes: RunOutcome[], options: Options): { body: string; failed: number } {
  const anyResult = outcomes.find((outcome) => outcome.result !== null)?.result ?? null;
  const presetName = anyResult?.preset ?? options.preset;

  const rows = outcomes.map((outcome) => {
    if (!outcome.result) {
      return `| ${outcome.marbles} | — | — | — | — | — | — | — | failed: ${(
        outcome.error ?? "unknown"
      )
        .split("\n")[0]
        .replaceAll("|", "/")} |`;
    }
    const result = outcome.result;
    const verdict = stepBudgetVerdict(outcome.marbles, result.simP95Ms);
    return [
      "|",
      String(outcome.marbles),
      "|",
      result.effectiveFps.toFixed(1),
      "|",
      formatMs(result.frameP50Ms),
      "|",
      formatMs(result.frameP95Ms),
      "|",
      formatMs(result.simP50Ms),
      "|",
      formatMs(result.simP95Ms),
      "|",
      String(result.drawCalls),
      "|",
      String(result.triangles),
      "|",
      outcome.error ? `error: ${outcome.error.replaceAll("|", "/")}` : verdict,
      "|",
    ].join(" ");
  });

  const budgetLines = [10, 20, 50, 100].map((marbles) => {
    const budget = SIM_STEP_BUDGET_MS[marbles];
    return `- ${marbles} marbles: physics step p95 target ${budget} ms`;
  });

  const hardware = anyResult?.classification.rendererClass === "hardware-verified";
  const renderNote = hardware
    ? `classification **${anyResult?.classification.label}** for this diagnostic.`
    : `classification **${anyResult?.classification.label ?? "unverified"}**; ` +
      "timings are recorded as measured, not adjusted.";

  const failed = outcomes.filter((outcome) => outcome.error !== null).length;

  const body = [
    environmentSummary(),
    `- Command: \`pnpm bench:sim${options.headed ? " --headed" : ""} --preset=${options.preset} ` +
      `--warmupMs=${options.warmupMs} --measureMs=${options.measureMs}\``,
    `- Scenario: \`/bench.html\` benchmark mode, demo arena, preset **${presetName}**, ` +
      `${options.warmupMs} ms warm-up, ${options.measureMs} ms measurement, seed \`5eed0000c0ffee01\`.`,
    `- Renderer: ${anyResult?.diagnostics.rendererString ?? "unavailable"} — ${renderNote}`,
    "",
    "| Marbles | Effective FPS | Frame p50 | Frame p95 | Sim step p50 | Sim step p95 | Draw calls | Triangles | Gate |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
    "Frame timings are wall-clock between rendered frames with the preset's render cap applied.",
    "Sim step timings cover `SimulationRunner.advance()` (physics stepping only). Budgets:",
    "",
    ...budgetLines,
    "",
    failed > 0
      ? `**${failed} of ${outcomes.length} run(s) failed.** Failures are recorded as measured, not replaced.`
      : "All runs produced frames. Slow results are recorded as measured; the preview may report " +
        '"simulation slower than real time" (docs/08 §8.1.1).',
    "",
    "Reminder: preview budgets are p95 targets, not averages, and this machine is the documented",
    "15 W i5-6300U target. Results above do not change the fixed 1/60 s simulation step.",
  ].join("\n");

  return { body, failed };
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  const server = await startWebServer(PORT);
  const outcomes: RunOutcome[] = [];
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({
      headless: !options.headed,
      args: GPU_ARGS,
      timeout: 60_000,
    });
    for (const marbles of options.marbles) {
      console.log(`Benchmarking ${marbles} marble(s) at preset "${options.preset}"…`);
      const outcome = await runCount(browser, server.url, options, marbles);
      outcomes.push(outcome);
      if (outcome.error) {
        console.log(`  failed: ${outcome.error.split("\n")[0]}`);
      } else if (outcome.result) {
        const result = outcome.result;
        console.log(
          `  ${result.effectiveFps.toFixed(1)} fps | frame p95 ${formatMs(result.frameP95Ms)} ms | ` +
            `sim p95 ${formatMs(result.simP95Ms)} ms | ${result.drawCalls} calls`,
        );
      }
    }
  } finally {
    await browser?.close().catch(() => undefined);
    server.stop();
  }

  const { body, failed } = buildMarkdown(outcomes, options);
  appendBenchmarkSection("Phase 2 — Marble simulation benchmark (G2.4)", body);

  console.log(`\nBenchmark log: docs/benchmarks.md`);
  if (outcomes.every((outcome) => outcome.result === null)) {
    console.error("No marble count produced a benchmark result.");
    process.exitCode = 1;
    return;
  }
  if (failed === outcomes.length) {
    console.error("All marble counts failed.");
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
