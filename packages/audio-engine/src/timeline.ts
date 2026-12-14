import {
  AUDIO_CHANNELS,
  AUDIO_LOUDNESS_TARGET_LUFS,
  AUDIO_LRA,
  AUDIO_SAMPLE_RATE,
  AUDIO_TRUE_PEAK_DB,
  type AudioAsset,
  type RenderAudioOptions,
} from "@marble-studio/shared-types";
import {
  AudioPlanError,
  resolveAudioPlan,
  type AudioManifestParsed,
  type ResolvedAudioPlan,
} from "./manifest.js";

/** The trace stores simulation events at 60 ticks per second (docs/08 §8.5.9). */
export const AUDIO_TICKS_PER_SECOND = 60;

export const INTRO_FADE_IN_SEC = 0.4;
export const OUTRO_FADE_OUT_SEC = 1.4;
export const BED_FADE_OUT_SEC = 0.3;
export const DUCK_GAIN = 0.35;

export interface AudioTimelineEvent {
  tick: number;
  type: string;
  participantId?: string;
  seedIndex?: number;
  round?: number;
  data?: Record<string, unknown>;
}

export interface AudioRaceTiming {
  durationTicks: number;
  raceStartTick: number;
  countdownTicks?: number;
}

export type MusicSlot = "intro" | "race" | "outro";

export type AudioCueKind =
  "countdown" | "go" | "elimination" | "finish" | "winner" | "celebration" | "click";

export interface MusicBed {
  slot: MusicSlot;
  assetId: string;
  startTick: number;
  endTick: number;
  startSec: number;
  endSec: number;
  startSample: number;
  endSample: number;
  fadeInSec: number;
  fadeOutSec: number;
  /** Linear gain applied before ducking. */
  gain: number;
  loop: boolean;
}

export interface AudioCue {
  id: string;
  kind: AudioCueKind;
  eventType: string;
  tick: number;
  startSec: number;
  /** Exact sample at 48 kHz: `round(tick / 60 * 48000)` = `tick * 800`. */
  startSample: number;
  assetId: string;
  gain: number;
  durationSec: number;
  /** True when this cue ducks the music bed (announcements). */
  duck: boolean;
  participantId: string | null;
  seedIndex: number | null;
  round: number | null;
}

export interface DuckWindow {
  kind: AudioCueKind;
  startSec: number;
  endSec: number;
  startSample: number;
  endSample: number;
}

export interface AudioTimeline {
  sampleRate: number;
  channels: number;
  durationTicks: number;
  durationSec: number;
  totalSamples: number;
  hasAudio: boolean;
  musicEnabled: boolean;
  sfxEnabled: boolean;
  music: MusicBed[];
  cues: AudioCue[];
  ducks: DuckWindow[];
  loudness: {
    targetLufs: number;
    truePeakDb: number;
    lra: number;
  };
}

export interface BuildTimelineInput {
  result: AudioRaceTiming;
  events: readonly AudioTimelineEvent[];
  options: RenderAudioOptions;
  manifest: AudioManifestParsed;
}

/** Sample index for a simulation tick at the fixed 48 kHz audio rate. */
export function tickToAudioSample(tick: number): number {
  return Math.round((tick * AUDIO_SAMPLE_RATE) / AUDIO_TICKS_PER_SECOND);
}

export function audioSampleToSec(sample: number): number {
  return sample / AUDIO_SAMPLE_RATE;
}

function musicBed(
  slot: MusicSlot,
  asset: AudioAsset,
  startTick: number,
  endTick: number,
  gain: number,
  fadeInSec: number,
  fadeOutSec: number,
): MusicBed {
  const startSample = Math.max(0, tickToAudioSample(startTick));
  const endSample = Math.max(startSample, tickToAudioSample(endTick));
  const lengthSec = (endSample - startSample) / AUDIO_SAMPLE_RATE;
  return {
    slot,
    assetId: asset.id,
    startTick,
    endTick,
    startSec: startSample / AUDIO_SAMPLE_RATE,
    endSec: endSample / AUDIO_SAMPLE_RATE,
    startSample,
    endSample,
    fadeInSec: Math.min(Math.max(0, fadeInSec), lengthSec / 2),
    fadeOutSec: Math.min(Math.max(0, fadeOutSec), lengthSec / 2),
    gain: Math.max(0, Math.min(1, gain)),
    loop: asset.durationSec < lengthSec - 0.05,
  };
}

