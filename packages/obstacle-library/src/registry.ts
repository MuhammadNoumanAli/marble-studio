import {
  buildFunnelGeometry,
  quatFromAxisAngle,
  yawToQuat,
  type Quat,
  type TrackConfigV1,
  type TrackObstacleInstance,
  type Vec3,
} from "@marble-studio/shared-types";
import { z, type ZodType } from "zod";
import type {
  ObstacleDefinition,
  ObstacleMotionState,
  ObstacleParameters,
  ObstaclePart,
  ObstaclePlan,
  ObstacleRegistry,
  ObstacleValidationError,
  ObstacleVisual,
  TrackObstacleValidation,
} from "./types.js";

const ZERO: Vec3 = { x: 0, y: 0, z: 0 };
const IDENTITY: Quat = { x: 0, y: 0, z: 0, w: 1 };

const value = (min: number, max: number) => z.number().finite().min(min).max(max);

function field(key: string, label: string, min: number, max: number, step: number, unit?: string) {
  return { key, label, min, max, step, ...(unit ? { unit } : {}) };
}

function still(): ObstacleMotionState {
  return { offset: { ...ZERO }, rotation: { ...IDENTITY } };
}

function spinYaw(timeSeconds: number, radiansPerSecond: number): ObstacleMotionState {
  return {
    offset: { ...ZERO },
    rotation: quatFromAxisAngle({ x: 0, y: 1, z: 0 }, radiansPerSecond * timeSeconds),
  };
}

function spinX(timeSeconds: number, radiansPerSecond: number): ObstacleMotionState {
  return {
    offset: { ...ZERO },
    rotation: quatFromAxisAngle({ x: 1, y: 0, z: 0 }, radiansPerSecond * timeSeconds),
  };
}

function swayZ(
  timeSeconds: number,
  radiansPerSecond: number,
  amplitudeRadians: number,
): ObstacleMotionState {
  const angle = Math.sin(radiansPerSecond * timeSeconds) * amplitudeRadians;
  return {
    offset: { ...ZERO },
    rotation: quatFromAxisAngle({ x: 0, y: 0, z: 1 }, angle),
  };
}

function boxPart(
  id: string,
  size: Vec3,
  offset: Vec3,
  colorRole: "body" | "accent" | "hazard" = "body",
  rotation?: Quat,
): ObstaclePart {
  const visual: ObstacleVisual = {
    shape: "box",
    size,
    offset,
    colorRole,
    ...(rotation ? { rotation } : {}),
  };
  return {
    id,
    collider: {
      shape: "cuboid",
      offset,
      halfExtents: { x: size.x / 2, y: size.y / 2, z: size.z / 2 },
      ...(rotation ? { rotation } : {}),
    },
    visual,
  };
}

function cylinderPart(
  id: string,
  radius: number,
  height: number,
  offset: Vec3,
  colorRole: "body" | "accent" | "hazard" = "body",
  rotation?: Quat,
): ObstaclePart {
  const visual: ObstacleVisual = {
    shape: "cylinder",
    radius,
    height,
    offset,
    colorRole,
    ...(rotation ? { rotation } : {}),
  };
  return {
    id,
    collider: {
      shape: "cylinder",
      radius,
      halfHeight: height / 2,
      offset,
      ...(rotation ? { rotation } : {}),
    },
    visual,
  };
}

function asParameters(schema: z.ZodObject<z.ZodRawShape>): ZodType<ObstacleParameters> {
  return schema.strict() as unknown as ZodType<ObstacleParameters>;
}

const rotatingHammerParameters = asParameters(
  z.object({
    speed: value(0.1, 5),
    armLength: value(1, 6),
    headSize: value(0.2, 2),
  }),
);

const spinningWheelParameters = asParameters(
  z.object({
    speed: value(0.2, 8),
    radius: value(1, 6),
    thickness: value(0.1, 2),
  }),
);

const rotatingArmParameters = asParameters(
  z.object({
    speed: value(0.1, 5),
    length: value(1, 10),
    height: value(0.2, 2),
  }),
);

