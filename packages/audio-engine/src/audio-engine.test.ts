import { describe, expect, it } from "vitest";
import {
  DEFAULT_RENDER_AUDIO_OPTIONS,
  type AudioAsset,
  type AudioManifest,
  type RenderAudioOptions,
} from "@marble-studio/shared-types";
import {
  AudioPlanError,
  buildAudioTimeline,
  buildClickTimeline,
  buildMixGraph,
  buildPreviewSchedule,
  buildTimelineFromPlan,
  duckGainAt,
  parseAudioManifest,
  renderMixArgs,
  resolveAudioPlan,
  summarizeTimeline,
  tickToAudioSample,
} from "./index.js";

function asset(
  id: string,
  kind: "music" | "sfx",
  category: string,
  durationSec: number,
  withLicense = true,
): AudioAsset {
  return {
    id,
    name: id,
    kind,
    category,
    file: `${kind}/${id}.wav`,
    durationSec,
    sampleRate: 48_000,
    channels: 2,
    license: withLicense ? { name: "CC0-1.0", source: "test fixture" } : null,
  };
}

function manifest(withLicenses = true): AudioManifest {
  return {
    version: 1,
    assets: [
      asset("music-intro-1", "music", "intro", 6, withLicenses),
      asset("music-race-1", "music", "race", 12, withLicenses),
      asset("music-race-2", "music", "race", 12, withLicenses),
      asset("music-outro-1", "music", "outro", 8, withLicenses),
      asset("sfx-countdown", "sfx", "countdown", 0.25, withLicenses),
      asset("sfx-go", "sfx", "go", 0.5, withLicenses),
      asset("sfx-elimination", "sfx", "elimination", 0.6, withLicenses),
      asset("sfx-finish", "sfx", "finish", 0.6, withLicenses),
      asset("sfx-winner", "sfx", "winner", 2, withLicenses),
      asset("sfx-celebration", "sfx", "celebration", 2.5, withLicenses),
      asset("sfx-click", "sfx", "click", 0.05, withLicenses),
    ],
  };
}

const OPTIONS: RenderAudioOptions = DEFAULT_RENDER_AUDIO_OPTIONS;

describe("audio catalog licensing gate", () => {
  it("rejects assets without a license record when selected", () => {
    const catalog = manifest(false);
    expect(() => resolveAudioPlan(catalog, OPTIONS)).toThrow(AudioPlanError);
    try {
      resolveAudioPlan(catalog, OPTIONS);
    } catch (error) {
      expect((error as AudioPlanError).code).toBe("AUDIO_ASSET_UNLICENSED");
    }
  });

  it("skips unlicensed defaults and picks the first licensed track", () => {
    const catalog = manifest(true);
    catalog.assets[1] = { ...catalog.assets[1]!, license: null };
    const plan = resolveAudioPlan(catalog, { ...OPTIONS, raceTrackId: null });
    expect(plan.music?.race.id).toBe("music-race-2");
  });

  it("rejects an explicitly muted but unlicensed selection", () => {
    const catalog = manifest(true);
    catalog.assets[2] = { ...catalog.assets[2]!, license: { name: "   " } };
    expect(() =>
      resolveAudioPlan(catalog, {
        ...OPTIONS,
        music: false,
        raceTrackId: "music-race-2",
      }),
    ).toThrow(/no license record|invalid/i);
  });

  it("rejects unknown and wrong-slot music selections", () => {
    const catalog = manifest(true);
    expect(() => resolveAudioPlan(catalog, { ...OPTIONS, introTrackId: "nope" })).toThrow(
      /was not found/,
    );
    expect(() => resolveAudioPlan(catalog, { ...OPTIONS, introTrackId: "music-race-1" })).toThrow(
      /not a intro music track/,
    );
  });

  it("produces a silent plan when music and sfx are both muted", () => {
    const plan = resolveAudioPlan(manifest(true), { ...OPTIONS, music: false, sfx: false });
    expect(plan.enabled).toBe(false);
    expect(plan.music).toBeNull();
    expect(plan.sfx).toBeNull();
  });

  it("validates manifest shape and duplicate ids", () => {
    expect(() => parseAudioManifest({ version: 2, assets: [] })).toThrow(AudioPlanError);
    const catalog = manifest(true);
    catalog.assets.push({ ...catalog.assets[0]! });
    expect(() => parseAudioManifest(catalog)).toThrow(/Duplicate audio asset id/);
  });
});

