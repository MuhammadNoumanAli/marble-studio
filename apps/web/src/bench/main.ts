import { createPhysicsSimulation } from "@marble-studio/physics-engine";
import { SimulationRunner } from "@marble-studio/simulation-core";
import {
  classifyRenderer,
  resolvePreset,
  SimulationView,
  type RendererClassification,
  type RendererDiagnostics,
} from "@marble-studio/three-engine";

export interface BenchmarkResult {
  done: boolean;
  scenario: "diagnostic" | "benchmark";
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
  diagnostics: RendererDiagnostics;
  classification: RendererClassification;
  contextLosses: number;
  hardwareConcurrency: number;
  userAgent: string;
  startedAt: string;
  error: string | null;
}

declare global {
  interface Window {
    __marbleBench?: BenchmarkResult;
  }
}

function intParam(params: URLSearchParams, key: string, fallback: number): number {
  const raw = params.get(key);
  const value = raw === null ? Number.NaN : Number.parseInt(raw, 10);
  return Number.isFinite(value) ? value : fallback;
}

function percentile(samples: number[], fraction: number): number | null {
  if (samples.length === 0) {
    return null;
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] ?? null;
}

function readNonBlackRatio(view: SimulationView): number {
  const gl = view.renderer.getContext();
  const width = gl.drawingBufferWidth;
  const height = gl.drawingBufferHeight;
  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  let nonBlack = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    if ((pixels[index] ?? 0) + (pixels[index + 1] ?? 0) + (pixels[index + 2] ?? 0) > 18) {
      nonBlack += 1;
    }
  }
  return nonBlack / (width * height);
}

