export interface BuiltInObstacle {
  key: string;
  name: string;
  category: string;
  colliderType: string;
  difficulty: number;
  defaultConfig: Record<string, number | string | boolean>;
}

/**
 * Metadata for the obstacle library. Phase 4 adds parameter schemas, collider
 * descriptors, motion functions and visual descriptors. Phase 1 seeds metadata
 * only so the registry endpoint and track builder have stable keys.
 */
export const BUILT_IN_OBSTACLES: BuiltInObstacle[] = [
  {
    key: "rotating-hammer",
    name: "Rotating Hammer",
    category: "ROTATING",
    colliderType: "KINEMATIC_CUBOID",
    difficulty: 3,
    defaultConfig: { speed: 1.2, armLength: 2.5, headSize: 0.8 },
  },
  {
    key: "spinning-wheel",
    name: "Spinning Wheel",
    category: "ROTATING",
    colliderType: "KINEMATIC_CYLINDER",
    difficulty: 2,
    defaultConfig: { speed: 2, radius: 3, thickness: 0.4 },
  },
  {
    key: "rotating-arm",
    name: "Rotating Arm",
    category: "ROTATING",
    colliderType: "KINEMATIC_CUBOID",
    difficulty: 2,
    defaultConfig: { speed: 1.5, length: 4, height: 0.5 },
  },
  {
    key: "rotating-cylinder",
    name: "Rotating Cylinder",
    category: "ROTATING",
    colliderType: "KINEMATIC_CYLINDER",
    difficulty: 2,
    defaultConfig: { speed: 1, radius: 1.2, height: 4 },
  },
  {
    key: "moving-platform",
    name: "Moving Platform",
    category: "MOVING",
    colliderType: "KINEMATIC_CUBOID",
    difficulty: 1,
    defaultConfig: { travel: 3, speed: 0.8, phase: 0 },
  },
  {
    key: "moving-wall",
    name: "Moving Wall",
    category: "MOVING",
    colliderType: "KINEMATIC_CUBOID",
    difficulty: 2,
    defaultConfig: { travel: 4, speed: 1.1, phase: 0.25 },
  },
  {
    key: "moving-gate",
    name: "Moving Gate",
    category: "MOVING",
    colliderType: "KINEMATIC_CUBOID",
    difficulty: 3,
    defaultConfig: { travel: 2.5, speed: 1.4, phase: 0.5 },
  },
  {
    key: "falling-platform",
    name: "Falling Platform",
    category: "HAZARD",
    colliderType: "KINEMATIC_CUBOID",
    difficulty: 4,
    defaultConfig: { delaySeconds: 0.6, respawnSeconds: 3 },
  },
  {
    key: "swinging-obstacle",
    name: "Swinging Obstacle",
    category: "MOVING",
    colliderType: "KINEMATIC_CUBOID",
    difficulty: 3,
    defaultConfig: { amplitudeDegrees: 45, periodSeconds: 2.4 },
  },
  {
    key: "bouncing-pad",
    name: "Bouncing Pad",
    category: "STATIC",
    colliderType: "STATIC_CUBOID",
    difficulty: 1,
    defaultConfig: { restitution: 1.4, width: 2, depth: 2 },
  },
  {
    key: "funnel",
    name: "Funnel",
    category: "STATIC",
    colliderType: "STATIC_TRIMESH",
    difficulty: 2,
    defaultConfig: { topRadius: 3, bottomRadius: 0.8, height: 2.5 },
  },
  {
    key: "narrow-bridge",
    name: "Narrow Bridge",
    category: "STATIC",
    colliderType: "STATIC_CUBOID",
    difficulty: 3,
    defaultConfig: { width: 0.8, length: 8, thickness: 0.3 },
  },
  {
    key: "elimination-hole",
    name: "Elimination Hole",
    category: "HAZARD",
    colliderType: "TRIGGER_CYLINDER",
    difficulty: 2,
    defaultConfig: { radius: 1.2, depth: 2 },
  },
];