describe("cue timeline", () => {
  const catalog = manifest(true);
  const events = [
    { tick: 0, type: "race.countdown" },
    { tick: 180, type: "race.start" },
    { tick: 300, type: "elimination", seedIndex: 2 },
    { tick: 600, type: "finish", seedIndex: 1 },
    { tick: 1200, type: "winner", seedIndex: 1 },
    { tick: 1260, type: "celebration", seedIndex: 1 },
    { tick: 1800, type: "race.end" },
  ];

  it("derives cue samples with round(tick / 60 * 48000)", () => {
    const timeline = buildAudioTimeline({
      result: { durationTicks: 1800, raceStartTick: 180, countdownTicks: 180 },
      events,
      options: OPTIONS,
      manifest: catalog,
    });
    expect(timeline.hasAudio).toBe(true);
    expect(timeline.sampleRate).toBe(48_000);
    expect(timeline.channels).toBe(2);
    expect(timeline.durationSec).toBe(30);
    expect(timeline.totalSamples).toBe(30 * 48_000);
    // Three countdown beeps at ticks 0, 60, 120, then the go cue at tick 180.
    const countdowns = timeline.cues.filter((cue) => cue.kind === "countdown");
    expect(countdowns.map((cue) => cue.tick)).toEqual([0, 60, 120]);
    expect(countdowns.map((cue) => cue.startSample)).toEqual([0, 48_000, 96_000]);
    for (const cue of timeline.cues) {
      expect(cue.startSample).toBe(Math.round((cue.tick / 60) * 48_000));
      expect(cue.startSample).toBe(tickToAudioSample(cue.tick));
    }
    const kinds = timeline.cues.map((cue) => `${cue.kind}@${cue.tick}`);
    expect(kinds).toEqual([
      "countdown@0",
      "countdown@60",
      "countdown@120",
      "go@180",
      "elimination@300",
      "finish@600",
      "winner@1200",
      "celebration@1260",
    ]);
    expect(timeline.cues.find((cue) => cue.kind === "winner")?.duck).toBe(true);
    expect(timeline.cues.find((cue) => cue.kind === "go")?.duck).toBe(false);
  });

  it("lays out intro, race and outro beds continuously across the race", () => {
    const timeline = buildAudioTimeline({
      result: { durationTicks: 3600, raceStartTick: 180 },
      events: [
        { tick: 0, type: "race.countdown" },
        { tick: 180, type: "race.start" },
      ],
      options: { ...OPTIONS, musicVolume: 0.5 },
      manifest: catalog,
    });
    expect(timeline.music.map((bed) => bed.slot)).toEqual(["intro", "race", "outro"]);
    const [intro, race, outro] = timeline.music;
    expect(intro!.startTick).toBe(0);
    expect(intro!.endTick).toBe(180);
    expect(race!.startTick).toBe(180);
    expect(race!.endTick).toBe(outro!.startTick);
    expect(outro!.endTick).toBe(3600);
    expect(race!.loop).toBe(true);
    expect(outro!.loop).toBe(false);
    expect(intro!.gain).toBe(0.5);
    expect(outro!.fadeOutSec).toBeGreaterThan(0);
  });

  it("honours the chosen track ids and mute switches", () => {
    const timeline = buildAudioTimeline({
      result: { durationTicks: 1200, raceStartTick: 60 },
      events: [{ tick: 60, type: "race.start" }],
      options: {
        ...OPTIONS,
        raceTrackId: "music-race-2",
        music: true,
        sfx: false,
      },
      manifest: catalog,
    });
    expect(timeline.musicEnabled).toBe(true);
    expect(timeline.sfxEnabled).toBe(false);
    expect(timeline.music.find((bed) => bed.slot === "race")?.assetId).toBe("music-race-2");
    expect(timeline.cues).toHaveLength(0);
    expect(timeline.ducks).toHaveLength(0);
  });

  it("produces no audio when both music and sfx are muted", () => {
    const timeline = buildAudioTimeline({
      result: { durationTicks: 600, raceStartTick: 0 },
      events: [],
      options: { ...OPTIONS, music: false, sfx: false },
      manifest: catalog,
    });
    expect(timeline.hasAudio).toBe(false);
    expect(timeline.music).toHaveLength(0);
    expect(timeline.cues).toHaveLength(0);
  });

  it("creates duck windows under announcements bounded by the timeline", () => {
    const timeline = buildAudioTimeline({
      result: { durationTicks: 1800, raceStartTick: 0 },
      events: [{ tick: 1740, type: "winner" }],
      options: OPTIONS,
      manifest: catalog,
    });
    expect(timeline.ducks).toHaveLength(1);
    expect(timeline.ducks[0]!.startSec).toBe(29);
    expect(timeline.ducks[0]!.endSec).toBe(30);
  });

  it("builds a click-only fixture timeline at requested ticks", () => {
    const click = catalog.assets.find((entry) => entry.id === "sfx-click")!;
    const timeline = buildClickTimeline({
      durationTicks: 600,
      cueTicks: [100, 300],
      clickAsset: click,
    });
    expect(timeline.hasAudio).toBe(true);
    expect(timeline.music).toHaveLength(0);
    expect(timeline.cues.map((cue) => cue.startSample)).toEqual([80_000, 240_000]);
    expect(timeline.cues.every((cue) => cue.assetId === "sfx-click")).toBe(true);
  });

  it("shares cue times with the preview schedule", () => {
    const timeline = buildAudioTimeline({
      result: { durationTicks: 1800, raceStartTick: 180 },
      events,
      options: OPTIONS,
      manifest: catalog,
    });
    const schedule = buildPreviewSchedule(timeline);
    expect(schedule.cues.map((cue) => cue.startSample)).toEqual(
      timeline.cues.map((cue) => cue.startSample),
    );
    expect(schedule.cues.map((cue) => cue.startSec)).toEqual(
      timeline.cues.map((cue) => cue.startSec),
    );
    expect(schedule.music.map((bed) => bed.slot)).toEqual(["intro", "race", "outro"]);
    expect(duckGainAt(schedule, 1200 / 60)).toBeLessThan(1);
    expect(duckGainAt(schedule, 15)).toBe(1);
  });

  it("summarizes the timeline for logs", () => {
    const timeline = buildAudioTimeline({
      result: { durationTicks: 600, raceStartTick: 60 },
      events: [
        { tick: 0, type: "race.countdown" },
        { tick: 60, type: "race.start" },
      ],
      options: OPTIONS,
      manifest: catalog,
    });
    const summary = summarizeTimeline(timeline);
    expect(summary.cueCount).toBe(2);
    expect(summary.totalSamples).toBe(480_000);
    expect(summary.cueSamples[1]!.startSample).toBe(48_000);
  });

  it("reuses a resolved plan consistently", () => {
    const parsed = parseAudioManifest(manifest(true));
    const plan = resolveAudioPlan(parsed, OPTIONS);
    const timeline = buildTimelineFromPlan({
      result: { durationTicks: 600, raceStartTick: 0 },
      events: [{ tick: 0, type: "race.start" }],
      options: OPTIONS,
      plan,
    });
    expect(timeline.hasAudio).toBe(true);
  });
});

