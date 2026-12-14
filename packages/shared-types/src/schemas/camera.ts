import { z } from "zod";
import { Vec3Schema } from "./track.js";

/**
 * Camera sequences are pure data. The evaluator lives in
 * `@marble-studio/camera-system`, so the API can validate and persist a
 * sequence without depending on Three.js or the browser.
 */

export const CAMERA_RIGS = [
  "stadium",
  "top-down",
  "follow",
  "marble-tracking",
  "finish-line",
  "cinematic",
  "free",
] as const;

export const CameraRigSchema = z.enum(CAMERA_RIGS);
export type CameraRig = z.output<typeof CameraRigSchema>;

export const CAMERA_ANCHORS = ["field", "start", "finish", "leader", "marble"] as const;

export const CameraAnchorSchema = z.enum(CAMERA_ANCHORS);
export type CameraAnchor = z.output<typeof CameraAnchorSchema>;

export const CAMERA_EASINGS = [
  "linear",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "smoothstep",
] as const;

export const CameraEasingSchema = z.enum(CAMERA_EASINGS);
export type CameraEasing = z.output<typeof CameraEasingSchema>;

export const CAMERA_TRANSITIONS = ["cut", "smooth"] as const;

export const CameraTransitionSchema = z.enum(CAMERA_TRANSITIONS);
export type CameraTransition = z.output<typeof CameraTransitionSchema>;

export const CAMERA_ASPECT_KEYS = ["landscape", "vertical"] as const;

export const CameraAspectSchema = z.enum(CAMERA_ASPECT_KEYS);
export type CameraAspect = z.output<typeof CameraAspectSchema>;

export interface CameraAspectPreset {
  key: CameraAspect;
  label: string;
  width: number;
  height: number;
  aspect: number;
}

export const CAMERA_ASPECT_PRESETS: Readonly<Record<CameraAspect, CameraAspectPreset>> = {
  landscape: {
    key: "landscape",
    label: "Landscape 16:9",
    width: 1920,
    height: 1080,
    aspect: 16 / 9,
  },
  vertical: {
    key: "vertical",
    label: "Vertical 9:16",
    width: 1080,
    height: 1920,
    aspect: 9 / 16,
  },
};

const cameraId = z
  .string()
  .trim()
  .min(1, "Shot id is required")
  .max(60, "Shot id is too long")
  .regex(/^[a-zA-Z0-9_-]+$/, "Shot ids may only contain letters, numbers, - and _");

/**
 * Orbit parameters around a resolved anchor. `zoom` divides the distance, so
 * zooming in never changes the anchor or the easing curve.
 */
export const CameraPoseSchema = z
  .object({
    anchor: CameraAnchorSchema.default("field"),
    /** Required when `anchor` is "marble"; ignored otherwise. */
    marbleSeedIndex: z.number().int().min(0).max(63).nullable().default(null),
    yawDeg: z.number().finite().min(-180).max(180),
    /** Degrees above the horizontal plane; 85 is effectively top-down. */
    pitchDeg: z.number().finite().min(2).max(89),
    distance: z.number().finite().min(2).max(120),
    zoom: z.number().finite().min(0.5).max(4).default(1),
    fov: z.number().finite().min(20).max(90).default(44),
    targetOffset: Vec3Schema.default({ x: 0, y: 0, z: 0 }),
  })
  .strict()
  .superRefine((pose, context) => {
    if (pose.anchor === "marble" && pose.marbleSeedIndex === null) {
      context.addIssue({
        code: "custom",
        path: ["marbleSeedIndex"],
        message: "A marble-anchored pose requires marbleSeedIndex",
      });
    }
  });

export type CameraPose = z.output<typeof CameraPoseSchema>;
export type CameraPoseInput = z.input<typeof CameraPoseSchema>;

/**
 * One shot interpolates from `from` to `to` over `durationSec`. `transition`
 * and `transitionSec` describe how the shot enters from the previous shot;
 * the first shot always cuts in.
 */
export const CameraShotSchema = z
  .object({
    id: cameraId,
    name: z.string().trim().min(1, "Shot name is required").max(60, "Shot name is too long"),
    rig: CameraRigSchema,
    durationSec: z.number().finite().min(0.5).max(60),
    easing: CameraEasingSchema.default("ease-in-out"),
    transition: CameraTransitionSchema.default("cut"),
    transitionSec: z.number().finite().min(0).max(5).default(0.6),
    from: CameraPoseSchema,
    to: CameraPoseSchema,
  })
  .strict();

export type CameraShot = z.output<typeof CameraShotSchema>;
export type CameraShotInput = z.input<typeof CameraShotSchema>;

export const CameraOverlaysSchema = z
  .object({
    title: z.boolean().default(true),
    leaderboard: z.boolean().default(true),
    eliminations: z.boolean().default(true),
  })
  .strict();

export type CameraOverlays = z.output<typeof CameraOverlaysSchema>;
export type CameraOverlaysInput = z.input<typeof CameraOverlaysSchema>;

export const CameraSequenceV1Schema = z
  .object({
    version: z.literal(1),
    aspect: CameraAspectSchema.default("landscape"),
    shots: z.array(CameraShotSchema).min(1, "A sequence needs at least one shot").max(40),
    overlays: CameraOverlaysSchema.default({ title: true, leaderboard: true, eliminations: true }),
  })
  .strict()
  .superRefine((sequence, context) => {
    const seen = new Set<string>();
    sequence.shots.forEach((shot, index) => {
      if (seen.has(shot.id)) {
        context.addIssue({
          code: "custom",
          path: ["shots", index, "id"],
          message: `Duplicate shot id "${shot.id}"`,
        });
      }
      seen.add(shot.id);
    });
  });

export type CameraSequenceV1 = z.output<typeof CameraSequenceV1Schema>;
export type CameraSequenceV1Input = z.input<typeof CameraSequenceV1Schema>;

/** Request body for saving a sequence; the API stores the canonical JSON. */
export const CameraSequenceSaveSchema = z.object({ config: CameraSequenceV1Schema }).strict();

export type CameraSequenceSave = z.output<typeof CameraSequenceSaveSchema>;
export type CameraSequenceSaveInput = z.input<typeof CameraSequenceSaveSchema>;

export const CAMERA_SEQUENCE_VERSION = 1;
