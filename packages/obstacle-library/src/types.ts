import type {
  GeometryData,
  ObstacleCategory,
  Quat,
  TrackConfigV1,
  TrackObstacleInstance,
  Vec3,
} from "@marble-studio/shared-types";
import type { ZodType } from "zod";

export type ObstacleParameters = Record<string, number>;

export interface ObstacleParameterField {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
}

export type ObstacleColorRole = "body" | "accent" | "hazard";

interface PartTransform {
  offset: Vec3;
  rotation?: Quat;
}

export type ObstacleVisual =
  | ({ shape: "box"; size: Vec3; colorRole: ObstacleColorRole } & PartTransform)
  | ({
      shape: "cylinder";
      radius: number;
      height: number;
      colorRole: ObstacleColorRole;
    } & PartTransform)
  | ({ shape: "torus"; radius: number; tube: number; colorRole: ObstacleColorRole } & PartTransform)
  | ({ shape: "mesh"; geometry: GeometryData; colorRole: ObstacleColorRole } & PartTransform);

interface ObstacleColliderBase extends PartTransform {
  restitution?: number;
  friction?: number;
  sensor?: boolean;
}

export type ObstacleCollider =
  | ({ shape: "cuboid"; halfExtents: Vec3 } & ObstacleColliderBase)
  | ({ shape: "cylinder"; radius: number; halfHeight: number } & ObstacleColliderBase)
  | ({ shape: "ball"; radius: number } & ObstacleColliderBase)
  | ({ shape: "trimesh"; vertices: number[]; indices: number[] } & ObstacleColliderBase);

export interface ObstaclePart {
  id: string;
  collider: ObstacleCollider;
  visual: ObstacleVisual;
}

export interface ObstacleMotionState {
  offset: Vec3;
  rotation: Quat;
}

/**
 * A library definition is data plus two pure functions. The physics loop and
 * the renderer iterate definitions generically, so adding an obstacle never
 * requires touching the simulation loop.
 */
export interface ObstacleDefinition {
  key: string;
  name: string;
  category: ObstacleCategory;
  colliderType: string;
  difficulty: number;
  description: string;
  /** Suggested placement height in meters when the obstacle is first added. */
  defaultElevation: number;
  parameters: ZodType<ObstacleParameters>;
  defaults: ObstacleParameters;
  fields: ObstacleParameterField[];
  kinematic: boolean;
  trigger?: boolean;
  parts: (params: ObstacleParameters) => ObstaclePart[];
  motion: (timeSeconds: number, params: ObstacleParameters) => ObstacleMotionState;
}

export interface ObstaclePlan {
  definition: ObstacleDefinition;
  instance: TrackObstacleInstance;
  params: ObstacleParameters;
  baseRotation: Quat;
  parts: ObstaclePart[];
}

export interface ObstacleValidationError {
  path: string;
  message: string;
}

export interface TrackObstacleValidation {
  valid: boolean;
  errors: ObstacleValidationError[];
}

export type ObstacleRegistry = ReadonlyMap<string, ObstacleDefinition>;

export interface TrackValidationContext {
  config: TrackConfigV1;
  registry?: ObstacleRegistry;
}
