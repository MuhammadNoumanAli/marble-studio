import {
  AUDIO_SAMPLE_RATE,
  type AudioAsset,
  type RenderAudioOptions,
} from "@marble-studio/shared-types";
import {
  buildAudioTimeline,
  type AudioTimeline,
  type AudioTimelineEvent,
  type AudioRaceTiming,
} from "./timeline.js";
import type { AudioManifestParsed } from "./manifest.js";
import { DUCK_GAIN } from "./timeline.js";

export interface PreviewCue {
  id: string;
  kind: string;
  assetId: string;
  /** Seconds on the same timeline as the render page and exported mix. */
  startSec: number;
  startSample: number;
  durationSec: number;
  gain: number;
}

export interface PreviewMusicBed {
  slot: string;
  assetId: string;
  startSec: number;
  endSec: number;
  fadeInSec: number;
  fadeOutSec: number;
  gain: number;
  loop: boolean;
}

export interface PreviewSchedule {
  durationSec: number;
  hasAudio: boolean;
  cues: PreviewCue[];
  music: PreviewMusicBed[];
  ducks: Array<{ startSec: number; endSec: number }>;
}

/**
 * The WebAudio preview and the worker's FFmpeg mix both consume the same
 * timeline; this schedule is the JSON-safe projection the preview mixer uses
 * so cue times cannot drift between preview and export.
 */
export function buildPreviewSchedule(timeline: AudioTimeline): PreviewSchedule {
  return {
    durationSec: timeline.durationSec,
    hasAudio: timeline.hasAudio,
    cues: timeline.cues
      .map((cue) => ({
        id: cue.id,
        kind: cue.kind,
        assetId: cue.assetId,
        startSec: cue.startSec,
        startSample: cue.startSample,
        durationSec: cue.durationSec,
        gain: cue.gain,
      }))
      .sort((left, right) => left.startSample - right.startSample),
    music: timeline.music.map((bed) => ({
      slot: bed.slot,
      assetId: bed.assetId,
      startSec: bed.startSec,
      endSec: bed.endSec,
      fadeInSec: bed.fadeInSec,
      fadeOutSec: bed.fadeOutSec,
      gain: bed.gain,
      loop: bed.loop,
    })),
    ducks: timeline.ducks.map((window) => ({ startSec: window.startSec, endSec: window.endSec })),
  };
}

export function buildPreviewScheduleForJob(input: {
  result: AudioRaceTiming;
  events: readonly AudioTimelineEvent[];
  options: RenderAudioOptions;
  manifest: AudioManifestParsed;
}): { timeline: AudioTimeline; schedule: PreviewSchedule } {
  const timeline = buildAudioTimeline(input);
  return { timeline, schedule: buildPreviewSchedule(timeline) };
}

/** Linear music ducking gain at a timeline position (for preview mixing). */
export function duckGainAt(schedule: Pick<PreviewSchedule, "ducks">, timeSec: number): number {
  let gain = 1;
  for (const window of schedule.ducks) {
    if (timeSec >= window.startSec && timeSec < window.endSec) {
      gain = Math.min(gain, DUCK_GAIN);
    }
  }
  return gain;
}

export interface MixSummary {
  durationSec: number;
  sampleRate: number;
  totalSamples: number;
  musicTracks: string[];
  cueCount: number;
  cueSamples: Array<{ kind: string; tick: number; startSample: number; gain: number }>;
  duckCount: number;
}

/** Compact, log-friendly summary written to the job log and manifest. */
export function summarizeTimeline(timeline: AudioTimeline): MixSummary {
  return {
    durationSec: timeline.durationSec,
    sampleRate: timeline.sampleRate,
    totalSamples: timeline.totalSamples,
    musicTracks: timeline.music.map((bed) => `${bed.slot}:${bed.assetId}`),
    cueCount: timeline.cues.length,
    cueSamples: timeline.cues.map((cue) => ({
      kind: cue.kind,
      tick: cue.tick,
      startSample: cue.startSample,
      gain: Math.round(cue.gain * 1000) / 1000,
    })),
    duckCount: timeline.ducks.length,
  };
}

export const PREVIEW_SAMPLE_RATE = AUDIO_SAMPLE_RATE;

export type PreviewAssetLookup = (assetId: string) => AudioAsset | undefined;