describe("FFmpeg mix graph", () => {
  const catalog = manifest(true);

  function filesFor(timeline: ReturnType<typeof buildAudioTimeline>): Map<string, string> {
    const ids = new Set([
      ...timeline.music.map((bed) => bed.assetId),
      ...timeline.cues.map((cue) => cue.assetId),
    ]);
    return new Map([...ids].map((id) => [id, `/assets/${id}.wav`]));
  }

  it("maps beds, cues, ducking and loudness normalization", () => {
    const timeline = buildAudioTimeline({
      result: { durationTicks: 3600, raceStartTick: 180 },
      events: [
        { tick: 0, type: "race.countdown" },
        { tick: 180, type: "race.start" },
        { tick: 1500, type: "winner", seedIndex: 1 },
      ],
      options: OPTIONS,
      manifest: catalog,
    });
    const graph = buildMixGraph(timeline, filesFor(timeline));
    expect(graph.inputs.length).toBeGreaterThanOrEqual(4);
    expect(graph.filterGraph).toContain("loudnorm=I=-14:TP=-1.5:LRA=11");
    expect(graph.filterGraph).toContain("adelay=144000S:all=1");
    expect(graph.filterGraph).toContain("eval=frame");
    expect(graph.filterGraph).toContain("aresample=48000");
    expect(graph.filterGraph).toContain("atrim=start=0:end=60.000000");
    expect(graph.filterGraph).toContain("[mixout]");
    expect(graph.inputs.some((input) => input.loop)).toBe(true);
    expect(graph.filterGraph).not.toContain("stereoatrim");
    const args = renderMixArgs(graph, "mix.wav");
    expect(args).toContain("-filter_complex");
    expect(args).toContain("[mixout]");
    expect(args.slice(-7)).toEqual(["-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2", "mix.wav"]);
  });

  it("omits loudnorm when requested for measurement fixtures", () => {
    const timeline = buildAudioTimeline({
      result: { durationTicks: 600, raceStartTick: 0 },
      events: [{ tick: 0, type: "race.start" }],
      options: OPTIONS,
      manifest: catalog,
    });
    const graph = buildMixGraph(timeline, filesFor(timeline), { loudnorm: false });
    expect(graph.filterGraph).not.toContain("loudnorm");
  });

  it("builds a single-cue click fixture graph without music", () => {
    const click = catalog.assets.find((entry) => entry.id === "sfx-click")!;
    const timeline = buildClickTimeline({
      durationTicks: 600,
      cueTicks: [100, 300],
      clickAsset: click,
    });
    const graph = buildMixGraph(timeline, new Map([["sfx-click", "/assets/click.wav"]]));
    expect(graph.inputs).toHaveLength(1);
    expect(graph.filterGraph).toContain("asplit=2");
    expect(graph.filterGraph).toContain("adelay=80000S:all=1");
    expect(graph.filterGraph).toContain("adelay=240000S:all=1");
  });

  it("comma-joins a single-cue asset chain onto its format prefix", () => {
    const click = catalog.assets.find((entry) => entry.id === "sfx-click")!;
    const timeline = buildClickTimeline({
      durationTicks: 600,
      cueTicks: [100],
      clickAsset: click,
    });
    const graph = buildMixGraph(timeline, new Map([["sfx-click", "/assets/click.wav"]]));
    expect(graph.filterGraph).toContain("channel_layouts=stereo,atrim=start=0");
    expect(graph.filterGraph).not.toContain("stereoatrim");
  });

  it("rejects silent timelines and missing files", () => {
    const silent = buildAudioTimeline({
      result: { durationTicks: 600, raceStartTick: 0 },
      events: [],
      options: { ...OPTIONS, music: false, sfx: false },
      manifest: catalog,
    });
    expect(() => buildMixGraph(silent, new Map())).toThrow(/silent timeline/);
    const timeline = buildAudioTimeline({
      result: { durationTicks: 600, raceStartTick: 0 },
      events: [{ tick: 0, type: "race.start" }],
      options: OPTIONS,
      manifest: catalog,
    });
    expect(() => buildMixGraph(timeline, new Map())).toThrow(/No file mapped/);
  });
});
