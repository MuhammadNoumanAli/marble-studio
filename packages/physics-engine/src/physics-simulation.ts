import RAPIER from "@dimforge/rapier3d-compat";
import {
  DEMO_ARENA,
  MARBLE_RADIUS_M,
  add,
  buildTrackSegment,
  getTrackEnvironment,
  multiplyQuat,
  spawnGridFor,
  type ArenaDescriptor,
  type ArenaBox,
  type Quat,
  type TrackConfigV1,
  type Vec3,
} from "@marble-studio/shared-types";
import {
  OBSTACLE_REGISTRY,
  buildObstaclePlan,
  obstacleMotion,
  type ObstacleCollider,
  type ObstaclePlan,
  type ObstacleRegistry,
} from "@marble-studio/obstacle-library";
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
  /** When present, the world is built from the track instead of the demo arena. */
  track?: TrackConfigV1;
  /** Test hook: extra obstacle definitions are consumed without loop changes. */
  obstacleRegistry?: ObstacleRegistry;
}

export interface ObstacleTransform {
  id: string;
  key: string;
  position: Vec3;
  rotation: Quat;
}

/** A sensor overlap reported for the tick that just stepped. */
export interface SensorTouch {
  kind: "finish" | "elimination";
  /** Track element id that owns the sensor. */
  elementId: string;
  /** Marble index in spawn (seedIndex) order. */
  marbleIndex: number;
}

export interface MarbleState {
  index: number;
  position: Vec3;
  rotation: Quat;
  enabled: boolean;
  sleeping: boolean;
  speed: number;
}

interface RegisteredSensor {
  kind: SensorTouch["kind"];
  elementId: string;
}

interface ObstacleEntry {
  plan: ObstaclePlan;
  body: RAPIER.RigidBody;
}

type ColliderSpec =
  | {
      shape: "cuboid";
      halfExtents: Vec3;
      position: Vec3;
      rotation?: Quat;
      restitution?: number;
      friction?: number;
      sensor?: boolean;
    }
  | {
      shape: "cylinder";
      radius: number;
      halfHeight: number;
      position: Vec3;
      rotation?: Quat;
      restitution?: number;
      friction?: number;
      sensor?: boolean;
    }
  | {
      shape: "ball";
      radius: number;
      position: Vec3;
      rotation?: Quat;
      restitution?: number;
      friction?: number;
      sensor?: boolean;
    }
  | {
      shape: "trimesh";
      vertices: number[];
      indices: number[];
      position: Vec3;
      rotation?: Quat;
      restitution?: number;
      friction?: number;
      sensor?: boolean;
    };

