import { describe, expect, it } from "vitest";
import {
  TrackConfigV1Schema,
  createTrackSegment,
  type TrackConfigV1,
  type TrackSegmentType,
} from "@marble-studio/shared-types";
import { OBSTACLE_REGISTRY, createObstacleInstance } from "@marble-studio/obstacle-library";
import { createTransforms } from "@marble-studio/simulation-core";
import type { ObstacleDefinition } from "@marble-studio/obstacle-library";
import { z } from "zod";
import { createPhysicsSimulation } from "./physics-simulation.js";

const SEED = "0123456789abcdef";

const SEGMENT_LAYOUT: Array<{
  type: TrackSegmentType;
  id: string;
  position: { x: number; y: number; z: number };
  yaw: number;
}> = [
  { type: "straight", id: "seg-straight", position: { x: -9, y: 0.15, z: -9 }, yaw: 0 },
  { type: "curve", id: "seg-curve", position: { x: 4, y: 0.15, z: -10 }, yaw: 0 },
  { type: "spiral", id: "seg-spiral", position: { x: -10, y: 0.1, z: 4 }, yaw: 0 },
  { type: "funnel", id: "seg-funnel", position: { x: -5, y: 0.05, z: 0 }, yaw: 0 },
  { type: "slope", id: "seg-slope", position: { x: 7, y: 0.1, z: 9 }, yaw: 90 },
  { type: "loop", id: "seg-loop", position: { x: 9, y: 0, z: 0 }, yaw: 0 },
  { type: "bridge", id: "seg-bridge", position: { x: 4, y: 0, z: 5 }, yaw: 0 },
  { type: "start-gate", id: "seg-start", position: { x: 0, y: 0.5, z: 11 }, yaw: 0 },
  { type: "finish-line", id: "seg-finish", position: { x: -9, y: 0.02, z: 9 }, yaw: 0 },
  { type: "elimination-zone", id: "seg-elimination", position: { x: 0, y: 0.02, z: -11 }, yaw: 0 },
];

export function buildPhase4TestTrack(): TrackConfigV1 {
  const segments = SEGMENT_LAYOUT.map((entry) => {
    const segment = createTrackSegment(entry.type, entry.id);
    segment.position = entry.position;
    segment.rotationYawDegrees = entry.yaw;
    return segment;
  });

  return TrackConfigV1Schema.parse({
    version: 1,
    environment: "stadium",
    segments,
    obstacles: [
      createObstacleInstance("rotating-hammer", "obs-hammer", { x: 8, y: 1.1, z: 8 }),
      createObstacleInstance("moving-platform", "obs-platform", { x: -8, y: 0, z: 10 }),
      createObstacleInstance("spinning-wheel", "obs-wheel", { x: 10, y: 3, z: -8 }),
      createObstacleInstance("swinging-obstacle", "obs-swing", { x: -10, y: 2.6, z: -6 }),
      createObstacleInstance("falling-platform", "obs-fall", { x: 0, y: 0.8, z: 3 }),
      createObstacleInstance("bouncing-pad", "obs-pad", { x: 0, y: 0, z: -7 }),
    ],
    models: [],
  });
}

async function runTrack(
  ticks: number,
  marbleCount = 20,
  registry = OBSTACLE_REGISTRY,
  track = buildPhase4TestTrack(),
) {
  const physics = await createPhysicsSimulation({
    seed: SEED,
    marbleCount,
    track,
    obstacleRegistry: registry,
  });
  try {
    for (let index = 0; index < ticks; index += 1) {
      physics.step(1 / 60);
    }
    const transforms = createTransforms(marbleCount);
    physics.writeTransforms(transforms);
    return {
      transforms,
      obstacles: physics.obstacleTransforms(),
      seconds: physics.simulationSeconds,
      bodyCount: physics.bodyCount,
      obstacleCount: physics.obstacleCount,
    };
  } finally {
    physics.dispose();
  }
}

