import { SIMULATION_DT } from "./constants.js";
import { FixedStepClock, type FixedStepOptions, type StepAdvance } from "./fixed-step.js";
import { createTransforms, interpolateTransforms, snapshotChecksum } from "./snapshot.js";

/** Anything the runner can advance at a fixed timestep. */
export interface SimulationStepper {
  readonly marbleCount: number;
  reset(): void;
  step(dtSeconds: number): void;
  writeTransforms(out: Float32Array): void;
}

export interface SimulationRunnerOptions extends FixedStepOptions {
  /** Sampling interval for snapshots; Phase 2 writes every tick. */
  snapshotIntervalTicks?: number;
}

/**
 * Owns the fixed-timestep clock and the previous/current transform snapshots.
 * Rendering interpolates between them so visuals stay smooth regardless of
 * display refresh rate; simulation ticks never depend on frame rate.
 */
export class SimulationRunner {
  readonly dt: number;
  readonly marbleCount: number;
  tick = 0;

  private readonly stepper: SimulationStepper;
  private readonly clock: FixedStepClock;
  private readonly previous: Float32Array;
  private readonly current: Float32Array;
  private readonly interpolated: Float32Array;

  constructor(stepper: SimulationStepper, options: SimulationRunnerOptions = {}) {
    this.stepper = stepper;
    this.marbleCount = stepper.marbleCount;
    this.dt = options.dt ?? SIMULATION_DT;
    this.clock = new FixedStepClock({
      dt: this.dt,
      maxCatchUpSteps: options.maxCatchUpSteps,
    });
    this.previous = createTransforms(this.marbleCount);
    this.current = createTransforms(this.marbleCount);
    this.interpolated = createTransforms(this.marbleCount);
    this.captureInitial();
  }

  get alpha(): number {
    return this.clock.alpha;
  }

  get simulatedSeconds(): number {
    return this.tick * this.dt;
  }

  get currentTransforms(): Float32Array {
    return this.current;
  }

  captureInitial(): void {
    this.stepper.writeTransforms(this.current);
    this.previous.set(this.current);
  }

  reset(): void {
    this.stepper.reset();
    this.tick = 0;
    this.clock.reset();
    this.captureInitial();
    this.interpolated.set(this.current);
  }

  stepOnce(): void {
    this.previous.set(this.current);
    this.stepper.step(this.dt);
    this.stepper.writeTransforms(this.current);
    this.tick += 1;
  }

  advance(elapsedSeconds: number): StepAdvance {
    const result = this.clock.advance(elapsedSeconds);
    for (let step = 0; step < result.steps; step += 1) {
      this.stepOnce();
    }
    return result;
  }

  /** Interpolated transforms for rendering; reused buffer, do not mutate. */
  interpolatedTransforms(): Float32Array {
    interpolateTransforms(this.previous, this.current, this.clock.alpha, this.interpolated);
    return this.interpolated;
  }

  checksum(): Promise<string> {
    return snapshotChecksum(this.current, this.tick, this.marbleCount);
  }
}