function positionObstacleCollider(collider: ObstacleCollider): ColliderSpec {
  const common = {
    position: collider.offset,
    ...(collider.rotation ? { rotation: collider.rotation } : {}),
    ...(collider.restitution !== undefined ? { restitution: collider.restitution } : {}),
    ...(collider.friction !== undefined ? { friction: collider.friction } : {}),
    ...(collider.sensor !== undefined ? { sensor: collider.sensor } : {}),
  };
  switch (collider.shape) {
    case "cuboid":
      return { shape: "cuboid", halfExtents: collider.halfExtents, ...common };
    case "cylinder":
      return {
        shape: "cylinder",
        radius: collider.radius,
        halfHeight: collider.halfHeight,
        ...common,
      };
    case "ball":
      return { shape: "ball", radius: collider.radius, ...common };
    case "trimesh":
      return {
        shape: "trimesh",
        vertices: collider.vertices,
        indices: collider.indices,
        ...common,
      };
  }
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

function arenaFromTrack(track: TrackConfigV1): ArenaDescriptor {
  const environment = getTrackEnvironment(track.environment);
  return {
    id: `track-${environment.key}`,
    marbleRadius: MARBLE_RADIUS_M,
    floor: environment.floor,
    walls: environment.walls,
    boxes: [],
    cylinders: [],
    spawn: environment.spawn,
    bounds: environment.bounds,
  };
}

function rotationOf(body: RAPIER.RigidBody): Quat {
  const rotation = body.rotation();
  return { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w };
}

/**
 * Rapier world with deterministic construction order. Bodies are created in
 * seedIndex order; all randomness comes from the run seed, so the same seed and
 * tick count produce identical transforms. Obstacles move from simulation time,
 * never wall-clock time, so pausing or a slow frame cannot change a race.
 */
export class PhysicsSimulation implements SimulationStepper {
  readonly marbleCount: number;
  readonly arena: ArenaDescriptor;
  readonly seed: bigint;
  readonly gravity: number;
  readonly track: TrackConfigV1 | null;

  private readonly seedInput: SeedInput;
  private readonly obstacleRegistry: ObstacleRegistry;
  private world!: RAPIER.World;
  private eventQueue!: RAPIER.EventQueue;
  private marbles: RAPIER.RigidBody[] = [];
  private marbleHandles = new Map<number, number>();
  private sensorHandles = new Map<number, RegisteredSensor>();
  private pendingTouches: SensorTouch[] = [];
  private obstacles: ObstacleEntry[] = [];
  private elapsedSeconds = 0;
  private lastStepDurationMs = 0;

  private constructor(options: PhysicsSimulationOptions) {
    validateCount(options.marbleCount);
    this.marbleCount = options.marbleCount;
    this.track = options.track ?? null;
    this.arena = options.track ? arenaFromTrack(options.track) : (options.arena ?? DEMO_ARENA);
    this.gravity = options.gravity ?? DEFAULT_GRAVITY;
    this.seedInput = options.seed;
    this.seed = new SeededRandom(options.seed).seed;
    this.obstacleRegistry = options.obstacleRegistry ?? OBSTACLE_REGISTRY;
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

  get simulationSeconds(): number {
    return this.elapsedSeconds;
  }

  get obstacleCount(): number {
    return this.obstacles.length;
  }

  reset(): void {
    this.world.free();
    this.eventQueue.free();
    this.elapsedSeconds = 0;
    this.initializeWorld();
  }

  step(dtSeconds: number): void {
    const start = performance.now();
    this.pendingTouches = [];
    this.elapsedSeconds += dtSeconds;
    this.updateObstacles();
    this.world.timestep = dtSeconds;
    this.world.step(this.eventQueue);
    this.collectSensorTouches();
    this.lastStepDurationMs = performance.now() - start;
  }

  /**
   * Sensor overlaps that began during the most recent step. Overlaps that are
   * still active do not produce repeated events; a marble must leave and
   * re-enter a sensor for it to fire again.
   */
  drainSensorTouches(): SensorTouch[] {
    const touches = this.pendingTouches;
    this.pendingTouches = [];
    return touches;
  }

  /**
   * Enables or disables one marble. Disabling freezes the body and removes it
   * from collision, which is how finished and eliminated marbles leave the
   * race without changing the body order or the deterministic build sequence.
   */
  setMarbleEnabled(index: number, enabled: boolean): void {
    const body = this.marbles[index];
    if (!body) {
      throw new RangeError(`Marble ${index} does not exist`);
    }
    if (!enabled) {
      body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    body.setEnabled(enabled);
  }

  isMarbleEnabled(index: number): boolean {
    const body = this.marbles[index];
    if (!body) {
      throw new RangeError(`Marble ${index} does not exist`);
    }
    return body.isEnabled();
  }

  marbleStates(): MarbleState[] {
    return this.marbles.map((body, index) => {
      const position = body.translation();
      const rotation = body.rotation();
      const velocity = body.linvel();
      return {
        index,
        position: { x: position.x, y: position.y, z: position.z },
        rotation: { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w },
        enabled: body.isEnabled(),
        sleeping: body.isSleeping(),
        speed: Math.hypot(velocity.x, velocity.y, velocity.z),
      };
    });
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

  obstacleTransforms(): ObstacleTransform[] {
    return this.obstacles.map((entry) => ({
      id: entry.plan.instance.id,
      key: entry.plan.instance.key,
      position: {
        x: entry.body.translation().x,
        y: entry.body.translation().y,
        z: entry.body.translation().z,
      },
      rotation: rotationOf(entry.body),
    }));
  }

  dispose(): void {
    this.world.free();
    this.eventQueue.free();
    this.marbles = [];
    this.marbleHandles.clear();
    this.sensorHandles.clear();
    this.pendingTouches = [];
    this.obstacles = [];
  }

  private initializeWorld(): void {
    this.world = new RAPIER.World({ x: 0, y: this.gravity, z: 0 });
    this.world.timestep = 1 / 60;
    this.eventQueue = new RAPIER.EventQueue(true);
    this.marbles = [];
    this.marbleHandles = new Map();
    this.sensorHandles = new Map();
    this.pendingTouches = [];
    this.obstacles = [];

    if (this.track) {
      this.buildTrack();
    } else {
      this.buildDemoArena();
    }
    this.spawnMarbles();
  }

  private buildDemoArena(): void {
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
  }

  private buildTrack(): void {
    const track = this.track!;
    const staticBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.addBoxCollider(staticBody, this.arena.floor);
    for (const wall of this.arena.walls) {
      this.addBoxCollider(staticBody, wall);
    }

    for (const segment of track.segments) {
      const build = buildTrackSegment(segment);
      const body = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.fixed()
          .setTranslation(build.position.x, build.position.y, build.position.z)
          .setRotation(build.rotation),
      );
      for (const collider of build.colliders) {
        const desc = this.colliderDesc(collider, ARENA_FRICTION, ARENA_RESTITUTION);
        const handle = this.world.createCollider(desc, body).handle;
        if (collider.sensor === true) {
          const kind =
            segment.type === "finish-line"
              ? "finish"
              : segment.type === "elimination-zone"
                ? "elimination"
                : null;
          if (kind) {
            this.sensorHandles.set(handle, { kind, elementId: segment.id });
          }
        }
      }
    }

    for (const instance of track.obstacles) {
      const plan = buildObstaclePlan(instance, this.obstacleRegistry);
      const bodyDesc = plan.definition.kinematic
        ? RAPIER.RigidBodyDesc.kinematicPositionBased()
        : RAPIER.RigidBodyDesc.fixed();
      const body = this.world.createRigidBody(
        bodyDesc
          .setTranslation(instance.position.x, instance.position.y, instance.position.z)
          .setRotation(plan.baseRotation),
      );
      for (const part of plan.parts) {
        const desc = this.colliderDesc(positionObstacleCollider(part.collider), 0.5, 0.35);
        this.world.createCollider(desc, body);
      }
      this.obstacles.push({ plan, body });
    }

    for (const model of track.models) {
      const scale = model.scale;
      const center = {
        x: ((model.bounds.min.x + model.bounds.max.x) / 2) * scale + model.position.x,
        y: ((model.bounds.min.y + model.bounds.max.y) / 2) * scale + model.position.y,
        z: ((model.bounds.min.z + model.bounds.max.z) / 2) * scale + model.position.z,
      };
      const halfExtents = {
        x: Math.max(0.05, ((model.bounds.max.x - model.bounds.min.x) / 2) * scale),
        y: Math.max(0.05, ((model.bounds.max.y - model.bounds.min.y) / 2) * scale),
        z: Math.max(0.05, ((model.bounds.max.z - model.bounds.min.z) / 2) * scale),
      };
      const halfYaw = (model.rotationYawDegrees * Math.PI) / 360;
      const body = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.fixed()
          .setTranslation(center.x, center.y, center.z)
          .setRotation({ x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) }),
      );
      this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(halfExtents.x, halfExtents.y, halfExtents.z)
          .setRestitution(ARENA_RESTITUTION)
          .setFriction(ARENA_FRICTION),
        body,
      );
    }
  }

  private updateObstacles(): void {
    for (const entry of this.obstacles) {
      if (!entry.plan.definition.kinematic) {
        continue;
      }
      const motion = obstacleMotion(entry.plan, this.elapsedSeconds);
      const base = entry.plan.instance.position;
      const position = add(base, motion.offset);
      const rotation = multiplyQuat(entry.plan.baseRotation, motion.rotation);
      entry.body.setNextKinematicTranslation(position);
      entry.body.setNextKinematicRotation(rotation);
    }
  }

  private spawnMarbles(): void {
    const random = new SeededRandom(this.seedInput);
    const points = spawnGridFor(this.arena.spawn, this.marbleCount);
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
      const created = this.world.createCollider(collider, body);
      this.marbleHandles.set(created.handle, index);
      this.marbles.push(body);
    }
  }

  private colliderDesc(
    collider: ColliderSpec,
    defaultFriction: number,
    defaultRestitution: number,
  ): RAPIER.ColliderDesc {
    let desc: RAPIER.ColliderDesc;
    switch (collider.shape) {
      case "cuboid":
        desc = RAPIER.ColliderDesc.cuboid(
          collider.halfExtents.x,
          collider.halfExtents.y,
          collider.halfExtents.z,
        );
        break;
      case "cylinder":
        desc = RAPIER.ColliderDesc.cylinder(collider.halfHeight, collider.radius);
        break;
      case "ball":
        desc = RAPIER.ColliderDesc.ball(collider.radius);
        break;
      case "trimesh":
        desc = RAPIER.ColliderDesc.trimesh(
          new Float32Array(collider.vertices),
          new Uint32Array(collider.indices),
        );
        break;
    }
    desc.setTranslation(collider.position.x, collider.position.y, collider.position.z);
    if (collider.rotation) {
      desc.setRotation(collider.rotation);
    }
    desc.setFriction(collider.friction ?? defaultFriction);
    desc.setRestitution(collider.restitution ?? defaultRestitution);
    if (collider.sensor === true) {
      desc.setSensor(true).setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
    }
    return desc;
  }

  private collectSensorTouches(): void {
    this.eventQueue.drainCollisionEvents((handle1, handle2, started) => {
      if (!started) {
        return;
      }
      const sensor = this.sensorHandles.get(handle1) ?? this.sensorHandles.get(handle2);
      if (!sensor) {
        return;
      }
      const marbleIndex = this.marbleHandles.get(handle1) ?? this.marbleHandles.get(handle2);
      if (marbleIndex === undefined) {
        return;
      }
      this.pendingTouches.push({
        kind: sensor.kind,
        elementId: sensor.elementId,
        marbleIndex,
      });
    });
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