describe("track physics", () => {
  it("builds every phase 4 segment and obstacle type without falling through", async () => {
    const result = await runTrack(900, 24);
    expect(result.obstacleCount).toBe(6);
    expect(result.seconds).toBeCloseTo(15, 5);

    for (let index = 0; index < 24; index += 1) {
      const offset = index * 7;
      const x = result.transforms[offset]!;
      const y = result.transforms[offset + 1]!;
      const z = result.transforms[offset + 2]!;
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
      expect(Number.isFinite(z)).toBe(true);
      // The environment floor top is y = 0; a marble center below -0.5 means it
      // tunnelled through the floor or a segment.
      expect(y).toBeGreaterThan(-0.5);
      expect(Math.abs(x)).toBeLessThan(14.3);
      expect(Math.abs(z)).toBeLessThan(14.3);
    }
  });

  it("produces identical marble and obstacle transforms across runs", async () => {
    const [first, second] = await Promise.all([runTrack(600), runTrack(600)]);
    expect(second.transforms).toEqual(first.transforms);
    expect(second.obstacles).toEqual(first.obstacles);
  });

  it("moves kinematic obstacles from simulation time, not wall clock", async () => {
    const result = await runTrack(600);
    const hammer = result.obstacles.find((entry) => entry.id === "obs-hammer");
    expect(hammer).toBeDefined();
    // 10 s at 1.2 rad/s is 12 rad; a quaternion stores the half angle, so
    // y = sin(6) and w = cos(6). Wall-clock drift would miss this exactly.
    expect(hammer!.rotation.y).toBeCloseTo(Math.sin(6), 2);
    expect(hammer!.rotation.w).toBeCloseTo(Math.cos(6), 2);
  });

  it("rejects unknown obstacle keys with an actionable error", async () => {
    const track = buildPhase4TestTrack();
    track.obstacles[0]!.key = "unknown-obstacle";
    await expect(createPhysicsSimulation({ seed: SEED, marbleCount: 4, track })).rejects.toThrow(
      /Unknown obstacle definition "unknown-obstacle"/,
    );
  });

  it("consumes a new definition through the registry without loop changes", async () => {
    const schema = z
      .object({ speed: z.number().finite().min(0).max(10) })
      .strict() as unknown as ObstacleDefinition["parameters"];
    const custom: ObstacleDefinition = {
      key: "test-spinner",
      name: "Test Spinner",
      category: "ROTATING",
      colliderType: "KINEMATIC_CUBOID",
      difficulty: 1,
      defaultElevation: 1.5,
      description: "Test-only obstacle.",
      parameters: schema,
      defaults: { speed: 2 },
      fields: [{ key: "speed", label: "Speed", min: 0, max: 10, step: 0.1 }],
      kinematic: true,
      parts: () => [
        {
          id: "blade",
          collider: {
            shape: "cuboid",
            offset: { x: 1, y: 0, z: 0 },
            halfExtents: { x: 1, y: 0.2, z: 0.1 },
          },
          visual: {
            shape: "box",
            size: { x: 2, y: 0.4, z: 0.2 },
            offset: { x: 1, y: 0, z: 0 },
            colorRole: "accent",
          },
        },
      ],
      motion: (time, params) => ({
        offset: { x: 0, y: 0, z: 0 },
        rotation: {
          x: 0,
          y: Math.sin(time * (params.speed ?? 1)),
          z: 0,
          w: Math.cos(time * (params.speed ?? 1)),
        },
      }),
    };

    const registry = new Map(OBSTACLE_REGISTRY);
    registry.set(custom.key, custom);
    const track = TrackConfigV1Schema.parse({
      version: 1,
      environment: "futuristic-arena",
      segments: [],
      obstacles: [createObstacleInstance("test-spinner", "custom-1", undefined, registry)],
      models: [],
    });

    const result = await runTrack(240, 8, registry, track);
    expect(result.obstacleCount).toBe(1);
    expect(result.obstacles[0]?.key).toBe("test-spinner");
    expect(result.obstacles[0]?.rotation.w).not.toBe(1);
    for (let index = 0; index < 8; index += 1) {
      expect(Number.isFinite(result.transforms[index * 7 + 1]!)).toBe(true);
    }
  });
});