const rotatingCylinderParameters = asParameters(
  z.object({
    speed: value(0.1, 8),
    radius: value(0.3, 4),
    height: value(0.5, 10),
  }),
);

const movingPlatformParameters = asParameters(
  z.object({
    travel: value(0.5, 8),
    speed: value(0.1, 3),
    phase: value(0, 1),
  }),
);

const movingWallParameters = asParameters(
  z.object({
    travel: value(0.5, 10),
    speed: value(0.1, 3),
    phase: value(0, 1),
  }),
);

const movingGateParameters = asParameters(
  z.object({
    travel: value(0.5, 8),
    speed: value(0.1, 3),
    phase: value(0, 1),
  }),
);

const fallingPlatformParameters = asParameters(
  z.object({
    delaySeconds: value(0.1, 5),
    respawnSeconds: value(1, 15),
  }),
);

const swingingObstacleParameters = asParameters(
  z.object({
    amplitudeDegrees: value(5, 85),
    periodSeconds: value(0.5, 10),
  }),
);

const bouncingPadParameters = asParameters(
  z.object({
    restitution: value(0.5, 2.5),
    width: value(0.5, 8),
    depth: value(0.5, 8),
  }),
);

const funnelParameters = asParameters(
  z.object({
    topRadius: value(1, 8),
    bottomRadius: value(0.3, 8),
    height: value(0.5, 8),
  }),
);

const narrowBridgeParameters = asParameters(
  z.object({
    width: value(0.3, 4),
    length: value(2, 20),
    thickness: value(0.1, 1),
  }),
);

const eliminationHoleParameters = asParameters(
  z.object({
    radius: value(0.5, 5),
    depth: value(0.2, 4),
  }),
);

function funnelParts(params: ObstacleParameters): ObstaclePart[] {
  const topRadius = params.topRadius ?? 3;
  const bottomRadius = Math.min(params.bottomRadius ?? 0.8, topRadius - 0.2);
  const height = params.height ?? 2.5;
  const geometry = buildFunnelGeometry(topRadius, bottomRadius, height, 0.18);
  return [
    {
      id: "funnel",
      collider: {
        shape: "trimesh",
        offset: { ...ZERO },
        vertices: geometry.geometry.positions,
        indices: geometry.geometry.indices,
      },
      visual: {
        shape: "mesh",
        offset: { ...ZERO },
        geometry: geometry.geometry,
        colorRole: "body",
      },
    },
  ];
}

