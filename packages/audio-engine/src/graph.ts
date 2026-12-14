import { AUDIO_SAMPLE_RATE, type AudioAsset } from "@marble-studio/shared-types";
import {
  DUCK_GAIN,
  type AudioCue,
  type AudioTimeline,
  type DuckWindow,
  type MusicBed,
} from "./timeline.js";

export interface MixGraphInput {
  file: string;
  loop: boolean;
}

export interface MixGraph {
  inputs: MixGraphInput[];
  filterGraph: string;
  outputLabel: string;
}

export interface MixGraphOptions {
  /** Applies the -14 LUFS / -1.5 dBTP loudness pass (default true). */
  loudnorm?: boolean;
}

function seconds(value: number): string {
  return value.toFixed(6);
}

function duckExpression(ducks: readonly DuckWindow[], bed: MusicBed): string | null {
  const overlaps = ducks.filter(
    (window) => window.endSec > bed.startSec + 0.001 && window.startSec < bed.endSec - 0.001,
  );
  if (overlaps.length === 0) {
    return null;
  }
  const reduction = (1 - DUCK_GAIN).toFixed(4);
  const terms = overlaps.map(
    (window) =>
      `-${reduction}*between(t,${seconds(Math.max(window.startSec, bed.startSec))},${seconds(
        Math.min(window.endSec, bed.endSec),
      )})`,
  );
  return `max(0,min(1,1${terms.join("")}))`;
}

function musicBedChain(
  inputIndex: number,
  bed: MusicBed,
  label: string,
  ducks: readonly DuckWindow[],
): string {
  const length = Math.max(0.001, bed.endSec - bed.startSec);
  const chain: string[] = [
    `[${inputIndex}:a]aresample=${AUDIO_SAMPLE_RATE}`,
    `aformat=sample_fmts=fltp:sample_rates=${AUDIO_SAMPLE_RATE}:channel_layouts=stereo`,
    `atrim=start=0:end=${seconds(length)}`,
    "asetpts=PTS-STARTPTS",
  ];
  if (bed.fadeInSec > 0.001) {
    chain.push(`afade=t=in:st=0:d=${seconds(bed.fadeInSec)}`);
  }
  if (bed.fadeOutSec > 0.001) {
    const start = Math.max(0, length - bed.fadeOutSec);
    chain.push(`afade=t=out:st=${seconds(start)}:d=${seconds(bed.fadeOutSec)}`);
  }
  chain.push(`volume=${bed.gain.toFixed(4)}`);
  chain.push(`adelay=${bed.startSample}S:all=1`);
  const duck = duckExpression(ducks, bed);
  if (duck) {
    // Evaluated per frame after adelay so the expression's `t` is the global
    // video timeline in seconds.
    chain.push(`volume='${duck}':eval=frame`);
  }
  return `${chain.join(",")}[${label}]`;
}

function cueChain(sourceLabel: string, cue: AudioCue, label: string, durationSec: number): string {
  const remaining = Math.max(0, durationSec - cue.startSec);
  const length = Math.max(0.001, Math.min(cue.durationSec, remaining));
  const chain = [
    `atrim=start=0:end=${seconds(length)}`,
    "asetpts=PTS-STARTPTS",
    `volume=${cue.gain.toFixed(4)}`,
    `adelay=${cue.startSample}S:all=1`,
  ];
  // A split output is referenced as `[xN]` and needs no separator; a filter
  // prefix (`...aformat=...`) must be comma-joined to the first cue filter.
  const separator = sourceLabel.endsWith("]") ? "" : ",";
  return `${sourceLabel}${separator}${chain.join(",")}[${label}]`;
}

/**
 * Builds the FFmpeg filter graph for a mixed audio track (docs/05 §K, docs/08
 * §8.7.6). Inputs are indexed in the order of `graph.inputs`; the caller maps
 * asset ids to files. The graph produces one stereo 48 kHz stream trimmed and
 * padded to exactly the timeline duration.
 */
