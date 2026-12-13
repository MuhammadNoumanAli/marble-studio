import { describe, expect, it } from "vitest";
import type { ObstacleDefinition } from "./types.js";
import {
  OBSTACLE_DEFINITIONS,
  OBSTACLE_REGISTRY,
  buildObstaclePlan,
  createObstacleInstance,
  obstacleMotion,
  validateObstacleInstance,
  validateTrackObstacles,
} from "./registry.js";
import { TrackConfigV1Schema } from "@marble-studio/shared-types";
import { z } from "zod";

describe("obstacle registry", () => {
  it("exposes the thirteen built-in definitions with unique keys", () => {
    expect(OBSTACLE_DEFINITIONS).toHaveLength(13);
    const keys = OBSTACLE_DEFINITIONS.map((definition) => definition.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(
      expect.arrayContaining([
        "rotating-hammer",
        "spinning-wheel",
        "rotating-arm",
        "rotating-cylinder",
        "moving-platform",
        "moving-wall",
        "moving-gate",
        "falling-platform",
        "swinging-obstacle",
        "bouncing-pad",
        "funnel",
        "narrow-bridge",
        "elimination-hole",
      ]),
    );
  });

  it("parses every default parameter set and builds finite parts", () => {
    for (const definition of OBSTACLE_DEFINITIONS) {
      const parsed = definition.parameters.parse(definition.defaults);
      expect(parsed).toEqual(definition.defaults);
      const parts = definition.parts(parsed);
      expect(parts.length).toBeGreaterThan(0);
      for (const part of parts) {
        const { collider } = part;
        expect(Number.isFinite(part.visual.offset.x)).toBe(true);
        expect(Number.isFinite(collider.offset.y)).toBe(true);
        if (collider.shape === "trimesh") {
          expect(collider.vertices.length % 3).toBe(0);
          expect(collider.indices.length % 3).toBe(0);
          const vertexCount = collider.vertices.length / 3;
          for (const index of collider.indices) {
            expect(index).toBeGreaterThanOrEqual(0);
            expect(index).toBeLessThan(vertexCount);
          }
        }
      }
      const motion = definition.motion(1.234, parsed);
      expect(Number.isFinite(motion.offset.x)).toBe(true);
      expect(Number.isFinite(motion.rotation.w)).toBe(true);
      expect(definition.fields.map((field) => field.key).sort()).toEqual(
        Object.keys(definition.defaults).sort(),
      );
    }
  });

  it("produces deterministic motion for the same simulation time", () => {
    for (const definition of OBSTACLE_DEFINITIONS) {
      const params = definition.parameters.parse(definition.defaults);
      expect(definition.motion(2.5, params)).toEqual(definition.motion(2.5, params));
    }
    const hammer = OBSTACLE_REGISTRY.get("rotating-hammer")!;
    expect(hammer.motion(0.5, hammer.defaults)).not.toEqual(hammer.motion(0.9, hammer.defaults));
  });

  it("marks only the elimination hole as a trigger sensor", () => {
    for (const definition of OBSTACLE_DEFINITIONS) {
      const parts = definition.parts(definition.parameters.parse(definition.defaults));
      const sensors = parts.filter((part) => part.collider.sensor === true);
      if (definition.key === "elimination-hole") {
        expect(definition.trigger).toBe(true);
        expect(sensors).toHaveLength(1);
      } else {
        expect(definition.trigger).toBeUndefined();
      }
    }
  });

  it("reports unknown keys and malformed parameters with actionable paths", () => {
    const invalid = {
      id: "obstacle-1",
      key: "not-a-real-obstacle",
      position: { x: 0, y: 0, z: 0 },
      rotationYawDegrees: 0,
      parameters: {},
    };
    const errors = validateObstacleInstance(invalid);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain("Unknown obstacle");
    expect(errors[0]?.message).toContain("rotating-hammer");

    const badParameters = createObstacleInstance("rotating-hammer", "obstacle-2");
    badParameters.parameters.speed = 500;
    const parameterErrors = validateObstacleInstance(badParameters);
    expect(parameterErrors).toHaveLength(1);
    expect(parameterErrors[0]?.path).toBe("obstacle-2.parameters.speed");

    badParameters.parameters.speed = 1;
    badParameters.parameters.typo = 1;
    const extraErrors = validateObstacleInstance(badParameters);
    expect(extraErrors[0]?.message).toMatch(/unrecognized|expected/i);
  });

  it("validates a track config against the registry", () => {
    const config = TrackConfigV1Schema.parse({
      version: 1,
      environment: "stadium",
      segments: [],
      obstacles: [
        createObstacleInstance("moving-platform", "obstacle-1", { x: 0, y: 0, z: 0 }),
        createObstacleInstance("funnel", "obstacle-2", { x: 4, y: 0, z: 0 }),
      ],
    });
    expect(validateTrackObstacles(config).valid).toBe(true);

    const broken = structuredClone(config);
    broken.obstacles[1]!.key = "unknown-key";
    const result = validateTrackObstacles(broken);
    expect(result.valid).toBe(false);
    expect(result.errors[0]?.path).toBe("obstacle-2.key");
  });

  it("accepts a new definition without changing the resolver", () => {
    // A test-only definition proves the physics/preview loops consume the
    // registry generically; no loop switch or hard-coded key is involved.
    const schema = z
      .object({ speed: z.number().finite().min(0).max(10) })
      .strict() as unknown as ObstacleDefinition["parameters"];
    const custom: ObstacleDefinition = {
      key: "test-spinner",
      name: "Test Spinner",
      category: "ROTATING",
      colliderType: "KINEMATIC_CUBOID",
      difficulty: 1,
      defaultElevation: 0,
      description: "Test-only definition.",
      parameters: schema,
      defaults: { speed: 2 },
      fields: [{ key: "speed", label: "Speed", min: 0, max: 10, step: 0.1 }],
      kinematic: true,
      parts: () => [
        {
          id: "blade",
          collider: {
            shape: "cuboid",
            offset: { x: 1, y: 0.2, z: 0 },
            halfExtents: { x: 1, y: 0.2, z: 0.1 },
          },
          visual: {
            shape: "box",
            size: { x: 2, y: 0.4, z: 0.2 },
            offset: { x: 1, y: 0.2, z: 0 },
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
    const instance = createObstacleInstance("test-spinner", "custom-1", undefined, registry);
    const plan = buildObstaclePlan(instance, registry);
    expect(plan.definition.key).toBe("test-spinner");
    expect(plan.parts).toHaveLength(1);
    expect(obstacleMotion(plan, 1)).toEqual(obstacleMotion(plan, 1));
  });
});
