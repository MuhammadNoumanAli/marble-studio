import { describe, expect, it } from "vitest";
import type {
  AudioCatalogView,
  AudioAssetView,
  RenderAudioOptions,
} from "@marble-studio/shared-types";
import {
  DEFAULT_PREVIEW_MIX,
  buildPreviewTimeline,
  busAudible,
  catalogToManifest,
  duckStepsForBed,
  musicFadeGain,
  type PreviewMixState,
} from "./audio-preview.js";

const bed = {
  slot: "race",
  assetId: "music-race",
  startSec: 0,
  endSec: 4,
  fadeInSec: 0.4,
  fadeOutSec: 0.3,
  gain: 0.5,
  loop: true,
};

function asset(
  id: string,
  kind: "music" | "sfx",
  category: string,
  durationSec: number,
): AudioAssetView {
  return {
    id,
    name: id,
    kind,
    category,
    file: `${kind}/${id}.wav`,
    durationSec,
    sampleRate: 48_000,
    channels: 2,
    license: { name: "CC0-1.0" },
    selectable: true,
    fileUrl: `http://127.0.0.1:4000/api/audio/assets/${id}/file`,
  };
}

function catalog(): AudioCatalogView {
  const assets: AudioAssetView[] = [
    asset("music-intro", "music", "intro", 4),
    asset("music-race", "music", "race", 8),
    asset("music-outro", "music", "outro", 6),
    asset("sfx-countdown", "sfx", "countdown", 0.25),
    asset("sfx-go", "sfx", "go", 0.5),
    asset("sfx-elimination", "sfx", "elimination", 0.6),
    asset("sfx-finish", "sfx", "finish", 0.6),
    asset("sfx-winner", "sfx", "winner", 2),
    asset("sfx-celebration", "sfx", "celebration", 2.5),
    asset("sfx-click", "sfx", "click", 0.1),
  ];
  return { assets, sampleRate: 48_000, loudnessTargetLufs: -14 };
}

describe("busAudible", () => {
  it("mutes buses independently and honours solo", () => {
    expect(busAudible(DEFAULT_PREVIEW_MIX)).toEqual({ music: true, sfx: true });
    expect(busAudible({ ...DEFAULT_PREVIEW_MIX, musicMuted: true })).toEqual({
      music: false,
      sfx: true,
    });
    expect(busAudible({ ...DEFAULT_PREVIEW_MIX, sfxSolo: true })).toEqual({
      music: false,
      sfx: true,
    });
    expect(busAudible({ ...DEFAULT_PREVIEW_MIX, musicSolo: true, sfxSolo: true })).toEqual({
      music: true,
      sfx: true,
    });
    expect(busAudible({ ...DEFAULT_PREVIEW_MIX, musicSolo: true, musicMuted: true })).toEqual({
      music: false,
      sfx: false,
    });
    const mix: PreviewMixState = { ...DEFAULT_PREVIEW_MIX, musicSolo: true, sfxMuted: true };
    expect(busAudible(mix).music).toBe(true);
    expect(busAudible(mix).sfx).toBe(false);
  });
});

describe("musicFadeGain", () => {
  it("follows linear fade-in and fade-out envelopes scaled by bed gain", () => {
    expect(musicFadeGain(bed, 0)).toBe(0);
    expect(musicFadeGain(bed, 0.2)).toBeCloseTo(0.25, 6);
    expect(musicFadeGain(bed, 0.4)).toBeCloseTo(0.5, 6);
    expect(musicFadeGain(bed, 2)).toBeCloseTo(0.5, 6);
    expect(musicFadeGain(bed, 3.85)).toBeCloseTo(0.25, 6);
    expect(musicFadeGain(bed, 4)).toBe(0);
    expect(musicFadeGain(bed, -0.1)).toBe(0);
    expect(musicFadeGain(bed, 4.1)).toBe(0);
  });
});

