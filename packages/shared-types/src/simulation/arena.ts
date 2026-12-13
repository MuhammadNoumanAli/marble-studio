export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface ArenaBox {
  center: Vec3;
  halfExtents: Vec3;
  rotation?: Quat;
}

export interface ArenaCylinder {
  center: Vec3;
  radius: number;
  halfHeight: number;
}

export interface ArenaSpawn {
  /** Minimum spacing between marble spawn points, in meters. */
  spacing: number;
  /** Height of the spawn plane above the arena floor, in meters. */
  height: number;
  /** Uniform jitter applied to each spawn point, in meters. */
  jitter: number;
}

/**
 * Static geometry shared by the physics and rendering engines. Both build from
 * this descriptor so colliders and meshes cannot drift apart.
 */
export interface ArenaDescriptor {
  id: string;
  marbleRadius: number;
  floor: ArenaBox;
  walls: ArenaBox[];
  boxes: ArenaBox[];
  cylinders: ArenaCylinder[];
  spawn: ArenaSpawn;
  bounds: { width: number; depth: number };
}

export const MARBLE_RADIUS_M = 0.35;

/** Basic Phase 2 arena: a bounded floor, a low pedestal and four blocks. */
export const DEMO_ARENA: ArenaDescriptor = {
  id: "demo-arena-v1",
  marbleRadius: MARBLE_RADIUS_M,
  floor: {
    center: { x: 0, y: -0.5, z: 0 },
    halfExtents: { x: 15, y: 0.5, z: 15 },
  },
  walls: [
    { center: { x: 0, y: 1.5, z: -15.5 }, halfExtents: { x: 15.5, y: 1.5, z: 0.5 } },
    { center: { x: 0, y: 1.5, z: 15.5 }, halfExtents: { x: 15.5, y: 1.5, z: 0.5 } },
    { center: { x: -15.5, y: 1.5, z: 0 }, halfExtents: { x: 0.5, y: 1.5, z: 15.5 } },
    { center: { x: 15.5, y: 1.5, z: 0 }, halfExtents: { x: 0.5, y: 1.5, z: 15.5 } },
  ],
  boxes: [
    { center: { x: 7, y: 0.6, z: 7 }, halfExtents: { x: 0.9, y: 0.6, z: 0.9 } },
    { center: { x: -7, y: 0.6, z: 7 }, halfExtents: { x: 0.9, y: 0.6, z: 0.9 } },
    { center: { x: 7, y: 0.6, z: -7 }, halfExtents: { x: 0.9, y: 0.6, z: 0.9 } },
    { center: { x: -7, y: 0.6, z: -7 }, halfExtents: { x: 0.9, y: 0.6, z: 0.9 } },
  ],
  cylinders: [{ center: { x: 0, y: 0.25, z: 0 }, radius: 2.5, halfHeight: 0.25 }],
  spawn: {
    spacing: 1.1,
    height: 7.5,
    jitter: 0.06,
  },
  bounds: { width: 30, depth: 30 },
};

/** Deterministic spawn grid for `count` marbles around the spawn origin. */
export function spawnGridFor(spawn: ArenaSpawn, count: number): Array<{ x: number; z: number }> {
  const columns = Math.max(1, Math.ceil(Math.sqrt(count)));
  const rows = Math.ceil(count / columns);
  const points: Array<{ x: number; z: number }> = [];
  for (let index = 0; index < count; index += 1) {
    const row = Math.floor(index / columns);
    const column = index % columns;
    points.push({
      x: (column - (columns - 1) / 2) * spawn.spacing,
      z: (row - (rows - 1) / 2) * spawn.spacing,
    });
  }
  return points;
}

/** Deterministic spawn grid for `count` marbles, centered on the arena origin. */
export function spawnGrid(count: number): Array<{ x: number; z: number }> {
  return spawnGridFor(DEMO_ARENA.spawn, count);
}