async function main(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const scenario = params.get("scenario") === "diagnostic" ? "diagnostic" : "benchmark";
  const marbles = Math.max(1, Math.min(500, intParam(params, "marbles", 10)));
  const preset = resolvePreset(params.get("preset"));
  const warmupMs = Math.max(
    0,
    intParam(params, "warmupMs", scenario === "diagnostic" ? 1000 : 2000),
  );
  const measureMs = Math.max(500, intParam(params, "measureMs", 10_000));
  const diagnosticFrames = Math.max(30, intParam(params, "frames", 120));
  const seed = params.get("seed") ?? "5eed0000c0ffee01";
  const output = document.getElementById("bench-output");

  const canvas = document.getElementById("bench-canvas");
  if (!(canvas instanceof HTMLCanvasElement)) {
    throw new Error("bench canvas is missing");
  }

  const physics = await createPhysicsSimulation({ seed, marbleCount: marbles });
  const view = new SimulationView({ canvas, preset, marbleCount: marbles });
  const runner = new SimulationRunner(physics);
  view.updateMarbles(runner.interpolatedTransforms());
  view.render();

  const startedAt = new Date().toISOString();
  const frameSamples: number[] = [];
  const simSamples: number[] = [];
  const renderSamples: number[] = [];
  const started = performance.now();
  const measureStart = started + warmupMs;

  let last = started;
  let lastRender = started;
  let renderedDiagnosticFrames = 0;
  let measuredFrames = 0;
  let measuredStart = measureStart;
  let measuredEnd = measureStart;
  let drawCalls = 0;
  let triangles = 0;
  let finished = false;

  const interval = 1000 / preset.targetFps;

  const finish = (nonBlackRatio: number | null): void => {
    if (finished) {
      return;
    }
    finished = true;
    const measuredSeconds = Math.max(0, (measuredEnd - measuredStart) / 1000);
    const diagnostics = view.diagnostics();
    const frameP95 = percentile(frameSamples, 0.95);
    const result: BenchmarkResult = {
      done: true,
      scenario,
      marbles,
      preset: preset.name,
      width: preset.width,
      height: preset.height,
      targetFps: preset.targetFps,
      frames: measuredFrames,
      measuredSeconds,
      effectiveFps: measuredSeconds > 0 ? measuredFrames / measuredSeconds : 0,
      frameP50Ms: percentile(frameSamples, 0.5),
      frameP95Ms: frameP95,
      simP50Ms: percentile(simSamples, 0.5),
      simP95Ms: percentile(simSamples, 0.95),
      renderP50Ms: percentile(renderSamples, 0.5),
      renderP95Ms: percentile(renderSamples, 0.95),
      drawCalls,
      triangles,
      nonBlackRatio,
      diagnostics,
      classification: classifyRenderer(diagnostics, frameP95, 1000 / preset.targetFps),
      contextLosses: view.contextLossesCount,
      hardwareConcurrency: navigator.hardwareConcurrency,
      userAgent: navigator.userAgent,
      startedAt,
      error: null,
    };
    window.__marbleBench = result;
    if (output) {
      output.textContent = JSON.stringify(result, null, 2);
    }
  };

  const fail = (error: unknown): void => {
    if (finished) {
      return;
    }
    finished = true;
    const result: BenchmarkResult = {
      done: true,
      scenario,
      marbles,
      preset: preset.name,
      width: preset.width,
      height: preset.height,
      targetFps: preset.targetFps,
      frames: 0,
      measuredSeconds: 0,
      effectiveFps: 0,
      frameP50Ms: null,
      frameP95Ms: null,
      simP50Ms: null,
      simP95Ms: null,
      renderP50Ms: null,
      renderP95Ms: null,
      drawCalls: 0,
      triangles: 0,
      nonBlackRatio: null,
      diagnostics: view.diagnostics(),
      classification: { rendererClass: "unverified", label: "unverified" },
      contextLosses: view.contextLossesCount,
      hardwareConcurrency: navigator.hardwareConcurrency,
      userAgent: navigator.userAgent,
      startedAt,
      error: error instanceof Error ? error.message : String(error),
    };
    window.__marbleBench = result;
    if (output) {
      output.textContent = JSON.stringify(result, null, 2);
    }
  };

  const loop = (now: number): void => {
    if (finished) {
      return;
    }
    try {
      const elapsed = Math.max(0, Math.min(0.25, (now - last) / 1000));
      last = now;

      const simStart = performance.now();
      const advance = runner.advance(elapsed);
      const simMs = performance.now() - simStart;

      const shouldRender =
        scenario === "diagnostic" ? now >= measureStart : now - lastRender >= interval - 1;

      if (shouldRender) {
        view.updateMarbles(runner.interpolatedTransforms());
        const stats = view.render();
        const frameMs = Math.max(0.01, now - lastRender);
        lastRender = now;
        drawCalls = stats.drawCalls;
        triangles = stats.triangles;

        if (now >= measureStart) {
          if (measuredFrames === 0) {
            measuredStart = now;
          }
          measuredFrames += 1;
          measuredEnd = now;
          frameSamples.push(frameMs);
          renderSamples.push(stats.renderMs);
        }
        // Sim samples are per physics step so they are comparable to the
        // per-step budgets in docs/08-performance.md §8.1.1.
        if (advance.steps > 0) {
          simSamples.push(simMs / advance.steps);
        }

        if (scenario === "diagnostic") {
          renderedDiagnosticFrames += 1;
          if (renderedDiagnosticFrames >= diagnosticFrames) {
            const nonBlack = readNonBlackRatio(view);
            finish(nonBlack);
            return;
          }
        } else if (now - measureStart >= measureMs) {
          finish(null);
          return;
        }
      }

      requestAnimationFrame(loop);
    } catch (error) {
      fail(error);
    }
  };

  requestAnimationFrame(loop);
}

main().catch((error: unknown) => {
  const output = document.getElementById("bench-output");
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  window.__marbleBench = {
    done: true,
    scenario: "benchmark",
    marbles: 0,
    preset: "low",
    width: 0,
    height: 0,
    targetFps: 30,
    frames: 0,
    measuredSeconds: 0,
    effectiveFps: 0,
    frameP50Ms: null,
    frameP95Ms: null,
    simP50Ms: null,
    simP95Ms: null,
    renderP50Ms: null,
    renderP95Ms: null,
    drawCalls: 0,
    triangles: 0,
    nonBlackRatio: null,
    diagnostics: {
      webglVersion: 1,
      vendor: "unavailable",
      renderer: "unavailable",
      unmaskedVendor: null,
      unmaskedRenderer: null,
      rendererString: "unavailable",
      maxTextureSize: 0,
      maxRenderbufferSize: 0,
      maxTextureImageUnits: 0,
      maxVertexUniformVectors: 0,
      maxSamples: 0,
      drawingBufferWidth: 0,
      drawingBufferHeight: 0,
      gpuTimerAvailable: false,
      contextLosses: 0,
    },
    classification: { rendererClass: "unverified", label: "unverified" },
    contextLosses: 0,
    hardwareConcurrency: navigator.hardwareConcurrency,
    userAgent: navigator.userAgent,
    startedAt: new Date().toISOString(),
    error: message,
  };
  if (output) {
    output.textContent = message;
  }
});
