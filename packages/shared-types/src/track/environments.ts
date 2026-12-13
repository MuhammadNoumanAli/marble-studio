import type { ArenaBox, ArenaSpawn } from "../simulation/arena.js";

export const TRACK_ENVIRONMENT_KEYS = [
  "stadium",
  "futuristic-arena",
  "space",
  "lava",
  "industrial",
  "colorful-obstacle-arena",
] as const;

export type TrackEnvironmentKey = (typeof TRACK_ENVIRONMENT_KEYS)[number];

export interface TrackEnvironment {
  key: TrackEnvironmentKey;
  name: string;
  description: string;
  /** Page background behind the fog. */
  background: string;
  fogColor: string;
  fogNear: number;
  fogFar: number;
  floorColor: string;
  wallColor: string;
  accentColor: string;
  surfaceColor: string;
  hazardColor: string;
  /** Floor and walls are shared by the preview renderer and the physics world. */
  floor: ArenaBox;
  walls: ArenaBox[];
  spawn: ArenaSpawn;
  bounds: { width: number; depth: number };
}

const HALF = 14;
const WALL_HEIGHT = 2.6;
const WALL_THICKNESS = 0.6;

function boundedArena(wallColor: string): Pick<
  TrackEnvironment,
  "floor" | "walls" | "spawn" | "bounds"
> {
  const half = HALF + WALL_THICKNESS / 2;
  return {
    floor: {
      center: { x: 0, y: -0.5, z: 0 },
      halfExtents: { x: HALF, y: 0.5, z: HALF },
    },
    walls: [
      {
        center: { x: 0, y: WALL_HEIGHT / 2 - 0.5, z: -half },
        halfExtents: { x: half, y: WALL_HEIGHT / 2, z: WALL_THICKNESS / 2 },
      },
      {
        center: { x: 0, y: WALL_HEIGHT / 2 - 0.5, z: half },
        halfExtents: { x: half, y: WALL_HEIGHT / 2, z: WALL_THICKNESS / 2 },
      },
      {
        center: { x: -half, y: WALL_HEIGHT / 2 - 0.5, z: 0 },
        halfExtents: { x: WALL_THICKNESS / 2, y: WALL_HEIGHT / 2, z: half },
      },
      {
        center: { x: half, y: WALL_HEIGHT / 2 - 0.5, z: 0 },
        halfExtents: { x: WALL_THICKNESS / 2, y: WALL_HEIGHT / 2, z: half },
      },
    ],
    spawn: { spacing: 1.15, height: 7.5, jitter: 0.06 },
    bounds: { width: HALF * 2, depth: HALF * 2 },
  };
}

function environment(
  base: Omit<TrackEnvironment, "floor" | "walls" | "spawn" | "bounds">,
): TrackEnvironment {
  return { ...base, ...boundedArena(base.wallColor) };
}

export const TRACK_ENVIRONMENTS: readonly TrackEnvironment[] = [
  environment({
    key: "stadium",
    name: "Stadium",
    description: "Floodlit marble arena with a dark running surface and cool steel barriers.",
    background: "#070d18",
    fogColor: "#0a1322",
    fogNear: 42,
    fogFar: 95,
    floorColor: "#1b2a44",
    wallColor: "#101a2d",
    accentColor: "#5f8fff",
    surfaceColor: "#2b4a7a",
    hazardColor: "#ff7a3c",
  }),
  environment({
    key: "futuristic-arena",
    name: "Futuristic Arena",
    description: "Cyan neon grid, glossy panels and a holographic finish line.",
    background: "#040b14",
    fogColor: "#061a26",
    fogNear: 38,
    fogFar: 88,
    floorColor: "#0d2233",
    wallColor: "#0a1a29",
    accentColor: "#34e0ff",
    surfaceColor: "#146a82",
    hazardColor: "#ff4d9d",
  }),
  environment({
    key: "space",
    name: "Space",
    description: "Deep-space arena with violet haze, sparse stars and low ambient light.",
    background: "#02030a",
    fogColor: "#080b1f",
    fogNear: 36,
    fogFar: 100,
    floorColor: "#131530",
    wallColor: "#0b0d22",
    accentColor: "#9a7bff",
    surfaceColor: "#3e3a86",
    hazardColor: "#ffb03a",
  }),
  environment({
    key: "lava",
    name: "Lava",
    description: "Basalt platforms over a glowing orange floor with warm rim lighting.",
    background: "#120603",
    fogColor: "#2a0d05",
    fogNear: 34,
    fogFar: 82,
    floorColor: "#3a160c",
    wallColor: "#24100a",
    accentColor: "#ff6a1f",
    surfaceColor: "#7a2b12",
    hazardColor: "#ffd166",
  }),
  environment({
    key: "industrial",
    name: "Industrial",
    description: "Concrete and rusty steel, with yellow hazard markings on the floor.",
    background: "#0c0d0d",
    fogColor: "#17191a",
    fogNear: 40,
    fogFar: 92,
    floorColor: "#2b2f33",
    wallColor: "#1c2023",
    accentColor: "#e0b33c",
    surfaceColor: "#4e565c",
    hazardColor: "#ff8a3d",
  }),
  environment({
    key: "colorful-obstacle-arena",
    name: "Colorful Obstacle Arena",
    description: "Bright candy-colored plates and playful purple barriers for Shorts.",
    background: "#0b0818",
    fogColor: "#171034",
    fogNear: 40,
    fogFar: 96,
    floorColor: "#2b1d52",
    wallColor: "#1b1238",
    accentColor: "#ff6ad5",
    surfaceColor: "#6b3fbf",
    hazardColor: "#ffe14d",
  }),
];

const ENVIRONMENT_MAP = new Map(TRACK_ENVIRONMENTS.map((entry) => [entry.key, entry]));

export function getTrackEnvironment(key: TrackEnvironmentKey): TrackEnvironment {
  const environment = ENVIRONMENT_MAP.get(key);
  if (!environment) {
    throw new RangeError(`Unknown track environment: ${key}`);
  }
  return environment;
}
