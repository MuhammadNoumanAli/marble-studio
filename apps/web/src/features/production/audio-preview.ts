import {
  DUCK_GAIN,
  buildAudioTimeline,
  buildPreviewSchedule,
  parseAudioManifest,
  summarizeTimeline,
  type AudioManifestParsed,
  type AudioTimelineEvent,
  type MixSummary,
  type PreviewMusicBed,
  type PreviewSchedule,
} from "@marble-studio/audio-engine";
import type { AudioCatalogView, RenderAudioOptions } from "@marble-studio/shared-types";

export interface PreviewMixState {
  musicMuted: boolean;
  sfxMuted: boolean;
  musicSolo: boolean;
  sfxSolo: boolean;
}

export const DEFAULT_PREVIEW_MIX: Readonly<PreviewMixState> = {
  musicMuted: false,
  sfxMuted: false,
  musicSolo: false,
  sfxSolo: false,
};

/** Preview-only bus state; solo wins over mute only for the soloed bus. */
export function busAudible(mix: PreviewMixState): { music: boolean; sfx: boolean } {
  const solo = mix.musicSolo || mix.sfxSolo;
  return {
    music: !mix.musicMuted && (!solo || mix.musicSolo),
    sfx: !mix.sfxMuted && (!solo || mix.sfxSolo),
  };
}

/** Linear fade envelope times bed gain at `localSec` into the bed (0..length). */
export function musicFadeGain(bed: PreviewMusicBed, localSec: number): number {
  const length = Math.max(0, bed.endSec - bed.startSec);
  if (length <= 0 || localSec < 0 || localSec > length) {
    return 0;
  }
  let envelope = 1;
  if (bed.fadeInSec > 0.001 && localSec < bed.fadeInSec) {
    envelope = Math.min(envelope, localSec / bed.fadeInSec);
  }
  if (bed.fadeOutSec > 0.001) {
    const remaining = length - localSec;
    if (remaining < bed.fadeOutSec) {
      envelope = Math.min(envelope, Math.max(0, remaining / bed.fadeOutSec));
    }
  }
  return Math.max(0, Math.min(1, envelope)) * bed.gain;
}

export interface DuckStep {
  startSec: number;
  endSec: number;
}

/** Duck windows clipped to one music bed and merged where they overlap. */
export function duckStepsForBed(
  bed: Pick<PreviewMusicBed, "startSec" | "endSec">,
  ducks: ReadonlyArray<{ startSec: number; endSec: number }>,
): DuckStep[] {
  const steps: DuckStep[] = [];
  for (const window of ducks) {
    const startSec = Math.max(bed.startSec, window.startSec);
    const endSec = Math.min(bed.endSec, window.endSec);
    if (endSec > startSec + 0.001) {
      steps.push({ startSec, endSec });
    }
  }
  steps.sort((left, right) => left.startSec - right.startSec || left.endSec - right.endSec);
  const merged: DuckStep[] = [];
  for (const step of steps) {
    const last = merged[merged.length - 1];
    if (last && step.startSec <= last.endSec) {
      last.endSec = Math.max(last.endSec, step.endSec);
    } else {
      merged.push({ ...step });
    }
  }
  return merged;
}

/** Converts the API catalog into the manifest contract the audio engine parses. */
export function catalogToManifest(catalog: AudioCatalogView): AudioManifestParsed {
  return parseAudioManifest({
    version: 1,
    assets: catalog.assets.map((asset) => ({
      id: asset.id,
      name: asset.name,
      kind: asset.kind,
      category: asset.category,
      file: asset.file,
      durationSec: asset.durationSec,
      sampleRate: asset.sampleRate,
      channels: asset.channels,
      license: asset.license ?? null,
    })),
  });
}

export interface PreviewTimelineInput {
  result: { durationTicks: number; raceStartTick: number; countdownTicks?: number };
  events: readonly AudioTimelineEvent[];
  options: RenderAudioOptions;
  catalog: AudioCatalogView;
}

/**
 * Builds the preview schedule and mix summary from the same audio engine call
 * the worker uses, so cue sample positions match the exported mix exactly.
 */
export function buildPreviewTimeline(input: PreviewTimelineInput): {
  schedule: PreviewSchedule;
  summary: MixSummary;
} {
  const manifest = catalogToManifest(input.catalog);
  const timeline = buildAudioTimeline({
    result: input.result,
    events: input.events,
    options: input.options,
    manifest,
  });
  return {
    schedule: buildPreviewSchedule(timeline),
    summary: summarizeTimeline(timeline),
  };
}

export interface WebAudioPreviewOptions {
  catalog: AudioCatalogView;
  onEnded?: () => void;
}

/**
 * WebAudio playback of a PreviewSchedule. Music beds use a fade gain node and a
 * duck automation node per bed; cues are one-shot sources on the SFX bus. The
 * cue start time is the schedule's `startSec` (tick * 800 samples at 48 kHz).
 */
export class WebAudioPreview {
  private context: AudioContext | null = null;
  private musicBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private sources: AudioScheduledSourceNode[] = [];
  private buffers = new Map<string, AudioBuffer>();
  private urls = new Map<string, string>();
  private mix: PreviewMixState = { ...DEFAULT_PREVIEW_MIX };
  private playing = false;
  private startedAt = 0;
  private duration = 0;
  private endTimer: number | null = null;
  private generation = 0;

