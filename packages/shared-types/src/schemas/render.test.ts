import { describe, expect, it } from "vitest";
import {
  ACTIVE_RENDER_STATUSES,
  RENDER_PRESETS,
  RENDER_PRESET_KEYS,
  RenderClaimSchema,
  RenderExportSchema,
  RenderJobCreateSchema,
  RenderWorkerStatusSchema,
  expectedRenderFrames,
  isActiveRenderStatus,
  normalizeRenderJobOptions,
  parseStoredRenderJobOptions,
  renderJobHasAudio,
  resolveRenderSettings,
} from "./render.js";

const CHECKSUM = "a".repeat(64);

function validExport(): Record<string, unknown> {
  return {
    relativePath: "exports/opener/job-1.mp4",
    bytes: 1_500_000,
    checksum: CHECKSUM,
    durationSec: 12.5,
    width: 1280,
    height: 720,
    fps: 30,
    format: "mp4",
  };
}

describe("render presets", () => {
  it("defines every preset key with geometry, fps and bitrate", () => {
    expect(Object.keys(RENDER_PRESETS).sort()).toEqual([...RENDER_PRESET_KEYS].sort());
    for (const key of RENDER_PRESET_KEYS) {
      const preset = RENDER_PRESETS[key];
      expect(preset.key).toBe(key);
      expect(preset.label.length).toBeGreaterThan(0);
      expect(preset.width).toBeGreaterThanOrEqual(16);
      expect(preset.height).toBeGreaterThanOrEqual(16);
      expect([30, 60]).toContain(preset.fps);
      expect(preset.videoBitrate).toBeGreaterThan(0);
      expect(preset.aspect === "vertical").toBe(preset.type === "SHORTS");
    }
  });

  it("forces Shorts geometry and keeps long-form requests within the preset family", () => {
    expect(resolveRenderSettings({ preset: "SHORTS" }).key).toBe("SHORTS");
    expect(resolveRenderSettings({ preset: "DRAFT", type: "SHORTS" }).key).toBe("SHORTS");
    expect(resolveRenderSettings({ preset: "FINAL", type: "LONG_FORM" }).key).toBe("FINAL");
    expect(resolveRenderSettings({ preset: "SHORTS", type: "LONG_FORM" }).key).toBe("STANDARD");
  });
});

describe("expectedRenderFrames", () => {
  it("derives the output frame count from snapshots, interval and fps", () => {
    expect(expectedRenderFrames(600, 2, 30)).toBe(600);
    expect(expectedRenderFrames(1800, 1, 60)).toBe(1800);
    expect(expectedRenderFrames(7, 3, 30)).toBe(11);
    expect(expectedRenderFrames(1, 1, 60)).toBe(1);
  });

  it("rejects non-positive inputs", () => {
    expect(() => expectedRenderFrames(0, 1, 30)).toThrow(RangeError);
    expect(() => expectedRenderFrames(1, 0, 30)).toThrow(RangeError);
    expect(() => expectedRenderFrames(1, 1, 0)).toThrow(RangeError);
  });
});