function buildMusicBeds(
  plan: ResolvedAudioPlan,
  options: RenderAudioOptions,
  durationTicks: number,
  raceStartTick: number,
): MusicBed[] {
  if (!plan.music) {
    return [];
  }
  const totalTicks = durationTicks;
  const raceStart = Math.max(0, Math.min(totalTicks, raceStartTick));
  const beds: MusicBed[] = [];
  const gain = options.musicVolume;

  const introTicks = raceStart;
  const introPlayable = introTicks / 60 >= 0.25;
  if (introPlayable) {
    beds.push(
      musicBed("intro", plan.music.intro, 0, introTicks, gain, INTRO_FADE_IN_SEC, BED_FADE_OUT_SEC),
    );
  }

  // The outro card occupies the final seconds of the video, matching the
  // overlay's outro window. Both use the same boundary so music and visuals
  // change together.
  const outroLengthTicks = Math.min(
    Math.round(plan.music.outro.durationSec * AUDIO_TICKS_PER_SECOND),
    Math.max(0, totalTicks - raceStart),
    Math.round(
      Math.max(2, Math.min(8, (totalTicks - raceStart) / 60 / 4)) * AUDIO_TICKS_PER_SECOND,
    ),
  );
  const outroStart = Math.max(raceStart, totalTicks - outroLengthTicks);
  const raceBedStart = introPlayable ? raceStart : 0;
  if (outroStart > raceBedStart + 1) {
    beds.push(
      musicBed("race", plan.music.race, raceBedStart, outroStart, gain, 0.2, BED_FADE_OUT_SEC),
    );
  }
  if (totalTicks > outroStart + 1 && totalTicks / 60 >= 0.25) {
    beds.push(
      musicBed("outro", plan.music.outro, outroStart, totalTicks, gain, 0.3, OUTRO_FADE_OUT_SEC),
    );
  }
  if (beds.length === 0) {
    beds.push(
      musicBed("race", plan.music.race, 0, totalTicks, gain, INTRO_FADE_IN_SEC, OUTRO_FADE_OUT_SEC),
    );
  }
  return beds;
}

function announcementDuckSeconds(kind: AudioCueKind, assetDurationSec: number): number {
  if (kind === "winner" || kind === "celebration") {
    return Math.min(2.5, assetDurationSec);
  }
  if (kind === "elimination" || kind === "finish") {
    return Math.min(0.8, assetDurationSec);
  }
  return 0;
}

