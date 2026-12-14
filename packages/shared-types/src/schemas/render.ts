import { z } from "zod";
import type { RenderJobType as RenderJobTypeValue } from "../enums.js";
import type { CameraAspectSchema } from "./camera.js";
import { HexSeedSchema, IdSchema } from "./common.js";

/**
 * Render jobs are queued by the API and executed by the single render worker.
 * Presets are fixed here so the production UI, job validation and FFmpeg
 * arguments cannot disagree about resolution, FPS or bitrate.
 */

export const RENDER_PRESET_KEYS = ["DRAFT", "STANDARD", "FINAL", "SHORTS"] as const;

export const RenderPresetSchema = z.enum(RENDER_PRESET_KEYS);
export type RenderPreset = z.output<typeof RenderPresetSchema>;

export const RENDER_JOB_TYPES = ["LONG_FORM", "SHORTS"] as const;

export const RenderJobTypeSchema = z.enum(RENDER_JOB_TYPES);

export interface RenderPresetDefinition {
  key: RenderPreset;
  label: string;
  width: number;
  height: number;
  fps: number;
  /** Video bitrate used by the JPEG encoder path. */
  videoBitrate: number;
  aspect: z.output<typeof CameraAspectSchema>;
  type: RenderJobTypeValue;
}

export const RENDER_PRESETS: Readonly<Record<RenderPreset, RenderPresetDefinition>> = {
  DRAFT: {
    key: "DRAFT",
    label: "Draft 720p30",
    width: 1280,
    height: 720,
    fps: 30,
    videoBitrate: 5_000_000,
    aspect: "landscape",
    type: "LONG_FORM",
  },
  STANDARD: {
    key: "STANDARD",
    label: "Standard 1080p30",
    width: 1920,
    height: 1080,
    fps: 30,
    videoBitrate: 10_000_000,
    aspect: "landscape",
    type: "LONG_FORM",
  },
  FINAL: {
    key: "FINAL",
    label: "Final 1080p60",
    width: 1920,
    height: 1080,
    fps: 60,
    videoBitrate: 14_000_000,
    aspect: "landscape",
    type: "LONG_FORM",
  },
  SHORTS: {
    key: "SHORTS",
    label: "Shorts 1080×1920 60",
    width: 1080,
    height: 1920,
    fps: 60,
    videoBitrate: 14_000_000,
    aspect: "vertical",
    type: "SHORTS",
  },
};

export const RENDER_JOB_STATUSES = [
  "QUEUED",
  "PREPARING",
  "RENDERING",
  "MUXING",
  "COMPLETED",
  "CANCELLING",
  "CANCELLED",
  "FAILED",
] as const;

export const RenderJobStatusSchema = z.enum(RENDER_JOB_STATUSES);

/** Statuses that occupy the single render slot. */
export const ACTIVE_RENDER_STATUSES = [
  "QUEUED",
  "PREPARING",
  "RENDERING",
  "MUXING",
  "CANCELLING",
] as const;

export function isActiveRenderStatus(status: string): boolean {
  return (ACTIVE_RENDER_STATUSES as readonly string[]).includes(status);
}

export const RenderJobCreateSchema = z
  .object({
    runId: IdSchema.optional(),
    preset: RenderPresetSchema.default("DRAFT"),
    /** Optional override; the preset owns it unless explicitly supplied. */
    type: RenderJobTypeSchema.optional(),
  })
  .strict();

export type RenderJobCreateInput = z.input<typeof RenderJobCreateSchema>;
export type RenderJobCreate = z.output<typeof RenderJobCreateSchema>;

/** Normalizes a create request: SHORTS always wins and forces vertical. */
export function resolveRenderSettings(input: {
  preset: RenderPreset;
  type?: RenderJobTypeValue | undefined;
}): RenderPresetDefinition {
  const preset = RENDER_PRESETS[input.preset];
  if (input.type === undefined || input.type === preset.type) {
    return preset;
  }
  if (input.type === "SHORTS") {
    return RENDER_PRESETS.SHORTS;
  }
  // A long-form request cannot keep the vertical Shorts geometry.
  return RENDER_PRESETS.STANDARD;
}

