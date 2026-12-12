import { describe, expect, it } from "vitest";
import { FixedStepClock } from "./fixed-step.js";
import { SIMULATION_DT } from "./constants.js";

function totalSteps(pattern: number[], dt = SIMULATION_DT): number {
  const clock = new FixedStepClock({ dt });
  return pattern.reduce((sum, delta) => sum + clock.advance(delta).steps, 0);
}

describe("FixedStepClock", () => {
  it("drains one second of 60 Hz frames into 60 steps", () => {
    const clock = new FixedStepClock();
    let steps = 0;
    for (let frame = 0; frame < 60; frame += 1) {
      steps += clock.advance(1 / 60).steps;
    }
    expect(steps).toBe(60);
    expect(clock.alpha).toBeGreaterThanOrEqual(0);
    expect(clock.alpha).toBeLessThan(0.01);
  });

  it("produces the same step count for different frame-rate patterns", () => {
    const at120 = Array.from({ length: 1200 }, () => 1 / 120);
    const at30 = Array.from({ length: 300 }, () => 1 / 30);
    const irregular = Array.from({ length: 500 }, (_, index) => (index % 2 === 0 ? 0.026 : 0.014));

    expect(totalSteps(at120)).toBe(600);
    expect(totalSteps(at30)).toBe(600);
    expect(totalSteps(irregular)).toBe(600);
  });

  it("caps catch-up and reports dropped wall-clock time", () => {
    const clock = new FixedStepClock();
    const result = clock.advance(1);
    expect(result.steps).toBe(5);
    expect(result.droppedSeconds).toBeCloseTo(1 - 5 * SIMULATION_DT, 6);
    expect(result.alpha).toBeGreaterThanOrEqual(0);
    expect(result.alpha).toBeLessThan(1);
  });

  it("ignores non-positive and non-finite deltas", () => {
    const clock = new FixedStepClock();
    expect(clock.advance(0).steps).toBe(0);
    expect(clock.advance(-1).steps).toBe(0);
    expect(clock.advance(Number.NaN).steps).toBe(0);
  });

  it("resets its accumulator", () => {
    const clock = new FixedStepClock();
    clock.advance(SIMULATION_DT * 0.5);
    clock.reset();
    expect(clock.pendingSeconds).toBe(0);
    expect(clock.advance(SIMULATION_DT * 0.5).steps).toBe(0);
  });
});