describe("render job schemas", () => {
  it("defaults a create request to the DRAFT preset", () => {
    expect(RenderJobCreateSchema.parse({})).toEqual({ preset: "DRAFT" });
    expect(RenderJobCreateSchema.parse({ preset: "FINAL" })).toEqual({ preset: "FINAL" });
    expect(RenderJobCreateSchema.safeParse({ preset: "DRAFT", type: "SHORTS" }).success).toBe(true);
  });

  it("validates Phase 8 job options without changing the default create output", () => {
    expect(RenderJobCreateSchema.parse({})).toEqual({ preset: "DRAFT" });
    const parsed = RenderJobCreateSchema.parse({
      preset: "STANDARD",
      options: { audio: { music: false, musicVolume: 0.4 }, filename: "my-race" },
    });
    expect(parsed.options).toEqual({
      overlays: {
        title: true,
        leaderboard: true,
        eliminations: true,
        labels: true,
        winner: true,
        intro: true,
        outro: true,
      },
      audio: {
        music: false,
        sfx: true,
        introTrackId: null,
        raceTrackId: null,
        outroTrackId: null,
        musicVolume: 0.4,
        sfxVolume: 0.8,
        ducking: true,
      },
      filename: "my-race",
    });
    expect(RenderJobCreateSchema.safeParse({ options: { filename: "../escape" } }).success).toBe(
      false,
    );
    expect(
      RenderJobCreateSchema.safeParse({ options: { audio: { musicVolume: 2 } } }).success,
    ).toBe(false);
    expect(RenderJobCreateSchema.safeParse({ options: { extra: true } }).success).toBe(false);
  });

  it("normalizes options and handles stored JSON safely", () => {
    expect(normalizeRenderJobOptions(undefined)).toEqual({
      overlays: {
        title: true,
        leaderboard: true,
        eliminations: true,
        labels: true,
        winner: true,
        intro: true,
        outro: true,
      },
      audio: {
        music: true,
        sfx: true,
        introTrackId: null,
        raceTrackId: null,
        outroTrackId: null,
        musicVolume: 0.55,
        sfxVolume: 0.8,
        ducking: true,
      },
      filename: null,
    });
    expect(parseStoredRenderJobOptions("{}").filename).toBeNull();
    expect(parseStoredRenderJobOptions("not json").audio.music).toBe(true);
    const options = normalizeRenderJobOptions({ audio: { music: false, sfx: false } });
    expect(renderJobHasAudio(options)).toBe(false);
    expect(renderJobHasAudio(normalizeRenderJobOptions({ audio: { sfx: false } }))).toBe(true);
  });

  it("rejects unknown presets, unknown keys and malformed run ids", () => {
    expect(RenderJobCreateSchema.safeParse({ preset: "ULTRA" }).success).toBe(false);
    expect(RenderJobCreateSchema.safeParse({ preset: "DRAFT", extra: true }).success).toBe(false);
    expect(RenderJobCreateSchema.safeParse({ preset: "DRAFT", runId: "" }).success).toBe(false);
    expect(
      RenderJobCreateSchema.safeParse({ preset: "DRAFT", runId: "x".repeat(65) }).success,
    ).toBe(false);
    expect(RenderJobCreateSchema.safeParse({ preset: "DRAFT", runId: 42 }).success).toBe(false);
  });

  it("defaults the worker protocol version to 1", () => {
    expect(RenderClaimSchema.parse({ workerId: "worker-a" })).toEqual({
      workerId: "worker-a",
      protocolVersion: 1,
    });
    expect(RenderClaimSchema.safeParse({ workerId: "" }).success).toBe(false);
  });

  it("separates active statuses from terminal ones", () => {
    expect(ACTIVE_RENDER_STATUSES).toEqual([
      "QUEUED",
      "PREPARING",
      "RENDERING",
      "MUXING",
      "CANCELLING",
    ]);
    for (const status of ACTIVE_RENDER_STATUSES) {
      expect(isActiveRenderStatus(status)).toBe(true);
    }
    for (const status of ["COMPLETED", "CANCELLED", "FAILED"]) {
      expect(isActiveRenderStatus(status)).toBe(false);
    }
  });
});

describe("render export schema", () => {
  it("accepts an MP4 export below exports/", () => {
    const parsed = RenderExportSchema.parse(validExport());
    expect(parsed.relativePath).toBe("exports/opener/job-1.mp4");
    expect(parsed.fps).toBe(30);
  });

  it("rejects traversal, non-MP4 formats and malformed checksums", () => {
    expect(
      RenderExportSchema.safeParse({ ...validExport(), relativePath: "exports/../escape.mp4" })
        .success,
    ).toBe(false);
    expect(
      RenderExportSchema.safeParse({ ...validExport(), relativePath: "renders/job.mp4" }).success,
    ).toBe(false);
    expect(RenderExportSchema.safeParse({ ...validExport(), format: "webm" }).success).toBe(false);
    expect(
      RenderExportSchema.safeParse({ ...validExport(), checksum: "A".repeat(64) }).success,
    ).toBe(false);
    expect(RenderExportSchema.safeParse({ ...validExport(), checksum: "shortcheck" }).success).toBe(
      false,
    );
    expect(RenderExportSchema.safeParse({ ...validExport(), width: 0 }).success).toBe(false);
  });
});

describe("worker status schema", () => {
  it("bounds progress and rejects unknown statuses", () => {
    expect(
      RenderWorkerStatusSchema.safeParse({
        workerId: "worker-a",
        status: "RENDERING",
        progress: 0.5,
      }).success,
    ).toBe(true);
    expect(
      RenderWorkerStatusSchema.safeParse({
        workerId: "worker-a",
        status: "RENDERING",
        progress: 1.5,
      }).success,
    ).toBe(false);
    expect(
      RenderWorkerStatusSchema.safeParse({ workerId: "worker-a", status: "PAUSED" }).success,
    ).toBe(false);
  });

  it("requires a complete export when reporting COMPLETED", () => {
    expect(
      RenderWorkerStatusSchema.safeParse({
        workerId: "worker-a",
        status: "COMPLETED",
        output: validExport(),
      }).success,
    ).toBe(true);
    expect(
      RenderWorkerStatusSchema.safeParse({
        workerId: "worker-a",
        status: "COMPLETED",
        output: { ...validExport(), bytes: 0 },
      }).success,
    ).toBe(false);
  });
});
