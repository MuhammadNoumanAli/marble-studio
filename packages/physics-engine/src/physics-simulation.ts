import RAPIER from "@dimforge/rapier3d-compat";
import {
  DEMO_ARENA,
  spawnGrid,
  type ArenaDescriptor,
  type ArenaBox,
} from "@marble-studio/shared-types";
import {
  SeededRandom,
  SNAPSHOT_STRIDE,
  type SeedInput,
  type SimulationStepper,
} from "@marble-studio/simulation-core";

export interface PhysicsSimulationOptions {
  seed: SeedInput;
  marbleCount: number;
  arena?: ArenaDescriptor;
  /** Physics gravity in m/s². Fixed for a run; never changed to speed up output. */
  gravity?: number;
}

const DEFAULT_GRAVITY = -9.81;
const MARBLE_DENSITY = 0.9;
const MARBLE_RESTITUTION = 0.45;
const MARBLE_FRICTION = 0.7;
const ARENA_RESTITUTION = 0.3;
const ARENA_FRICTION = 0.65;

function validateCount(count: number): void {
  if (!Number.isInteger(count) || count < 1 || count > 1000) {
    throw new RangeError("marbleCount must be an integer between 1 and 1000");
  }
}

/**
 * Rapier's compat package re-instantiates the WASM module on every `init()`
 * call. Two concurrent calls (React StrictMode mounts effects twice) corrupt
 * the first instance's memory, so initialisation is cached for the page or
 * process lifetime.
 */
let rapierReady: Promise<void> | null = null;

export function initializeRapier(): Promise<void> {
  rapierReady ??= RAPIER.init();
  return rapierReady;
}

/**
 * Rapier world with deterministic construction order. Bodies are created in
 * seedIndex order; all randomness comes from the run seed, so the same seed and
 * tick count produce identical transforms.
 */
export class PhysicsSimulation implements SimulationStepper {
  readonly marbleCount: number;
  readonly arena: ArenaDescriptor;
  readonly seed: bigint;
  readonly gravity: number;

  private readonly seedInput: SeedInput;
  private world!: RAPIER.World;
  private marbles: RAPIER.RigidBody[] = [];
  private lastStepDurationMs = 0;

  private constructor(options: PhysicsSimulationOptions) {
    validateCount(options.marbleCount);
    this.marbleCount = options.marbleCount;
    this.arena = options.arena ?? DEMO_ARENA;
    this.gravity = options.gravity ?? DEFAULT_GRAVITY;
    this.seedInput = options.seed;
    this.seed = new SeededRandom(options.seed).seed;
    this.initializeWorld();
  }

  static async create(options: PhysicsSimulationOptions): Promise<PhysicsSimulation> {
    await initializeRapier();
    return new PhysicsSimulation(options);
  }

  get lastStepMs(): number {
    return this.lastStepDurationMs;
  }

  get bodyCount(): number {
    return this.world.bodies.len();
  }

  reset(): void {
    this.world.free();
    this.initializeWorld();
  }

  step(dtSeconds: number): void {
    const start = performance.now();
    this.world.timestep = dtSeconds;
    this.world.step();
    this.lastStepDurationMs = performance.now() - start;
  }

  writeTransforms(out: Float32Array): void {
    if (out.length < this.marbleCount * SNAPSHOT_STRIDE) {
      throw new RangeError("Snapshot buffer is too small for all marbles");
    }
    for (let index = 0; index < this.marbles.length; index += 1) {
      const body = this.marbles[index]!;
      const position = body.translation();
      const rotation = body.rotation();
      const offset = index * SNAPSHOT_STRIDE;
      out[offset] = position.x;
      out[offset + 1] = position.y;
      out[offset + 2] = position.z;
      out[offset + 3] = rotation.x;
      out[offset + 4] = rotation.y;
      out[offset + 5] = rotation.z;
      out[offset + 6] = rotation.w;
    }
  }

  dispose(): void {
    this.world.free();
    this.marbles = [];
  }

  private initializeWorld(): void {
    this.world = new RAPIER.World({ x: 0, y: this.gravity, z: 0 });
    this.world.timestep = 1 / 60;
    this.marbles = [];

    const staticBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.addBoxCollider(staticBody, this.arena.floor);
    for (const wall of this.arena.walls) {
      this.addBoxCollider(staticBody, wall);
    }
    for (const box of this.arena.boxes) {
      this.addBoxCollider(staticBody, box);
    }
    for (const cylinder of this.arena.cylinders) {
      const collider = RAPIER.ColliderDesc.cylinder(cylinder.halfHeight, cylinder.radius)
        .setTranslation(cylinder.center.x, cylinder.center.y, cylinder.center.z)
        .setRestitution(ARENA_RESTITUTION)
        .setFriction(ARENA_FRICTION);
      this.world.createCollider(collider, staticBody);
    }

    const random = new SeededRandom(this.seedInput);
    const points = spawnGrid(this.marbleCount);
    const { height, jitter } = this.arena.spawn;

    for (let index = 0; index < this.marbleCount; index += 1) {
      const point = points[index]!;
      const x = point.x + random.nextRange(-jitter, jitter);
      const z = point.z + random.nextRange(-jitter, jitter);
      const y = height + random.nextRange(-jitter, jitter) * 2;

      const body = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(x, y, z)
          .setLinearDamping(0.05)
          .setAngularDamping(0.15)
          .setCcdEnabled(true)
          .setCanSleep(true),
      );
      const collider = RAPIER.ColliderDesc.ball(this.arena.marbleRadius)
        .setDensity(MARBLE_DENSITY)
        .setRestitution(MARBLE_RESTITUTION)
        .setFriction(MARBLE_FRICTION);
      this.world.createCollider(collider, body);
      this.marbles.push(body);
    }
  }

  private addBoxCollider(body: RAPIER.RigidBody, box: ArenaBox): void {
    const collider = RAPIER.ColliderDesc.cuboid(
      box.halfExtents.x,
      box.halfExtents.y,
      box.halfExtents.z,
    )
      .setTranslation(box.center.x, box.center.y, box.center.z)
      .setRestitution(ARENA_RESTITUTION)
      .setFriction(ARENA_FRICTION);
    if (box.rotation) {
      collider.setRotation(box.rotation);
    }
    this.world.createCollider(collider, body);
  }
}

export async function createPhysicsSimulation(
  options: PhysicsSimulationOptions,
): Promise<PhysicsSimulation> {
  return PhysicsSimulation.create(options);
}
