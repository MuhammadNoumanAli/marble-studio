import { MAX_CATCH_UP_STEPS, SIMULATION_DT } from "./constants.js";

export interface StepAdvance {
  /** Fixed simulation steps to run this frame. */
  steps: number;
  /** Fraction of the next step already elapsed, in [0, 1). */
  alpha: number;
  /** Wall-clock seconds dropped because the catch-up cap was exceeded. */
  droppedSeconds: number;
}

export interface FixedStepOptions {
  dt?: number;
  maxCatchUpSteps?: number;
}

/**
 * Accumulates real time and drains it in fixed steps. Catching up is capped so
 * a slow frame cannot trigger an unbounded burst of physics work; excess time
 * is dropped and reported instead of silently changing the step size.
 */
export class FixedStepClock {
  readonly dt: number;
  readonly maxCatchUpSteps: number;
  private accumulator = 0;

  constructor(options: FixedStepOptions = {}) {
    this.dt = options.dt ?? SIMULATION_DT;
    this.maxCatchUpSteps = options.maxCatchUpSteps ?? MAX_CATCH_UP_STEPS;
    if (!(this.dt > 0) || !Number.isFinite(this.dt)) {
      throw new RangeError("Fixed step dt must be a positive finite number");
    }
    if (!Number.isInteger(this.maxCatchUpSteps) || this.maxCatchUpSteps < 1) {
      throw new RangeError("maxCatchUpSteps must be a positive integer");
    }
  }

  get pendingSeconds(): number {
    return this.accumulator;
  }

  get alpha(): number {
    return this.accumulator / this.dt;
  }

  advance(elapsedSeconds: number): StepAdvance {
    if (Number.isFinite(elapsedSeconds) && elapsedSeconds > 0) {
      this.accumulator += elapsedSeconds;
    }

    const epsilon = 1e-9;
    let steps = Math.floor(this.accumulator / this.dt + epsilon);
    let droppedSeconds = 0;

    if (steps > this.maxCatchUpSteps) {
      const droppedSteps = steps - this.maxCatchUpSteps;
      droppedSeconds = droppedSteps * this.dt;
      this.accumulator -= droppedSeconds;
      steps = this.maxCatchUpSteps;
    }

    this.accumulator -= steps * this.dt;
    if (this.accumulator < 0) {
      this.accumulator = 0;
    }
    // Guard against a lingering whole step after floating-point drift.
    if (this.accumulator >= this.dt) {
      this.accumulator %= this.dt;
    }

    return {
      steps,
      alpha: this.accumulator / this.dt,
      droppedSeconds,
    };
  }

  reset(): void {
    this.accumulator = 0;
  }
}
