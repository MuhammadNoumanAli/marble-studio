import { describe, expect, it } from "vitest";
import {
  createTransforms,
  interpolateTransforms,
  snapshotChecksum,
  SNAPSHOT_STRIDE,
} from "./snapshot.js";
import { SimulationRunner, type SimulationStepper } from "./simulation-runner.js";

class CountingStepper implements SimulationStepper {
  readonly marbleCount = 2;
  private stepCount = 0;

  reset(): void {
    this.stepCount = 0;
  }

  step(): void {
    this.stepCount += 1;
  }

  writeTransforms(out: Float32Array): void {
    out[0] = this.stepCount;
    out[1] = 0;
    out[2] = 0;
    out[3] = 0;
    out[4] = 0;
    out[5] = 0;
    out[6] = 1;
    out[7] = -this.stepCount;
    out[8] = 0;
    out[9] = 0;
    out[10] = 0;
    out[11] = 0;
    out[12] = 0;
    out[13] = 1;
  }
}

describe("snapshots", () => {
  it("interpolates positions linearly", () => {
    const previous = createTransforms(1);
    const current = createTransforms(1);
    const out = createTransforms(1);
    current[0] = 10;
    current[1] = -4;
    current[2] = 2;
    current[6] = 1;
    previous[6] = 1;

    interpolateTransforms(previous, current, 0.5, out);
    expect(out[0]).toBeCloseTo(5);
    expect(out[1]).toBeCloseTo(-2);
    expect(out[2]).toBeCloseTo(1);
    expect(out[6]).toBeCloseTo(1);
  });

  it("slerps the shortest rotation path", () => {
    const previous = createTransforms(1);
    const current = createTransforms(1);
    const out = createTransforms(1);
    previous[6] = 1; // identity
    const half = Math.SQRT1_2;
    current[4] = half; // 90° about +Y
    current[6] = half;

    interpolateTransforms(previous, current, 0.5, out);
    expect(out[4]).toBeCloseTo(Math.sin(Math.PI / 8), 5);
    expect(out[6]).toBeCloseTo(Math.cos(Math.PI / 8), 5);
    expect(Math.hypot(out[3]!, out[4]!, out[5]!, out[6]!)).toBeCloseTo(1, 6);
  });

  it("produces stable checksums and changes with the tick", async () => {
    const transforms = createTransforms(2);
    transforms[0] = 1.5;
    transforms[6] = 1;
    transforms[7] = -1.5;
    transforms[13] = 1;

    const first = await snapshotChecksum(transforms, 600, 2);
    const second = await snapshotChecksum(transforms, 600, 2);
    const later = await snapshotChecksum(transforms, 601, 2);
    expect(first).toBe(second);
    expect(first).not.toBe(later);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("SimulationRunner", () => {
  it("advances fixed ticks and interpolates without allocating", () => {
    const runner = new SimulationRunner(new CountingStepper());
    expect(runner.tick).toBe(0);
    expect(runner.currentTransforms[SNAPSHOT_STRIDE]).toBeCloseTo(0);

    runner.advance(1 / 60);
    expect(runner.tick).toBe(1);
    expect(runner.currentTransforms[0]).toBe(1);

    runner.advance(2 / 60);
    expect(runner.tick).toBe(3);

    const interpolated = runner.interpolatedTransforms();
    expect(interpolated).toBe(runner.interpolatedTransforms());
  });

  it("resets to the initial state", () => {
    const runner = new SimulationRunner(new CountingStepper());
    runner.advance(0.5);
    runner.reset();
    expect(runner.tick).toBe(0);
    expect(runner.currentTransforms[0]).toBe(0);
  });

  it("reaches the same checksum after 600 ticks from different frame patterns", async () => {
    const direct = new SimulationRunner(new CountingStepper());
    for (let index = 0; index < 600; index += 1) {
      direct.stepOnce();
    }

    const accelerated = new SimulationRunner(new CountingStepper());
    let frames = 0;
    while (accelerated.tick < 600 && frames < 5000) {
      accelerated.advance(1 / 120);
      frames += 1;
    }

    expect(accelerated.tick).toBe(600);
    expect(await accelerated.checksum()).toBe(await direct.checksum());
  });
});
