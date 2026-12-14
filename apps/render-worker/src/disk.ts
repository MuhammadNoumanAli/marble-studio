import { statfs } from "node:fs/promises";
import { RENDER_PRESETS } from "@marble-studio/shared-types";
import { MediaError } from "./media/ffmpeg.js";

const GB = 1_000_000_000;
const BYTES_PER_BIT = 1 / 8;
const AUDIO_BITS_PER_SECOND = 192_000;
const PEAK_MARGIN = 1.1;
const PEAK_PREFLIGHT_FACTOR = 1.5;

export interface DiskSpace {
  freeBytes: number;
  totalBytes: number;
}

/** Measures free space on the storage volume (phase-based, never per frame). */
export async function readDiskSpace(dir: string): Promise<DiskSpace> {
  const stats = await statfs(dir);
  const blockSize = Number(stats.bsize);
  const freeBytes = Number(stats.bavail) * blockSize;
  const totalBytes = Number(stats.blocks) * blockSize;
  if (!Number.isFinite(freeBytes) || !Number.isFinite(totalBytes)) {
    throw new MediaError(
      "DISK_CHECK_FAILED",
      `The storage volume at ${dir} reported no free space`,
    );
  }
  return { freeBytes, totalBytes };
}

/**
 * Estimated peak for the H.264 path (docs/08 §8.10): video segments plus the
 * final MP4, the mixed audio WAV and a 10 % margin. The trace already exists
 * and is not regenerated.
 */
export function estimatePeakBytes(options: {
  preset: string;
  durationSec: number;
  audioEnabled: boolean;
}): number {
  const preset = RENDER_PRESETS[options.preset as keyof typeof RENDER_PRESETS];
  const videoBitrate = preset?.videoBitrate ?? 8_000_000;
  const seconds = Math.max(0, options.durationSec);
  const videoBytes = videoBitrate * BYTES_PER_BIT * seconds;
  const audioBytes = options.audioEnabled ? AUDIO_BITS_PER_SECOND * BYTES_PER_BIT * seconds : 0;
  return Math.round((videoBytes * 2 + audioBytes) * PEAK_MARGIN);
}

export function preflightRequirementBytes(options: {
  minFreeGb: number;
  preset: string;
  durationSec: number;
  audioEnabled: boolean;
}): number {
  const floor = options.minFreeGb * GB;
  const peak = estimatePeakBytes(options);
  return Math.max(floor, Math.round(peak * PEAK_PREFLIGHT_FACTOR));
}

function gb(bytes: number): string {
  return (bytes / GB).toFixed(2);
}

/** Claim-time pre-flight: RENDER_MIN_FREE_GB or 1.5× the estimated peak. */
export async function assertPreflightDisk(
  dir: string,
  options: {
    minFreeGb: number;
    preset: string;
    durationSec: number;
    audioEnabled: boolean;
  },
): Promise<DiskSpace> {
  const required = preflightRequirementBytes(options);
  const space = await measureOrThrow(dir);
  if (space.freeBytes < required) {
    throw new MediaError(
      "DISK_LOW",
      `Rendering needs at least ${gb(required)} GB free (${gb(options.minFreeGb)} GB floor or 1.5× estimated peak); ${gb(space.freeBytes)} GB is available. Free space on the storage volume and retry.`,
    );
  }
  return space;
}

/** Hard floor check during capture and before muxing. */
export async function assertDiskFloor(dir: string, floorGb: number): Promise<DiskSpace> {
  const required = floorGb * GB;
  const space = await measureOrThrow(dir);
  if (space.freeBytes < required) {
    throw new MediaError(
      "DISK_LOW",
      `Free space ${gb(space.freeBytes)} GB is below the ${floorGb} GB render floor. Free space on the storage volume and retry.`,
    );
  }
  return space;
}

async function measureOrThrow(dir: string): Promise<DiskSpace> {
  try {
    return await readDiskSpace(dir);
  } catch (error) {
    if (error instanceof MediaError) {
      throw error;
    }
    throw new MediaError(
      "DISK_CHECK_FAILED",
      `The storage volume at ${dir} could not be measured: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
