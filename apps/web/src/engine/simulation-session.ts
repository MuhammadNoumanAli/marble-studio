import { createPhysicsSimulation } from "@marble-studio/physics-engine";
import { SimulationRunner, type StepAdvance } from "@marble-studio/simulation-core";
import {
  classifyRenderer,
  SimulationView,
  type QualityPreset,
  type QualityPresetName,
  type RendererClassification,
  type RendererDiagnostics,
  resolvePreset,
} from "@marble-studio/three-engine";

export interface SimulationTelemetry {
  state: "running" | "paused";
  tick: number;
  simulationSeconds: number;
  fps: number;
  frameMs: number;
  frameP95Ms: number | null;
  simMs: number;
  renderMs: number;
  drawCalls: number;
  triangles: number;
  bodyCount: number;
  preset: QualityPreset;
  diagnostics: RendererDiagnostics;
  classification: RendererClassification;
  contextLosses: number;
  droppedSeconds: number;
}

export interface SimulationSessionOptions {
  canvas: HTMLCanvasElement;
  marbleCount: number;
  preset: QualityPresetName | string;
  seed: string;
}

type TelemetryListener = (telemetry: SimulationTelemetry) => void;

function percentile(samples: number[], fraction: number): number | null {
  if (samples.length === 0) {
    return null;
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] ?? null;
}

/**
 * Owns the live loop: fixed-step simulation, interpolated rendering, telemetry.
 * React never enters the loop; it only receives throttled snapshots.
 */
export class SimulationSession {
  private readonly view: SimulationView;
  private readonly physics: Awaited<ReturnType<typeof createPhysicsSimulation>>;
  private readonly runner: SimulationRunner;
  private readonly preset: QualityPreset;
  private readonly listeners = new Set<TelemetryListener>();

  private running = false;
  private rafId = 0;
  private lastFrameAt = 0;
  private lastRenderAt = 0;
  private lastTelemetryAt = 0;
  private lastSimMs = 0;
  private lastRenderMs = 0;
  private lastFrameMs = 0;
  private lastDroppedSeconds = 0;
  private drawCalls = 0;
  private triangles = 0;
  private renderTimestamps: number[] = [];
  private frameSamples: number[] = [];
  private disposed = false;

  private constructor(
    view: SimulationView,
    physics: Awaited<ReturnType<typeof createPhysicsSimulation>>,
    preset: QualityPreset,
  ) {
    this.view = view;
    this.physics = physics;
    this.preset = preset;
    this.runner = new SimulationRunner(physics);
  }

  static async create(options: SimulationSessionOptions): Promise<SimulationSession> {
    const preset = resolvePreset(options.preset);
    const view = new SimulationView({
      canvas: options.canvas,
      preset,
      marbleCount: options.marbleCount,
    });
    let physics: Awaited<ReturnType<typeof createPhysicsSimulation>>;
    try {
      physics = await createPhysicsSimulation({
        seed: options.seed,
        marbleCount: options.marbleCount,
      });
    } catch (error) {
      view.dispose();
      throw error;
    }
    const session = new SimulationSession(view, physics, preset);
    session.draw();
    return session;
  }

  subscribe(listener: TelemetryListener): () => void {
    this.listeners.add(listener);
    listener(this.telemetry());
    return () => {
      this.listeners.delete(listener);
    };
  }

  get state(): "running" | "paused" {
    return this.running ? "running" : "paused";
  }

  start(): void {
    if (this.disposed || this.running) {
      return;
    }
    this.running = true;
    this.lastFrameAt = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
    this.emit();
  }

  pause(): void {
    if (!this.running) {
      return;
    }
    this.running = false;
    cancelAnimationFrame(this.rafId);
    this.draw();
    this.emit();
  }

  stepOnce(): void {
    if (this.disposed) {
      return;
    }
    if (this.running) {
      this.pause();
    }
    this.runner.stepOnce();
    this.draw();
    this.emit();
  }

  reset(): void {
    if (this.disposed) {
      return;
    }
    this.pause();
    this.runner.reset();
    this.renderTimestamps = [];
    this.frameSamples = [];
    this.draw();
    this.emit();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.running = false;
    cancelAnimationFrame(this.rafId);
    this.listeners.clear();
    this.view.dispose();
    this.physics.dispose();
  }

  private readonly loop = (now: number): void => {
    if (!this.running || this.disposed) {
      return;
    }

    const elapsed = Math.max(0, Math.min(0.25, (now - this.lastFrameAt) / 1000));
    this.lastFrameAt = now;

    const stepStart = performance.now();
    const advance: StepAdvance = this.runner.advance(elapsed);
    this.lastSimMs = performance.now() - stepStart;
    this.lastDroppedSeconds = advance.droppedSeconds;

    const interval = 1000 / this.preset.targetFps;
    if (now - this.lastRenderAt >= interval - 1) {
      this.draw();
      this.lastFrameMs = now - (this.lastRenderAt || now);
      this.lastRenderAt = now;
      this.recordFrame(this.lastFrameMs, now);
    }

    if (now - this.lastTelemetryAt >= 250) {
      this.emit();
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  private draw(): void {
    this.view.updateMarbles(this.runner.interpolatedTransforms());
    const stats = this.view.render();
    this.lastRenderMs = stats.renderMs;
    this.drawCalls = stats.drawCalls;
    this.triangles = stats.triangles;
  }

  private recordFrame(frameMs: number, now: number): void {
    this.frameSamples.push(frameMs);
    if (this.frameSamples.length > 120) {
      this.frameSamples.shift();
    }
    this.renderTimestamps.push(now);
    while (this.renderTimestamps.length > 0 && now - (this.renderTimestamps[0] ?? now) > 1000) {
      this.renderTimestamps.shift();
    }
  }

  private telemetry(): SimulationTelemetry {
    const diagnostics = this.view.diagnostics();
    const frameP95Ms = percentile(this.frameSamples, 0.95);
    const budgetMs = 1000 / this.preset.targetFps;
    const first = this.renderTimestamps[0];
    const last = this.renderTimestamps.at(-1);
    const fps =
      first !== undefined && last !== undefined && last > first
        ? ((this.renderTimestamps.length - 1) * 1000) / (last - first)
        : 0;

    return {
      state: this.running ? "running" : "paused",
      tick: this.runner.tick,
      simulationSeconds: this.runner.simulatedSeconds,
      fps,
      frameMs: this.lastFrameMs,
      frameP95Ms,
      simMs: this.lastSimMs,
      renderMs: this.lastRenderMs,
      drawCalls: this.drawCalls,
      triangles: this.triangles,
      bodyCount: this.physics.bodyCount,
      preset: this.preset,
      diagnostics,
      classification: classifyRenderer(diagnostics, frameP95Ms, budgetMs),
      contextLosses: this.view.contextLossesCount,
      droppedSeconds: this.lastDroppedSeconds,
    };
  }

  private emit(): void {
    this.lastTelemetryAt = performance.now();
    const telemetry = this.telemetry();
    for (const listener of this.listeners) {
      listener(telemetry);
    }
  }
}
