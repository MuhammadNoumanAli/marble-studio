import { describe, expect, it } from "vitest";
import {
  TrackConfigV1Schema,
  buildTrackSegment,
  createTrackSegment,
  type TrackConfigV1,
} from "@marble-studio/shared-types";
import { createPhysicsSimulation, type SensorTouch } from "./physics-simulation.js";

const SEED = "fedcba9876543210";

function sensorTrack(type: "finish-line" | "elimination-zone", id: string): TrackConfigV1 {
  const segment = createTrackSegment(type, id);
  segment.position = { x: 0, y: 0.02, z: 0 };
  return TrackConfigV1Schema.parse({
    version: 1,
    environment: "stadium",
    segments: [segment],
    obstacles: [],
    models: [],
  });
}

async function collectTouches(track: TrackConfigV1, ticks: number, marbleCount = 3) {
  const physics = await createPhysicsSimulation({ seed: SEED, marbleCount, track });
  const touches: SensorTouch[] = [];
  try {
    for (let tick = 0; tick < ticks; tick += 1) {
      physics.step(1 / 60);
      touches.push(...physics.drainSensorTouches());
    }
  } finally {
    physics.dispose();
  }
  return touches;
}

describe("sensor collisions", () => {
  it("reports a finish-line overlap for every falling marble", async () => {
    const touches = await collectTouches(sensorTrack("finish-line", "finish-a"), 300);
    const finishes = touches.filter((touch) => touch.kind === "finish");
    expect(finishes.length).toBeGreaterThanOrEqual(3);
    expect(finishes.every((touch) => touch.elementId === "finish-a")).toBe(true);
    // Marbles bounce on the arena floor and can re-enter the thin sensor; the
    // race engine dedupes per marble. Physics must still report every marble.
    expect(new Set(finishes.map((touch) => touch.marbleIndex))).toEqual(new Set([0, 1, 2]));
  });

  it("reports an elimination-zone overlap with the cylinder element id", async () => {
    const touches = await collectTouches(sensorTrack("elimination-zone", "hole-a"), 300);
    const eliminations = touches.filter((touch) => touch.kind === "elimination");
    expect(eliminations.length).toBeGreaterThanOrEqual(3);
    expect(eliminations.every((touch) => touch.elementId === "hole-a")).toBe(true);
    expect(new Set(eliminations.map((touch) => touch.marbleIndex))).toEqual(new Set([0, 1, 2]));
  });

  it("clears the queue when drained and reports nothing without sensors", async () => {
    const physics = await createPhysicsSimulation({ seed: SEED, marbleCount: 2 });
    try {
      for (let tick = 0; tick < 120; tick += 1) {
        physics.step(1 / 60);
      }
      expect(physics.drainSensorTouches()).toEqual([]);
      expect(physics.drainSensorTouches()).toEqual([]);
    } finally {
      physics.dispose();
    }
  });
});

describe("marble control", () => {
  it("freezes a disabled marble and re-enables it cleanly", async () => {
    const physics = await createPhysicsSimulation({ seed: SEED, marbleCount: 2 });
    try {
      for (let tick = 0; tick < 120; tick += 1) {
        physics.step(1 / 60);
      }
      physics.setMarbleEnabled(0, false);
      const frozen = physics.marbleStates()[0]!;
      expect(frozen.enabled).toBe(false);
      expect(frozen.speed).toBe(0);

      for (let tick = 0; tick < 60; tick += 1) {
        physics.step(1 / 60);
      }
      const after = physics.marbleStates()[0]!;
      expect(after.position).toEqual(frozen.position);
      expect(after.rotation).toEqual(frozen.rotation);
      expect(physics.isMarbleEnabled(1)).toBe(true);

      physics.setMarbleEnabled(0, true);
      expect(physics.isMarbleEnabled(0)).toBe(true);
      physics.step(1 / 60);
      expect(physics.marbleStates()[0]!.enabled).toBe(true);
    } finally {
      physics.dispose();
    }
  });

  it("rejects marble indices outside the roster", async () => {
    const physics = await createPhysicsSimulation({ seed: SEED, marbleCount: 2 });
    try {
      expect(() => physics.setMarbleEnabled(2, false)).toThrow(/does not exist/);
      expect(() => physics.isMarbleEnabled(-1)).toThrow(/does not exist/);
      expect(physics.marbleStates()).toHaveLength(2);
    } finally {
      physics.dispose();
    }
  });
});

describe("bridge collision geometry", () => {
  it("adds two physical rails alongside the deck", () => {
    const segment = createTrackSegment("bridge", "bridge-1");
    const build = buildTrackSegment(segment);
    const rails = build.colliders.filter(
      (collider) => "halfExtents" in collider && collider.halfExtents.y < 0.1,
    );
    expect(rails).toHaveLength(2);
    for (const rail of rails) {
      expect(rail.sensor).not.toBe(true);
      if ("halfExtents" in rail) {
        expect(rail.halfExtents.x).toBeCloseTo(3.5, 6);
        expect(rail.halfExtents.y).toBeCloseTo(0.07, 6);
        expect(rail.halfExtents.z).toBeCloseTo(0.07, 6);
      }
    }
    const deck = build.colliders.find(
      (collider) => "halfExtents" in collider && collider.halfExtents.y > 0.1,
    );
    expect(deck).toBeDefined();
  });

  it("keeps a marble that lands on the deck from falling through", async () => {
    const segment = createTrackSegment("bridge", "bridge-2");
    segment.position = { x: 0, y: 0, z: 0 };
    const track = TrackConfigV1Schema.parse({
      version: 1,
      environment: "stadium",
      segments: [segment],
      obstacles: [],
      models: [],
    });
    const physics = await createPhysicsSimulation({ seed: SEED, marbleCount: 2, track });
    try {
      for (let tick = 0; tick < 240; tick += 1) {
        physics.step(1 / 60);
      }
      for (const marble of physics.marbleStates()) {
        // Deck top is y = 1.6; a marble resting on it centers above 1.79.
        expect(marble.position.y).toBeGreaterThan(1.7);
        expect(marble.position.y).toBeLessThan(2.2);
      }
    } finally {
      physics.dispose();
    }
  });
});
