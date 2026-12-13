import { describe, expect, it } from "vitest";
import {
  TrackConfigV1Schema,
  MARBLE_RADIUS_M,
  type TrackConfigV1,
} from "@marble-studio/shared-types";
import {
  OBSTACLE_REGISTRY,
  createObstacleInstance,
  type ObstacleDefinition,
  type ObstacleRegistry,
} from "@marble-studio/obstacle-library";
import { createTransforms } from "@marble-studio/simulation-core";
import { z } from "zod";
import { createPhysicsSimulation } from "./physics-simulation.js";

const SEED = "0123456789abcdef";
const TICKS = 120;

/**
 * A fixed platform suspended over the spawn point. The marble falls 2.65 m
 * before touching it, so the collision cannot be missed by timing.
 */
function deflectorDefinition(): ObstacleDefinition {
  const parameters = z.object({}).strict() as unknown as ObstacleDefinition["parameters"];
  return {
    key: "test-deflector",
    name: "Test Deflector",
    category: "STATIC",
    colliderType: "STATIC_CUBOID",
    difficulty: 1,
    defaultElevation: 0,
    description: "Test-only platform that intercepts a falling marble.",
    parameters,
    defaults: {},
    fields: [],
    kinematic: false,
    parts: () => [
      {
        id: "plate",
        collider: {
          shape: "cuboid",
          offset: { x: 0, y: 0, z: 0 },
          halfExtents: { x: 1.5, y: 0.4, z: 1.5 },
          restitution: 1.4,
        },
        visual: {
          shape: "box",
          size: { x: 3, y: 0.8, z: 3 },
          offset: { x: 0, y: 0, z: 0 },
          colorRole: "accent",
        },
      },
    ],
    motion: () => ({
      offset: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    }),
  };
}

function emptyTrack(): TrackConfigV1 {
  return TrackConfigV1Schema.parse({
    version: 1,
    environment: "stadium",
    segments: [],
    obstacles: [],
    models: [],
  });
}

async function dropOne(
  track: TrackConfigV1,
  registry: ObstacleRegistry,
): Promise<{ position: [number, number, number]; obstacleCount: number }> {
  const physics = await createPhysicsSimulation({
    seed: SEED,
    marbleCount: 1,
    track,
    obstacleRegistry: registry,
  });
  try {
    for (let tick = 0; tick < TICKS; tick += 1) {
      physics.step(1 / 60);
    }
    const transforms = createTransforms(1);
    physics.writeTransforms(transforms);
    return {
      position: [transforms[0]!, transforms[1]!, transforms[2]!],
      obstacleCount: physics.obstacleCount,
    };
  } finally {
    physics.dispose();
  }
}

describe("obstacle interaction", () => {
  it("changes a marble trajectory when a static obstacle sits in its fall path", async () => {
    const registry = new Map(OBSTACLE_REGISTRY);
    const definition = deflectorDefinition();
    registry.set(definition.key, definition);

    const free = await dropOne(emptyTrack(), registry);
    const blockedTrack = emptyTrack();
    blockedTrack.obstacles = [
      createObstacleInstance(definition.key, "deflector-1", { x: 0, y: 4, z: 0 }, registry),
    ];
    const blocked = await dropOne(blockedTrack, registry);

    expect(free.obstacleCount).toBe(0);
    expect(blocked.obstacleCount).toBe(1);
    const distance = Math.hypot(
      blocked.position[0] - free.position[0],
      blocked.position[1] - free.position[1],
      blocked.position[2] - free.position[2],
    );
    // Falling for TICKS from the spawn plane puts the free marble near the
    // pedestal; the deflector holds the blocked marble roughly 3.5 m higher.
    expect(distance).toBeGreaterThan(1);
    expect(blocked.position[1]).toBeGreaterThan(free.position[1] + MARBLE_RADIUS_M);
  });

  it("keeps the deflected trajectory deterministic across runs", async () => {
    const registry = new Map(OBSTACLE_REGISTRY);
    const definition = deflectorDefinition();
    registry.set(definition.key, definition);
    const track = emptyTrack();
    track.obstacles = [
      createObstacleInstance(definition.key, "deflector-1", { x: 0, y: 4, z: 0 }, registry),
    ];

    const [first, second] = await Promise.all([dropOne(track, registry), dropOne(track, registry)]);
    expect(second.position).toEqual(first.position);
  });
});