  constructor(private readonly options: WebAudioPreviewOptions) {
    for (const asset of options.catalog.assets) {
      this.urls.set(asset.id, asset.fileUrl);
    }
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  get elapsedSec(): number {
    if (!this.playing || !this.context) {
      return 0;
    }
    return Math.max(0, Math.min(this.duration, this.context.currentTime - this.startedAt));
  }

  get totalSec(): number {
    return this.duration;
  }

  setMix(mix: PreviewMixState): void {
    this.mix = { ...mix };
    this.applyMix();
  }

  private applyMix(): void {
    const audible = busAudible(this.mix);
    if (this.musicBus) {
      this.musicBus.gain.value = audible.music ? 1 : 0;
    }
    if (this.sfxBus) {
      this.sfxBus.gain.value = audible.sfx ? 1 : 0;
    }
  }

  private async ensureContext(): Promise<AudioContext> {
    if (!this.context) {
      const Constructor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Constructor) {
        throw new Error("This browser does not support WebAudio preview playback");
      }
      this.context = new Constructor();
      this.musicBus = this.context.createGain();
      this.sfxBus = this.context.createGain();
      this.musicBus.connect(this.context.destination);
      this.sfxBus.connect(this.context.destination);
      this.applyMix();
    }
    if (this.context.state === "suspended") {
      await this.context.resume();
    }
    return this.context;
  }

  private async loadBuffer(context: AudioContext, assetId: string): Promise<AudioBuffer> {
    const cached = this.buffers.get(assetId);
    if (cached) {
      return cached;
    }
    const url = this.urls.get(assetId) ?? `/api/audio/assets/${encodeURIComponent(assetId)}/file`;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Audio asset "${assetId}" failed to load (${response.status})`);
    }
    const buffer = await context.decodeAudioData(await response.arrayBuffer());
    this.buffers.set(assetId, buffer);
    return buffer;
  }

  async play(schedule: PreviewSchedule): Promise<void> {
    this.stop();
    if (!schedule.hasAudio) {
      return;
    }
    const generation = this.generation;
    const context = await this.ensureContext();
    if (generation !== this.generation) {
      return;
    }
    const assetIds = new Set<string>();
    for (const bed of schedule.music) {
      assetIds.add(bed.assetId);
    }
    for (const cue of schedule.cues) {
      assetIds.add(cue.assetId);
    }
    const decoded = new Map<string, AudioBuffer>();
    for (const assetId of assetIds) {
      decoded.set(assetId, await this.loadBuffer(context, assetId));
      if (generation !== this.generation) {
        return;
      }
    }

    const startAt = context.currentTime + 0.08;
    const sources: AudioScheduledSourceNode[] = [];
    for (const bed of schedule.music) {
      const buffer = decoded.get(bed.assetId);
      if (!buffer) {
        continue;
      }
      const length = bed.endSec - bed.startSec;
      if (length <= 0) {
        continue;
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = bed.loop;
      if (bed.loop) {
        source.loopEnd = buffer.duration;
      }
      const fade = context.createGain();
      const duck = context.createGain();
      source.connect(fade);
      fade.connect(duck);
      duck.connect(this.musicBus!);

      const start = startAt + bed.startSec;
      const end = startAt + bed.endSec;
      const fadeGain = fade.gain;
      fadeGain.setValueAtTime(0, start);
      if (bed.fadeInSec > 0.001) {
        fadeGain.linearRampToValueAtTime(bed.gain, start + bed.fadeInSec);
      } else {
        fadeGain.setValueAtTime(bed.gain, start);
      }
      if (bed.fadeOutSec > 0.001) {
        fadeGain.setValueAtTime(bed.gain, end - bed.fadeOutSec);
        fadeGain.linearRampToValueAtTime(0, end);
      }
      const duckGainParam = duck.gain;
      duckGainParam.setValueAtTime(1, startAt);
      for (const step of duckStepsForBed(bed, schedule.ducks)) {
        const stepStart = startAt + step.startSec;
        const stepEnd = startAt + step.endSec;
        const ramp = Math.min(0.04, (stepEnd - stepStart) / 4);
        duckGainParam.setValueAtTime(1, stepStart);
        duckGainParam.linearRampToValueAtTime(DUCK_GAIN, stepStart + ramp);
        duckGainParam.setValueAtTime(DUCK_GAIN, stepEnd - ramp);
        duckGainParam.linearRampToValueAtTime(1, stepEnd);
      }
      source.start(start, 0);
      source.stop(end + 0.02);
      sources.push(source);
    }

    for (const cue of schedule.cues) {
      const buffer = decoded.get(cue.assetId);
      if (!buffer) {
        continue;
      }
      const remaining = schedule.durationSec - cue.startSec;
      if (remaining <= 0) {
        continue;
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      const gainNode = context.createGain();
      gainNode.gain.value = cue.gain;
      source.connect(gainNode);
      gainNode.connect(this.sfxBus!);
      const start = startAt + cue.startSec;
      const end = start + Math.min(cue.durationSec, remaining, buffer.duration);
      source.start(start, 0);
      source.stop(end + 0.02);
      sources.push(source);
    }

    this.sources = sources;
    this.playing = true;
    this.startedAt = startAt;
    this.duration = schedule.durationSec;
    const delayMs = Math.max(0, (startAt - context.currentTime + schedule.durationSec) * 1000) + 25;
    this.endTimer = window.setTimeout(() => {
      if (!this.playing || generation !== this.generation) {
        return;
      }
      this.stop();
      this.options.onEnded?.();
    }, delayMs);
  }

  stop(): void {
    this.generation += 1;
    if (this.endTimer !== null) {
      window.clearTimeout(this.endTimer);
      this.endTimer = null;
    }
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        // The source already ended.
      }
      try {
        source.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    this.sources = [];
    this.playing = false;
  }

  dispose(): void {
    this.stop();
    const context = this.context;
    this.context = null;
    this.musicBus = null;
    this.sfxBus = null;
    if (context) {
      void context.close().catch(() => undefined);
    }
  }
}