export const OBSTACLE_DEFINITIONS: readonly ObstacleDefinition[] = [
  {
    key: "rotating-hammer",
    name: "Rotating Hammer",
    category: "ROTATING",
    colliderType: "KINEMATIC_CUBOID",
    difficulty: 3,
    defaultElevation: 1.1,
    description: "A long arm with a heavy head that sweeps around its pivot.",
    parameters: rotatingHammerParameters,
    defaults: { speed: 1.2, armLength: 2.5, headSize: 0.8 },
    fields: [
      field("speed", "Speed", 0.1, 5, 0.1, "rad/s"),
      field("armLength", "Arm length", 1, 6, 0.1, "m"),
      field("headSize", "Head size", 0.2, 2, 0.05, "m"),
    ],
    kinematic: true,
    parts: (params) => {
      const armLength = params.armLength ?? 2.5;
      const headSize = params.headSize ?? 0.8;
      return [
        boxPart(
          "arm",
          { x: armLength, y: 0.18, z: 0.18 },
          { x: armLength / 2, y: 0, z: 0 },
          "accent",
        ),
        boxPart(
          "head",
          { x: headSize, y: headSize, z: headSize },
          { x: armLength, y: 0, z: 0 },
          "hazard",
        ),
      ];
    },
    motion: (time, params) => spinYaw(time, params.speed ?? 1.2),
  },
  {
    key: "spinning-wheel",
    name: "Spinning Wheel",
    category: "ROTATING",
    colliderType: "KINEMATIC_CYLINDER",
    difficulty: 2,
    defaultElevation: 3,
    description: "A vertical disc that spins around its horizontal axle.",
    parameters: spinningWheelParameters,
    defaults: { speed: 2, radius: 3, thickness: 0.4 },
    fields: [
      field("speed", "Speed", 0.2, 8, 0.1, "rad/s"),
      field("radius", "Radius", 1, 6, 0.1, "m"),
      field("thickness", "Thickness", 0.1, 2, 0.05, "m"),
    ],
    kinematic: true,
    parts: (params) => [
      cylinderPart(
        "wheel",
        params.radius ?? 3,
        params.thickness ?? 0.4,
        { ...ZERO },
        "accent",
        quatFromAxisAngle({ x: 0, y: 0, z: 1 }, Math.PI / 2),
      ),
    ],
    motion: (time, params) => spinX(time, params.speed ?? 2),
  },
  {
    key: "rotating-arm",
    name: "Rotating Arm",
    category: "ROTATING",
    colliderType: "KINEMATIC_CUBOID",
    difficulty: 2,
    defaultElevation: 1.2,
    description: "A flat bar that rotates horizontally across the lane.",
    parameters: rotatingArmParameters,
    defaults: { speed: 1.5, length: 4, height: 0.5 },
    fields: [
      field("speed", "Speed", 0.1, 5, 0.1, "rad/s"),
      field("length", "Length", 1, 10, 0.25, "m"),
      field("height", "Bar height", 0.2, 2, 0.05, "m"),
    ],
    kinematic: true,
    parts: (params) => {
      const length = params.length ?? 4;
      const height = params.height ?? 0.5;
      return [
        boxPart("bar", { x: length, y: height, z: 0.4 }, { x: length / 2, y: 0, z: 0 }, "accent"),
      ];
    },
    motion: (time, params) => spinYaw(time, params.speed ?? 1.5),
  },
  {
    key: "rotating-cylinder",
    name: "Rotating Cylinder",
    category: "ROTATING",
    colliderType: "KINEMATIC_CYLINDER",
    difficulty: 2,
    defaultElevation: 0,
    description: "A tall drum that turns in place and deflects marbles.",
    parameters: rotatingCylinderParameters,
    defaults: { speed: 1, radius: 1.2, height: 4 },
    fields: [
      field("speed", "Speed", 0.1, 8, 0.1, "rad/s"),
      field("radius", "Radius", 0.3, 4, 0.1, "m"),
      field("height", "Height", 0.5, 10, 0.1, "m"),
    ],
    kinematic: true,
    parts: (params) => {
      const height = params.height ?? 4;
      return [
        cylinderPart("drum", params.radius ?? 1.2, height, { x: 0, y: height / 2, z: 0 }, "accent"),
      ];
    },
    motion: (time, params) => spinYaw(time, params.speed ?? 1),
  },
  {
    key: "moving-platform",
    name: "Moving Platform",
    category: "MOVING",
    colliderType: "KINEMATIC_CUBOID",
    difficulty: 1,
    defaultElevation: 0,
    description: "A platform that slides side to side on a fixed travel.",
    parameters: movingPlatformParameters,
    defaults: { travel: 3, speed: 0.8, phase: 0 },
    fields: [
      field("travel", "Travel", 0.5, 8, 0.1, "m"),
      field("speed", "Speed", 0.1, 3, 0.1, "Hz"),
      field("phase", "Phase", 0, 1, 0.05),
    ],
    kinematic: true,
    parts: () => [boxPart("platform", { x: 2, y: 0.3, z: 2 }, { x: 0, y: 0.15, z: 0 }, "body")],
    motion: (time, params) => {
      const travel = params.travel ?? 3;
      const speed = params.speed ?? 0.8;
      const phase = params.phase ?? 0;
      const x = (travel / 2) * Math.sin(Math.PI * 2 * (speed * time + phase));
      return { offset: { x, y: 0, z: 0 }, rotation: { ...IDENTITY } };
    },
  },
  {
    key: "moving-wall",
    name: "Moving Wall",
    category: "MOVING",
    colliderType: "KINEMATIC_CUBOID",
    difficulty: 2,
    defaultElevation: 0,
    description: "A tall barrier that sweeps across the track.",
    parameters: movingWallParameters,
    defaults: { travel: 4, speed: 1.1, phase: 0.25 },
    fields: [
      field("travel", "Travel", 0.5, 10, 0.1, "m"),
      field("speed", "Speed", 0.1, 3, 0.1, "Hz"),
      field("phase", "Phase", 0, 1, 0.05),
    ],
    kinematic: true,
    parts: () => [boxPart("wall", { x: 0.5, y: 2.5, z: 4 }, { x: 0, y: 1.25, z: 0 }, "accent")],
    motion: (time, params) => {
      const travel = params.travel ?? 4;
      const speed = params.speed ?? 1.1;
      const phase = params.phase ?? 0.25;
      const z = (travel / 2) * Math.sin(Math.PI * 2 * (speed * time + phase));
      return { offset: { x: 0, y: 0, z }, rotation: { ...IDENTITY } };
    },
  },
  {
    key: "moving-gate",
    name: "Moving Gate",
    category: "MOVING",
    colliderType: "KINEMATIC_CUBOID",
    difficulty: 3,
    defaultElevation: 0,
    description: "A narrow gate that opens and closes across the lane.",
    parameters: movingGateParameters,
    defaults: { travel: 2.5, speed: 1.4, phase: 0.5 },
    fields: [
      field("travel", "Travel", 0.5, 8, 0.1, "m"),
      field("speed", "Speed", 0.1, 3, 0.1, "Hz"),
      field("phase", "Phase", 0, 1, 0.05),
    ],
    kinematic: true,
    parts: () => [boxPart("gate", { x: 0.5, y: 2.2, z: 0.6 }, { x: 0, y: 1.1, z: 0 }, "hazard")],
    motion: (time, params) => {
      const travel = params.travel ?? 2.5;
      const speed = params.speed ?? 1.4;
      const phase = params.phase ?? 0.5;
      const x = (travel / 2) * Math.sin(Math.PI * 2 * (speed * time + phase));
      return { offset: { x, y: 0, z: 0 }, rotation: { ...IDENTITY } };
    },
  },
  {
    key: "falling-platform",
    name: "Falling Platform",
    category: "HAZARD",
    colliderType: "KINEMATIC_CUBOID",
    difficulty: 4,
    defaultElevation: 0.8,
    description: "Holds briefly, drops away, then resets on a fixed cycle.",
    parameters: fallingPlatformParameters,
    defaults: { delaySeconds: 0.6, respawnSeconds: 3 },
    fields: [
      field("delaySeconds", "Delay", 0.1, 5, 0.1, "s"),
      field("respawnSeconds", "Respawn", 1, 15, 0.5, "s"),
    ],
    kinematic: true,
    parts: () => [boxPart("platform", { x: 2, y: 0.3, z: 2 }, { x: 0, y: 0, z: 0 }, "hazard")],
    motion: (time, params) => {
      const delay = params.delaySeconds ?? 0.6;
      const respawn = params.respawnSeconds ?? 3;
      const cycle = delay + respawn;
      const phase = time % cycle;
      const fall = Math.max(0, phase - delay);
      const y = -0.5 * 9.81 * fall * fall;
      return { offset: { x: 0, y: Math.max(-9, y), z: 0 }, rotation: { ...IDENTITY } };
    },
  },
  {
    key: "swinging-obstacle",
    name: "Swinging Obstacle",
    category: "MOVING",
    colliderType: "KINEMATIC_CUBOID",
    difficulty: 3,
    defaultElevation: 2.6,
    description: "A weighted pendulum that swings across a narrow gap.",
    parameters: swingingObstacleParameters,
    defaults: { amplitudeDegrees: 45, periodSeconds: 2.4 },
    fields: [
      field("amplitudeDegrees", "Amplitude", 5, 85, 1, "°"),
      field("periodSeconds", "Period", 0.5, 10, 0.1, "s"),
    ],
    kinematic: true,
    parts: () => [
      boxPart("rod", { x: 0.14, y: 2.2, z: 0.14 }, { x: 0, y: -1.1, z: 0 }, "accent"),
      boxPart("head", { x: 0.7, y: 0.7, z: 0.7 }, { x: 0, y: -2.2, z: 0 }, "hazard"),
    ],
    motion: (time, params) => {
      const amplitude = params.amplitudeDegrees ?? 45;
      const period = params.periodSeconds ?? 2.4;
      return swayZ(time, (Math.PI * 2) / period, (amplitude * Math.PI) / 180);
    },
  },
  {
    key: "bouncing-pad",
    name: "Bouncing Pad",
    category: "STATIC",
    colliderType: "STATIC_CUBOID",
    difficulty: 1,
    defaultElevation: 0,
    description: "A springy pad that returns more energy than it absorbs.",
    parameters: bouncingPadParameters,
    defaults: { restitution: 1.4, width: 2, depth: 2 },
    fields: [
      field("restitution", "Restitution", 0.5, 2.5, 0.05),
      field("width", "Width", 0.5, 8, 0.1, "m"),
      field("depth", "Depth", 0.5, 8, 0.1, "m"),
    ],
    kinematic: false,
    parts: (params) => {
      const part = boxPart(
        "pad",
        { x: params.width ?? 2, y: 0.25, z: params.depth ?? 2 },
        { x: 0, y: 0.125, z: 0 },
        "hazard",
      );
      if (part.collider.shape === "cuboid") {
        part.collider.restitution = params.restitution ?? 1.4;
      }
      return [part];
    },
    motion: () => still(),
  },
  {
    key: "funnel",
    name: "Funnel",
    category: "STATIC",
    colliderType: "STATIC_TRIMESH",
    difficulty: 2,
    defaultElevation: 0,
    description: "A conical shell that gathers marbles toward its throat.",
    parameters: funnelParameters,
    defaults: { topRadius: 3, bottomRadius: 0.8, height: 2.5 },
    fields: [
      field("topRadius", "Top radius", 1, 8, 0.1, "m"),
      field("bottomRadius", "Bottom radius", 0.3, 8, 0.1, "m"),
      field("height", "Height", 0.5, 8, 0.1, "m"),
    ],
    kinematic: false,
    parts: funnelParts,
    motion: () => still(),
  },
  {
    key: "narrow-bridge",
    name: "Narrow Bridge",
    category: "STATIC",
    colliderType: "STATIC_CUBOID",
    difficulty: 3,
    defaultElevation: 0.2,
    description: "A thin deck with low rails that punishes wide marbles.",
    parameters: narrowBridgeParameters,
    defaults: { width: 0.8, length: 8, thickness: 0.3 },
    fields: [
      field("width", "Width", 0.3, 4, 0.05, "m"),
      field("length", "Length", 2, 20, 0.25, "m"),
      field("thickness", "Thickness", 0.1, 1, 0.05, "m"),
    ],
    kinematic: false,
    parts: (params) => {
      const width = params.width ?? 0.8;
      const length = params.length ?? 8;
      const thickness = params.thickness ?? 0.3;
      return [
        boxPart("deck", { x: width, y: thickness, z: length }, { x: 0, y: 0, z: 0 }, "body"),
        boxPart(
          "rail-left",
          { x: 0.08, y: 0.22, z: length },
          { x: -width / 2 + 0.04, y: 0.22, z: 0 },
          "accent",
        ),
        boxPart(
          "rail-right",
          { x: 0.08, y: 0.22, z: length },
          { x: width / 2 - 0.04, y: 0.22, z: 0 },
          "accent",
        ),
      ];
    },
    motion: () => still(),
  },
  {
    key: "elimination-hole",
    name: "Elimination Hole",
    category: "HAZARD",
    colliderType: "TRIGGER_CYLINDER",
    difficulty: 2,
    defaultElevation: 0,
    description: "A sensor ring that marks where marbles are eliminated.",
    parameters: eliminationHoleParameters,
    defaults: { radius: 1.2, depth: 2 },
    fields: [
      field("radius", "Radius", 0.5, 5, 0.1, "m"),
      field("depth", "Depth", 0.2, 4, 0.1, "m"),
    ],
    kinematic: false,
    trigger: true,
    parts: (params) => {
      const radius = params.radius ?? 1.2;
      const depth = params.depth ?? 2;
      return [
        {
          id: "trigger",
          collider: {
            shape: "cylinder",
            radius,
            halfHeight: depth / 2,
            offset: { x: 0, y: depth / 2, z: 0 },
            sensor: true,
          },
          visual: {
            shape: "torus",
            radius,
            tube: 0.06,
            offset: { x: 0, y: 0.08, z: 0 },
            rotation: quatFromAxisAngle({ x: 1, y: 0, z: 0 }, Math.PI / 2),
            colorRole: "hazard",
          },
        },
      ];
    },
    motion: () => still(),
  },
];