describe("duckStepsForBed", () => {
  it("clips duck windows to the bed and merges overlaps", () => {
    const steps = duckStepsForBed({ startSec: 1, endSec: 9 }, [
      { startSec: 0, endSec: 2 },
      { startSec: 3, endSec: 4 },
      { startSec: 3.5, endSec: 5 },
      { startSec: 8.5, endSec: 10 },
    ]);
    expect(steps).toEqual([
      { startSec: 1, endSec: 2 },
      { startSec: 3, endSec: 5 },
      { startSec: 8.5, endSec: 9 },
    ]);
  });

  it("returns no steps when windows sit outside the bed", () => {
    expect(duckStepsForBed({ startSec: 2, endSec: 3 }, [{ startSec: 4, endSec: 5 }])).toEqual([]);
  });
});

describe("catalogToManifest", () => {
  it("maps catalog assets into a strict manifest", () => {
    const manifest = catalogToManifest(catalog());
    expect(manifest.version).toBe(1);
    expect(manifest.assets).toHaveLength(10);
    expect(manifest.assets[0]).toMatchObject({
      id: "music-intro",
      kind: "music",
      category: "intro",
      license: { name: "CC0-1.0" },
    });
  });

  it("preserves a missing license as null so the gate can reject it", () => {
    const raw = catalog();
    raw.assets = raw.assets.map((entry, index) =>
      index === 0 ? { ...entry, license: null, selectable: false } : entry,
    );
    const manifest = catalogToManifest(raw);
    expect(manifest.assets[0]!.license).toBeNull();
  });
});

describe("buildPreviewTimeline", () => {
  const options: RenderAudioOptions = {
    music: true,
    sfx: true,
    introTrackId: null,
    raceTrackId: null,
    outroTrackId: null,
    musicVolume: 0.55,
    sfxVolume: 0.8,
    ducking: true,
  };

  it("samples cues at tick * 800 and aligns the outro bed", () => {
    const built = buildPreviewTimeline({
      result: { durationTicks: 3600, raceStartTick: 180, countdownTicks: 180 },
      events: [
        { tick: 0, type: "race.countdown" },
        { tick: 180, type: "race.start" },
        { tick: 900, type: "elimination", participantId: "p1", seedIndex: 0 },
        { tick: 1500, type: "finish", participantId: "p2", seedIndex: 1 },
        { tick: 2400, type: "winner", participantId: "p2", seedIndex: 1 },
      ],
      options,
      catalog: catalog(),
    });
    expect(built.schedule.hasAudio).toBe(true);
    expect(built.schedule.durationSec).toBe(60);
    const go = built.schedule.cues.find((cue) => cue.kind === "go");
    expect(go?.startSample).toBe(180 * 800);
    expect(go?.startSec).toBe(3);
    const elimination = built.schedule.cues.find((cue) => cue.kind === "elimination");
    expect(elimination?.startSample).toBe(900 * 800);
    expect(built.schedule.music.map((entry) => entry.slot)).toEqual(["intro", "race", "outro"]);
    const outro = built.schedule.music.find((entry) => entry.slot === "outro");
    // 60 s total, race span 57 s -> min(6 s, 57 s, 8 s) = 6 s outro.
    expect(outro?.startSec).toBe(54);
    expect(outro?.endSec).toBe(60);
    expect(built.schedule.ducks.length).toBeGreaterThan(0);
    expect(built.summary.cueSamples.find((cue) => cue.kind === "winner")?.startSample).toBe(
      2400 * 800,
    );
  });

  it("yields a silent schedule when both buses are muted", () => {
    const built = buildPreviewTimeline({
      result: { durationTicks: 1200, raceStartTick: 180, countdownTicks: 180 },
      events: [{ tick: 180, type: "race.start" }],
      options: { ...options, music: false, sfx: false },
      catalog: catalog(),
    });
    expect(built.schedule.hasAudio).toBe(false);
    expect(built.schedule.cues).toEqual([]);
    expect(built.schedule.music).toEqual([]);
    expect(built.schedule.durationSec).toBe(20);
  });
});
