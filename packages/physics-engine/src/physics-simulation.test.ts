import { describe, expect, it } from "vitest";
import {
  SNAPSHOT_STRIDE,
  SimulationRunner,
  createTransforms,
} from "@marble-studio/simulation-core";
import { createPhysicsSimulation } from "./physics-simulation.js";

const SEED = "0123456789abcdef";

async function runTicks(seed: string, ticks: number, marbleCount = 10): Promise<Float32Array> {
  const physics = await createPhysicsSimulation({ seed, marbleCount });
  try {
    for (let index = 0; index < ticks; index += 1) {
      physics.step(1 / 60);
    }
    const transforms = createTransforms(marbleCount);
    physics.writeTransforms(transforms);
    return transforms;
  } finally {
    physics.dispose();
  }
}

describe("PhysicsSimulation determinism", () => {
  it("produces identical transforms for 600 ticks across three runs", async () => {
    const runs = await Promise.all([runTicks(SEED, 600), runTicks(SEED, 600), runTicks(SEED, 600)]);
    expect(runs[1]).toEqual(runs[0]);
    expect(runs[2]).toEqual(runs[0]);
  });

  it("produces different transforms for different seeds", async () => {
    const first = await runTicks("0000000000000001", 120);
    const second = await runTicks("0000000000000002", 120);
    expect(first).not.toEqual(second);
  });

  it("keeps marbles inside the arena and above the floor", async () => {
    const transforms = await runTicks(SEED, 600, 20);
    for (let index = 0; index < 20; index += 1) {
      const offset = index * SNAPSHOT_STRIDE;
      expect(Number.isFinite(transforms[offset])).toBe(true);
      expect(transforms[offset + 1]!).toBeGreaterThan(-0.5);
      expect(Math.abs(transforms[offset]!)).toBeLessThan(16);
      expect(Math.abs(transforms[offset + 2]!)).toBeLessThan(16);
    }
  });

  it("reproduces the same checksum after reset", async () => {
    const physics = await createPhysicsSimulation({ seed: SEED, marbleCount: 10 });
    try {
      const first = new SimulationRunner(physics);
      for (let index = 0; index < 600; index += 1) {
        first.stepOnce();
      }
      const firstChecksum = await first.checksum();
      expect(first.tick).toBe(600);

      first.reset();
      for (let index = 0; index < 600; index += 1) {
        first.stepOnce();
      }
      expect(await first.checksum()).toBe(firstChecksum);
    } finally {
      physics.dispose();
    }
  });

  it("is independent of the frame rate that drives the fixed-step clock", async () => {
    const directPhysics = await createPhysicsSimulation({ seed: SEED, marbleCount: 10 });
    const direct = new SimulationRunner(directPhysics);
    for (let index = 0; index < 600; index += 1) {
      direct.stepOnce();
    }

    const acceleratedPhysics = await createPhysicsSimulation({ seed: SEED, marbleCount: 10 });
    const accelerated = new SimulationRunner(acceleratedPhysics);
    let frames = 0;
    while (accelerated.tick < 600 && frames < 10_000) {
      accelerated.advance(1 / 120);
      frames += 1;
    }

    try {
      expect(accelerated.tick).toBe(600);
      expect(await direct.checksum()).toBe(await accelerated.checksum());
    } finally {
      directPhysics.dispose();
      acceleratedPhysics.dispose();
    }
  });

  it("keeps the remaining world valid when a concurrent world is disposed", async () => {
    // React StrictMode mounts effects twice, so two sessions can be created in
    // the same tick; the unused one is disposed while the other keeps stepping.
    const [discarded, kept] = await Promise.all([
      createPhysicsSimulation({ seed: SEED, marbleCount: 10 }),
      createPhysicsSimulation({ seed: SEED, marbleCount: 10 }),
    ]);
    try {
      discarded.dispose();
      for (let index = 0; index < 60; index += 1) {
        kept.step(1 / 60);
      }
      expect(kept.bodyCount).toBe(11);
      const transforms = createTransforms(10);
      kept.writeTransforms(transforms);
      expect(Number.isFinite(transforms[1])).toBe(true);
    } finally {
      kept.dispose();
    }
  });
});