function buildCues(
  plan: ResolvedAudioPlan,
  options: RenderAudioOptions,
  events: readonly AudioTimelineEvent[],
  durationTicks: number,
): { cues: AudioCue[]; ducks: DuckWindow[] } {
  if (!plan.sfx) {
    return { cues: [], ducks: [] };
  }
  const totalSamples = tickToAudioSample(durationTicks);
  const ordered = events
    .map((event, order) => ({ event, order }))
    .sort((left, right) => left.event.tick - right.event.tick || left.order - right.order)
    .map((entry) => entry.event);

  const cues: AudioCue[] = [];
  const seen = new Set<string>();
  const push = (
    kind: AudioCueKind,
    eventType: string,
    tick: number,
    asset: AudioAsset,
    gainMultiplier: number,
    source: AudioTimelineEvent,
  ): void => {
    if (tick < 0 || tick > durationTicks) {
      return;
    }
    const key = `${kind}:${tick}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    const startSample = tickToAudioSample(tick);
    cues.push({
      id: key,
      kind,
      eventType,
      tick,
      startSec: startSample / AUDIO_SAMPLE_RATE,
      startSample,
      assetId: asset.id,
      gain: Math.max(0, Math.min(1, options.sfxVolume * gainMultiplier)),
      durationSec: asset.durationSec,
      duck:
        kind === "elimination" || kind === "finish" || kind === "winner" || kind === "celebration",
      participantId: source.participantId ?? null,
      seedIndex: source.seedIndex ?? null,
      round: source.round ?? null,
    });
  };

  for (let index = 0; index < ordered.length; index += 1) {
    const event = ordered[index]!;
    switch (event.type) {
      case "race.countdown": {
        // Derive one beep per remaining second before the matching start.
        const start = ordered
          .slice(index + 1)
          .find((candidate) => candidate.type === "race.start" && candidate.tick >= event.tick);
        if (!start) {
          push("countdown", event.type, event.tick, plan.sfx.countdown, 0.85, event);
          break;
        }
        const span = start.tick - event.tick;
        const seconds = Math.max(1, Math.ceil(span / AUDIO_TICKS_PER_SECOND));
        for (let step = 0; step < seconds; step += 1) {
          const tick = event.tick + step * AUDIO_TICKS_PER_SECOND;
          if (tick < start.tick) {
            push("countdown", event.type, tick, plan.sfx.countdown, 0.85, event);
          }
        }
        break;
      }
      case "race.start":
        push("go", event.type, event.tick, plan.sfx.go, 1, event);
        break;
      case "elimination":
        push("elimination", event.type, event.tick, plan.sfx.elimination, 0.85, event);
        break;
      case "finish":
        push("finish", event.type, event.tick, plan.sfx.finish, 1, event);
        break;
      case "winner":
        push("winner", event.type, event.tick, plan.sfx.winner, 1, event);
        break;
      case "celebration":
        push("celebration", event.type, event.tick, plan.sfx.celebration, 0.9, event);
        break;
      default:
        break;
    }
  }

  const ducks: DuckWindow[] = [];
  if (options.ducking) {
    const durationSec = durationTicks / AUDIO_TICKS_PER_SECOND;
    for (const cue of cues) {
      if (!cue.duck) {
        continue;
      }
      const tail = announcementDuckSeconds(cue.kind, cue.durationSec);
      const endSec = Math.min(durationSec, cue.startSec + tail);
      if (endSec <= cue.startSec) {
        continue;
      }
      ducks.push({
        kind: cue.kind,
        startSec: cue.startSec,
        endSec,
        startSample: cue.startSample,
        endSample: Math.min(totalSamples, Math.round(endSec * AUDIO_SAMPLE_RATE)),
      });
    }
  }
  return { cues, ducks };
}

export function buildTimelineFromPlan(input: {
  result: AudioRaceTiming;
  events: readonly AudioTimelineEvent[];
  options: RenderAudioOptions;
  plan: ResolvedAudioPlan;
}): AudioTimeline {
  const durationTicks = Math.max(1, Math.round(input.result.durationTicks));
  const raceStartTick = Math.max(0, Math.round(input.result.raceStartTick));
  const totalSamples = tickToAudioSample(durationTicks);
  const durationSec = durationTicks / AUDIO_TICKS_PER_SECOND;
  const music = input.plan.music
    ? buildMusicBeds(input.plan, input.options, durationTicks, raceStartTick)
    : [];
  const { cues, ducks } = input.plan.sfx
    ? buildCues(input.plan, input.options, input.events, durationTicks)
    : { cues: [], ducks: [] };
  return {
    sampleRate: AUDIO_SAMPLE_RATE,
    channels: AUDIO_CHANNELS,
    durationTicks,
    durationSec,
    totalSamples,
    hasAudio: input.plan.enabled,
    musicEnabled: input.plan.musicEnabled,
    sfxEnabled: input.plan.sfxEnabled,
    music,
    cues,
    ducks,
    loudness: {
      targetLufs: AUDIO_LOUDNESS_TARGET_LUFS,
      truePeakDb: AUDIO_TRUE_PEAK_DB,
      lra: AUDIO_LRA,
    },
  };
}

export function buildAudioTimeline(input: BuildTimelineInput): AudioTimeline {
  const plan = resolveAudioPlan(input.manifest, input.options);
  return buildTimelineFromPlan({ ...input, plan });
}

/**
 * Builds a cue-only timeline for the G8.3 click-cue fixture: silent except for
 * a click at each requested tick. `loudnorm` is applied by the caller like a
 * real export unless disabled for measurement.
 */
export function buildClickTimeline(options: {
  durationTicks: number;
  cueTicks: readonly number[];
  clickAsset: AudioAsset;
  gain?: number;
}): AudioTimeline {
  const durationTicks = Math.max(1, Math.round(options.durationTicks));
  const totalSamples = tickToAudioSample(durationTicks);
  const gain = options.gain ?? 0.9;
  const cues: AudioCue[] = [...new Set(options.cueTicks)]
    .filter((tick) => tick >= 0 && tick <= durationTicks)
    .sort((left, right) => left - right)
    .map((tick) => {
      const startSample = tickToAudioSample(tick);
      return {
        id: `click:${tick}`,
        kind: "click" as const,
        eventType: "fixture.click",
        tick,
        startSec: startSample / AUDIO_SAMPLE_RATE,
        startSample,
        assetId: options.clickAsset.id,
        gain,
        durationSec: options.clickAsset.durationSec,
        duck: false,
        participantId: null,
        seedIndex: null,
        round: null,
      };
    });
  return {
    sampleRate: AUDIO_SAMPLE_RATE,
    channels: AUDIO_CHANNELS,
    durationTicks,
    durationSec: durationTicks / AUDIO_TICKS_PER_SECOND,
    totalSamples,
    hasAudio: cues.length > 0,
    musicEnabled: false,
    sfxEnabled: true,
    music: [],
    cues,
    ducks: [],
    loudness: {
      targetLufs: AUDIO_LOUDNESS_TARGET_LUFS,
      truePeakDb: AUDIO_TRUE_PEAK_DB,
      lra: AUDIO_LRA,
    },
  };
}

export function assertTimeline(timeline: AudioTimeline): void {
  if (timeline.totalSamples !== tickToAudioSample(timeline.durationTicks)) {
    throw new AudioPlanError("AUDIO_TIMELINE_INVALID", "Timeline sample count is inconsistent");
  }
}