export const RenderExportSchema = z
  .object({
    relativePath: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .regex(/^exports\/[a-zA-Z0-9._/-]+$/, "Export paths live below exports/")
      .refine((value) => !value.includes(".."), "Export paths may not traverse"),
    bytes: z.number().int().positive(),
    checksum: z.string().regex(/^[0-9a-f]{64}$/),
    durationSec: z.number().finite().positive(),
    width: z.number().int().min(16).max(7680),
    height: z.number().int().min(16).max(7680),
    fps: z.number().int().min(1).max(120),
    format: z.literal("mp4"),
  })
  .strict();

export type RenderExport = z.output<typeof RenderExportSchema>;

/** Worker status reports; terminal states cannot be overwritten. */
export const RenderWorkerStatusSchema = z
  .object({
    workerId: z.string().trim().min(1).max(120),
    status: z.enum(["PREPARING", "RENDERING", "MUXING", "COMPLETED", "CANCELLED", "FAILED"]),
    stage: z.string().trim().max(120).optional(),
    progress: z.number().finite().min(0).max(1).optional(),
    errorMessage: z.string().trim().max(4000).optional(),
    logsPath: z.string().trim().max(300).optional(),
    output: RenderExportSchema.optional(),
  })
  .strict();

export type RenderWorkerStatus = z.output<typeof RenderWorkerStatusSchema>;

export const RenderHeartbeatSchema = z
  .object({
    workerId: z.string().trim().min(1).max(120),
    stage: z.string().trim().max(120).optional(),
    progress: z.number().finite().min(0).max(1).optional(),
  })
  .strict();

export type RenderHeartbeat = z.output<typeof RenderHeartbeatSchema>;

export const RenderClaimSchema = z
  .object({
    workerId: z.string().trim().min(1).max(120),
    /** Protocol version of the worker; recorded for diagnostics. */
    protocolVersion: z.number().int().min(1).max(100).default(1),
  })
  .strict();

export type RenderClaim = z.output<typeof RenderClaimSchema>;

export const RenderJobLogSchema = z
  .object({
    workerId: z.string().trim().min(1).max(120),
    line: z.string().max(2000),
  })
  .strict();

export type RenderJobLog = z.output<typeof RenderJobLogSchema>;

/** Expected output frames from snapshot count, interval and FPS (docs/08 §8.5.9). */
export function expectedRenderFrames(
  snapshotCount: number,
  snapshotIntervalTicks: number,
  fps: number,
): number {
  if (!Number.isFinite(snapshotCount) || snapshotCount <= 0) {
    throw new RangeError("snapshotCount must be positive");
  }
  if (!Number.isFinite(snapshotIntervalTicks) || snapshotIntervalTicks <= 0) {
    throw new RangeError("snapshotIntervalTicks must be positive");
  }
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new RangeError("fps must be positive");
  }
  return Math.max(1, Math.round((snapshotCount * snapshotIntervalTicks * fps) / 60));
}

/** Trace URL/render payloads carry the run checksum as an opaque ETag. */
export const TraceTokenQuerySchema = z.object({ token: z.string().min(32).max(128) });

/** Seeds are carried unchanged so a claim payload can be replayed. */
export const RenderClaimRunSchema = z
  .object({
    id: IdSchema,
    seed: HexSeedSchema,
    traceChecksum: z.string().regex(/^[0-9a-f]{64}$/),
    traceBytes: z.number().int().positive(),
    snapshotCount: z.number().int().positive(),
    snapshotIntervalTicks: z.number().int().positive(),
    durationTicks: z.number().int().positive(),
    expectedFrames: z.number().int().positive(),
  })
  .strict();

export type RenderClaimRun = z.output<typeof RenderClaimRunSchema>;