export const OBSTACLE_REGISTRY: ObstacleRegistry = new Map(
  OBSTACLE_DEFINITIONS.map((definition) => [definition.key, definition]),
);

export function listObstacleDefinitions(): readonly ObstacleDefinition[] {
  return OBSTACLE_DEFINITIONS;
}

export function getObstacleDefinition(
  key: string,
  registry: ObstacleRegistry = OBSTACLE_REGISTRY,
): ObstacleDefinition | undefined {
  return registry.get(key);
}

export function obstacleKeys(registry: ObstacleRegistry = OBSTACLE_REGISTRY): string[] {
  return [...registry.keys()];
}

export function createObstacleInstance(
  key: string,
  id: string,
  position?: Vec3,
  registry: ObstacleRegistry = OBSTACLE_REGISTRY,
): TrackObstacleInstance {
  const definition = registry.get(key);
  if (!definition) {
    throw new Error(`Unknown obstacle definition "${key}"`);
  }
  return {
    id,
    key,
    position: position ?? { x: 0, y: definition.defaultElevation, z: 0 },
    rotationYawDegrees: 0,
    parameters: { ...definition.defaults },
  };
}

export function validateObstacleInstance(
  instance: TrackObstacleInstance,
  registry: ObstacleRegistry = OBSTACLE_REGISTRY,
): ObstacleValidationError[] {
  const definition = registry.get(instance.key);
  if (!definition) {
    return [
      {
        path: `${instance.id}.key`,
        message: `Unknown obstacle "${instance.key}". Expected one of: ${obstacleKeys(registry).join(", ")}`,
      },
    ];
  }
  const result = definition.parameters.safeParse(instance.parameters);
  if (result.success) {
    return [];
  }
  return result.error.issues.map((issue) => ({
    path: `${instance.id}.parameters.${issue.path.map(String).join(".") || "(root)"}`,
    message: issue.message,
  }));
}

export function validateTrackObstacles(
  config: TrackConfigV1,
  registry: ObstacleRegistry = OBSTACLE_REGISTRY,
): TrackObstacleValidation {
  const errors: ObstacleValidationError[] = [];
  for (const obstacle of config.obstacles) {
    errors.push(...validateObstacleInstance(obstacle, registry));
  }
  return { valid: errors.length === 0, errors };
}

export function buildObstaclePlan(
  instance: TrackObstacleInstance,
  registry: ObstacleRegistry = OBSTACLE_REGISTRY,
): ObstaclePlan {
  const definition = registry.get(instance.key);
  if (!definition) {
    throw new Error(`Unknown obstacle definition "${instance.key}"`);
  }
  const parsed = definition.parameters.parse(instance.parameters);
  return {
    definition,
    instance,
    params: parsed,
    baseRotation: yawToQuat(instance.rotationYawDegrees),
    parts: definition.parts(parsed),
  };
}

export function obstacleMotion(plan: ObstaclePlan, timeSeconds: number): ObstacleMotionState {
  return plan.definition.motion(timeSeconds, plan.params);
}

export { asParameters, boxPart, cylinderPart, field, still };
