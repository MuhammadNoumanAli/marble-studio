import { z } from "zod";
import { TRACK_ENVIRONMENT_KEYS, type TrackEnvironmentKey } from "../track/environments.js";

export const Vec3Schema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  z: z.number().finite(),
});

export const QuatSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  z: z.number().finite(),
  w: z.number().finite(),
});

export type TrackSegmentType = (typeof TRACK_SEGMENT_TYPES)[number];

const idSchema = z
  .string()
  .trim()
  .min(1, "Element id is required")
  .max(60, "Element id is too long")
  .regex(/^[a-zA-Z0-9_-]+$/, "Element ids may only contain letters, numbers, - and _");

const yawSchema = z.number().finite().min(-360).max(360).default(0);
const positionSchema = Vec3Schema;
const dimension = (min: number, max: number) => z.number().finite().min(min).max(max);

const straightParams = z.object({
  length: dimension(1, 40).default(6),
  width: dimension(0.5, 10).default(2),
  thickness: dimension(0.05, 2).default(0.3),
});

const curveParams = z.object({
  radius: dimension(1, 20).default(3.5),
  angleDegrees: dimension(15, 330).default(90),
  width: dimension(0.5, 10).default(2),
  thickness: dimension(0.05, 2).default(0.3),
});

const spiralParams = z.object({
  radiusStart: dimension(1, 12).default(2.2),
  radiusEnd: dimension(1, 12).default(4.4),
  height: dimension(0.5, 10).default(2.4),
  turns: dimension(0.25, 4).default(1.5),
  width: dimension(0.5, 6).default(1.5),
  thickness: dimension(0.05, 2).default(0.22),
});

const funnelParams = z.object({
  topRadius: dimension(1, 8).default(2.4),
  bottomRadius: dimension(0.2, 8).default(0.7),
  height: dimension(0.5, 8).default(2),
  thickness: dimension(0.05, 1).default(0.18),
});

const slopeParams = z.object({
  length: dimension(1, 40).default(6),
  width: dimension(0.5, 10).default(2.4),
  height: dimension(0.2, 10).default(1.6),
  thickness: dimension(0.05, 2).default(0.28),
});

const loopParams = z.object({
  radius: dimension(1, 8).default(2.2),
  width: dimension(0.4, 4).default(1.2),
  thickness: dimension(0.05, 1).default(0.18),
});

const bridgeParams = z.object({
  length: dimension(2, 20).default(7),
  width: dimension(0.8, 8).default(2),
  height: dimension(0.4, 8).default(1.6),
  deckThickness: dimension(0.1, 1.5).default(0.28),
  pillarWidth: dimension(0.15, 1.5).default(0.35),
});

const startGateParams = z.object({
  width: dimension(1.5, 12).default(4),
  height: dimension(1.5, 8).default(2.6),
  postSize: dimension(0.12, 1).default(0.3),
  depth: dimension(0.2, 2).default(0.5),
});

const finishLineParams = z.object({
  width: dimension(1.5, 14).default(4.5),
  depth: dimension(0.4, 6).default(1.4),
  height: dimension(0.02, 1).default(0.08),
});

const eliminationZoneParams = z.object({
  radius: dimension(0.5, 10).default(1.6),
  height: dimension(0.05, 2).default(0.2),
});

function segment<const TType extends string, T extends z.ZodRawShape>(
  type: TType,
  params: z.ZodObject<T>,
) {
  return z.object({
    id: idSchema,
    type: z.literal(type),
    position: positionSchema,
    rotationYawDegrees: yawSchema,
    parameters: params,
  });
}

export const TrackSegmentSchema = z.discriminatedUnion("type", [
  segment("straight", straightParams),
  segment("curve", curveParams),
  segment("spiral", spiralParams),
  segment("funnel", funnelParams),
  segment("slope", slopeParams),
  segment("loop", loopParams),
  segment("bridge", bridgeParams),
  segment("start-gate", startGateParams),
  segment("finish-line", finishLineParams),
  segment("elimination-zone", eliminationZoneParams),
]);

export const TRACK_SEGMENT_TYPES = [
  "straight",
  "curve",
  "spiral",
  "funnel",
  "slope",
  "loop",
  "bridge",
  "start-gate",
  "finish-line",
  "elimination-zone",
] as const;

export type TrackSegment = z.output<typeof TrackSegmentSchema>;

export const TrackObstacleInstanceSchema = z.object({
  id: idSchema,
  key: z.string().trim().min(1, "Obstacle key is required").max(60),
  position: positionSchema,
  rotationYawDegrees: yawSchema,
  parameters: z.record(z.string(), z.union([z.number().finite(), z.boolean()])),
});

export type TrackObstacleInstance = z.output<typeof TrackObstacleInstanceSchema>;

export const TrackModelRefSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(120),
  mediaAssetId: z.string().trim().min(1).max(80),
  triangleCount: z.number().int().nonnegative(),
  bounds: z.object({
    min: Vec3Schema,
    max: Vec3Schema,
  }),
  position: positionSchema,
  rotationYawDegrees: yawSchema,
  scale: z.number().finite().min(0.05).max(20).default(1),
});

export type TrackModelRef = z.output<typeof TrackModelRefSchema>;

export const TrackEnvironmentKeySchema = z.enum(TRACK_ENVIRONMENT_KEYS);

export const TrackConfigV1Schema = z
  .object({
    version: z.literal(1),
    environment: TrackEnvironmentKeySchema,
    segments: z.array(TrackSegmentSchema).max(200).default([]),
    obstacles: z.array(TrackObstacleInstanceSchema).max(100).default([]),
    models: z.array(TrackModelRefSchema).max(50).default([]),
  })
  .superRefine((config, context) => {
    const seen = new Set<string>();
    const check = (id: string, path: Array<string | number>): void => {
      if (seen.has(id)) {
        context.addIssue({
          code: "custom",
          path,
          message: `Duplicate element id "${id}"`,
        });
      }
      seen.add(id);
    };
    config.segments.forEach((segment, index) => check(segment.id, ["segments", index, "id"]));
    config.obstacles.forEach((obstacle, index) => check(obstacle.id, ["obstacles", index, "id"]));
    config.models.forEach((model, index) => check(model.id, ["models", index, "id"]));
  });

export type TrackConfigV1 = z.output<typeof TrackConfigV1Schema>;
export type TrackConfigV1Input = z.input<typeof TrackConfigV1Schema>;

export const TRACK_CONFIG_VERSION = 1;

export function createEmptyTrackConfig(
  environment: TrackEnvironmentKey = "stadium",
): TrackConfigV1 {
  return {
    version: TRACK_CONFIG_VERSION,
    environment,
    segments: [],
    obstacles: [],
    models: [],
  };
}

/**
 * Track writes carry a complete `TrackConfigV1`; leaving the config out is
 * allowed only when creating a track, which starts from an empty document.
 */
export const TrackCreateSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120, "Name is too long"),
  description: z.string().trim().max(2000, "Description is too long").default(""),
  config: TrackConfigV1Schema.optional(),
});

export const TrackUpdateSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(120, "Name is too long").optional(),
    description: z.string().trim().max(2000, "Description is too long").optional(),
    config: TrackConfigV1Schema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required",
  });

export type TrackCreateInput = z.input<typeof TrackCreateSchema>;
export type TrackCreate = z.output<typeof TrackCreateSchema>;
export type TrackUpdate = z.output<typeof TrackUpdateSchema>;
