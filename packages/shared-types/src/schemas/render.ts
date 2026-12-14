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

/**
 * Overlay switches applied by the render page and persisted with the job.
 * They default on so a job created without options keeps the Phase 7 overlays
 * and gains labels, winner celebration and intro/outro cards.
 */
export const RenderOverlayOptionsSchema = z
  .object({
    title: z.boolean().default(true),
    leaderboard: z.boolean().default(true),
    eliminations: z.boolean().default(true),
    labels: z.boolean().default(true),
    winner: z.boolean().default(true),
    intro: z.boolean().default(true),
    outro: z.boolean().default(true),
  })
  .strict();

export type RenderOverlayOptions = z.output<typeof RenderOverlayOptionsSchema>;
export type RenderOverlayOptionsInput = z.input<typeof RenderOverlayOptionsSchema>;

export const DEFAULT_RENDER_OVERLAY_OPTIONS: Readonly<RenderOverlayOptions> = {
  title: true,
  leaderboard: true,
  eliminations: true,
  labels: true,
  winner: true,
  intro: true,
  outro: true,
};

/**
 * Audio selection for a render. Music and SFX can be muted independently; when
 * both are off the export has no audio stream at all. Null track ids resolve
 * to the catalog's default licensed track for that slot.
 */
export const RenderAudioOptionsSchema = z
  .object({
    music: z.boolean().default(true),
    sfx: z.boolean().default(true),
    introTrackId: z.string().trim().min(1).max(80).nullable().default(null),
    raceTrackId: z.string().trim().min(1).max(80).nullable().default(null),
    outroTrackId: z.string().trim().min(1).max(80).nullable().default(null),
    musicVolume: z.number().finite().min(0).max(1).default(0.55),
    sfxVolume: z.number().finite().min(0).max(1).default(0.8),
    ducking: z.boolean().default(true),
  })
  .strict();

export type RenderAudioOptions = z.output<typeof RenderAudioOptionsSchema>;
export type RenderAudioOptionsInput = z.input<typeof RenderAudioOptionsSchema>;

export const DEFAULT_RENDER_AUDIO_OPTIONS: Readonly<RenderAudioOptions> = {
  music: true,
  sfx: true,
  introTrackId: null,
  raceTrackId: null,
  outroTrackId: null,
  musicVolume: 0.55,
  sfxVolume: 0.8,
  ducking: true,
};

/** Optional human-friendly download base name; never a path. */
export const RenderFilenameSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9._ -]*$/,
    "Filenames may contain letters, numbers, spaces, dots, dashes and underscores",
  )
  .refine((value) => !value.includes(".."), "Filenames may not contain '..'");

export const RenderJobOptionsSchema = z
  .object({
    overlays: RenderOverlayOptionsSchema.prefault({}),
    audio: RenderAudioOptionsSchema.prefault({}),
    filename: RenderFilenameSchema.nullable().default(null),
  })
  .strict();

export type RenderJobOptions = z.output<typeof RenderJobOptionsSchema>;
export type RenderJobOptionsInput = z.input<typeof RenderJobOptionsSchema>;

export const DEFAULT_RENDER_JOB_OPTIONS: Readonly<RenderJobOptions> = {
  overlays: DEFAULT_RENDER_OVERLAY_OPTIONS,
  audio: DEFAULT_RENDER_AUDIO_OPTIONS,
  filename: null,
};

/** Canonicalizes stored or partial options; unknown keys are rejected. */
export function normalizeRenderJobOptions(
  input: RenderJobOptionsInput | null | undefined,
): RenderJobOptions {
  return RenderJobOptionsSchema.parse(input ?? {});
}

/** Parses options stored in `RenderJob.optionsJson`. */
export function parseStoredRenderJobOptions(json: string | null | undefined): RenderJobOptions {
  if (!json) {
    return DEFAULT_RENDER_JOB_OPTIONS as RenderJobOptions;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return DEFAULT_RENDER_JOB_OPTIONS as RenderJobOptions;
  }
  return RenderJobOptionsSchema.parse(raw);
}

/** True when the job's options request an audio track at all. */
export function renderJobHasAudio(options: RenderJobOptions): boolean {
  return options.audio.music || options.audio.sfx;
}

export const RenderJobCreateSchema = z
  .object({
    runId: IdSchema.optional(),
    preset: RenderPresetSchema.default("DRAFT"),
    /** Optional override; the preset owns it unless explicitly supplied. */
    type: RenderJobTypeSchema.optional(),
    /** Optional Phase 8 options; omitted means the documented defaults. */
    options: RenderJobOptionsSchema.optional(),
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