export function buildMixGraph(
  timeline: AudioTimeline,
  assetFiles: ReadonlyMap<string, string>,
  options: MixGraphOptions = {},
): MixGraph {
  if (!timeline.hasAudio) {
    throw new Error("Cannot build an audio mix graph for a silent timeline");
  }
  const inputs: MixGraphInput[] = [];
  const chains: string[] = [];
  const resolveFile = (assetId: string): string => {
    const file = assetFiles.get(assetId);
    if (!file) {
      throw new Error(`No file mapped for audio asset "${assetId}"`);
    }
    return file;
  };

  const musicLabels: string[] = [];
  timeline.music.forEach((bed, index) => {
    const inputIndex = inputs.length;
    inputs.push({ file: resolveFile(bed.assetId), loop: bed.loop });
    const label = `m${index}`;
    chains.push(musicBedChain(inputIndex, bed, label, timeline.ducks));
    musicLabels.push(label);
  });

  const cuesByAsset = new Map<string, AudioCue[]>();
  for (const cue of timeline.cues) {
    const list = cuesByAsset.get(cue.assetId) ?? [];
    list.push(cue);
    cuesByAsset.set(cue.assetId, list);
  }
  const cueLabels: string[] = [];
  let cueCounter = 0;
  for (const [assetId, cues] of cuesByAsset) {
    const inputIndex = inputs.length;
    inputs.push({ file: resolveFile(assetId), loop: false });
    const base = `[${inputIndex}:a]aresample=${AUDIO_SAMPLE_RATE},aformat=sample_fmts=fltp:sample_rates=${AUDIO_SAMPLE_RATE}:channel_layouts=stereo`;
    if (cues.length === 1) {
      const label = `c${cueCounter}`;
      cueCounter += 1;
      chains.push(cueChain(base, cues[0]!, label, timeline.durationSec));
      cueLabels.push(label);
    } else {
      const splitLabels = cues.map((_, position) => `x${cueCounter + position}`);
      chains.push(
        `${base},asplit=${cues.length}${splitLabels.map((label) => `[${label}]`).join("")}`,
      );
      cues.forEach((cue, position) => {
        const label = `c${cueCounter + position}`;
        chains.push(cueChain(`[${splitLabels[position]}]`, cue, label, timeline.durationSec));
        cueLabels.push(label);
      });
      cueCounter += cues.length;
    }
  }

  let musicSource: string | null = null;
  if (musicLabels.length === 1) {
    musicSource = `[${musicLabels[0]}]`;
  } else if (musicLabels.length > 1) {
    chains.push(
      `${musicLabels.map((label) => `[${label}]`).join("")}amix=inputs=${musicLabels.length}:normalize=0:duration=longest:dropout_transition=0[mm]`,
    );
    musicSource = "[mm]";
  }

  let sfxSource: string | null = null;
  if (cueLabels.length === 1) {
    sfxSource = `[${cueLabels[0]}]`;
  } else if (cueLabels.length > 1) {
    chains.push(
      `${cueLabels.map((label) => `[${label}]`).join("")}amix=inputs=${cueLabels.length}:normalize=0:duration=longest:dropout_transition=0[ss]`,
    );
    sfxSource = "[ss]";
  }

  let premixSource: string;
  if (musicSource && sfxSource) {
    chains.push(
      `${musicSource}${sfxSource}amix=inputs=2:normalize=0:duration=longest:dropout_transition=0[premix]`,
    );
    premixSource = "[premix]";
  } else {
    premixSource = musicSource ?? sfxSource ?? "";
  }
  if (!premixSource) {
    throw new Error("Audio timeline has no music beds or sound effect cues to mix");
  }

  const duration = seconds(timeline.durationSec);
  const tail: string[] = [`${premixSource}atrim=start=0:end=${duration}`, "asetpts=PTS-STARTPTS"];
  if (options.loudnorm !== false) {
    tail.push(
      `loudnorm=I=${timeline.loudness.targetLufs}:TP=${timeline.loudness.truePeakDb}:LRA=${timeline.loudness.lra}`,
    );
    tail.push(`aresample=${AUDIO_SAMPLE_RATE}`);
  }
  tail.push(
    `apad=whole_dur=${duration}`,
    `atrim=start=0:end=${duration}`,
    "asetpts=PTS-STARTPTS",
    "aformat=sample_fmts=s16:sample_rates=48000:channel_layouts=stereo",
  );
  chains.push(`${tail.join(",")}[mixout]`);

  return {
    inputs,
    filterGraph: chains.join(";\n"),
    outputLabel: "mixout",
  };
}

/** Full FFmpeg argument list that writes a 16-bit stereo 48 kHz WAV mix. */
export function renderMixArgs(graph: MixGraph, outputFile: string): string[] {
  const args = ["-hide_banner", "-nostdin", "-y"];
  for (const input of graph.inputs) {
    if (input.loop) {
      args.push("-stream_loop", "-1");
    }
    args.push("-i", input.file);
  }
  args.push(
    "-filter_complex",
    graph.filterGraph,
    "-map",
    `[${graph.outputLabel}]`,
    "-c:a",
    "pcm_s16le",
    "-ar",
    String(AUDIO_SAMPLE_RATE),
    "-ac",
    "2",
    outputFile,
  );
  return args;
}

export function assetFileMap(
  timeline: AudioTimeline,
  assets: ReadonlyMap<string, AudioAsset> | readonly AudioAsset[],
  resolve: (asset: AudioAsset) => string,
): Map<string, string> {
  const list = Array.isArray(assets) ? assets : [...assets.values()];
  const index = new Map(list.map((asset) => [asset.id, asset]));
  const needed = new Set<string>([
    ...timeline.music.map((bed) => bed.assetId),
    ...timeline.cues.map((cue) => cue.assetId),
  ]);
  const map = new Map<string, string>();
  for (const id of needed) {
    const asset = index.get(id);
    if (!asset) {
      throw new Error(`Audio timeline references unknown asset "${id}"`);
    }
    map.set(id, resolve(asset));
  }
  return map;
}
