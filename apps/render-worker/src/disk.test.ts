import os from "node:os";
import { describe, expect, it } from "vitest";
import { RENDER_PRESETS } from "@marble-studio/shared-types";
import {
  assertDiskFloor,
  assertPreflightDisk,
  estimatePeakBytes,
  preflightRequirementBytes,
  readDiskSpace,
} from "./disk.js";

describe("disk guard estimates", () => {
  it("scales the peak with preset bitrate, duration and audio", () => {
    const draft = estimatePeakBytes({ preset: "DRAFT", durationSec: 60, audioEnabled: false });
    const standard = estimatePeakBytes({
      preset: "STANDARD",
      durationSec: 60,
      audioEnabled: false,
    });
    const doubled = estimatePeakBytes({ preset: "DRAFT", durationSec: 120, audioEnabled: false });
    const withAudio = estimatePeakBytes({ preset: "DRAFT", durationSec: 60, audioEnabled: true });

    const draftVideoBits = RENDER_PRESETS.DRAFT.videoBitrate / 8;
    expect(draft).toBe(Math.round(draftVideoBits * 60 * 2 * 1.1));
    expect(standard).toBeGreaterThan(draft);
    expect(doubled).toBe(draft * 2);
    // Audio adds the 192 kb/s WAV once, on top of the 10 % margin.
    expect(withAudio).toBe(Math.round((draftVideoBits * 60 * 2 + 24_000 * 60) * 1.1));
  });

  it("uses the greater of the configured floor and 1.5x the estimated peak", () => {
    const options = { preset: "DRAFT", durationSec: 60, audioEnabled: true };
    const peak = estimatePeakBytes(options);
    expect(preflightRequirementBytes({ ...options, minFreeGb: 0 })).toBe(Math.round(peak * 1.5));
    expect(preflightRequirementBytes({ ...options, minFreeGb: 8 })).toBe(8_000_000_000);
  });
});

describe("disk guard checks", () => {
  it("reads finite free and total space for the current temp directory", async () => {
    const space = await readDiskSpace(os.tmpdir());
    expect(Number.isFinite(space.freeBytes)).toBe(true);
    expect(Number.isFinite(space.totalBytes)).toBe(true);
    expect(space.totalBytes).toBeGreaterThan(0);
  });

  it("passes a zero requirement and rejects an impossible one with DISK_LOW", async () => {
    await expect(assertDiskFloor(os.tmpdir(), 0)).resolves.toMatchObject({
      freeBytes: expect.any(Number),
    });
    await expect(
      assertPreflightDisk(os.tmpdir(), {
        minFreeGb: 0,
        preset: "DRAFT",
        durationSec: 1,
        audioEnabled: false,
      }),
    ).resolves.toMatchObject({ freeBytes: expect.any(Number) });

    await expect(assertDiskFloor(os.tmpdir(), 1_000_000_000)).rejects.toMatchObject({
      code: "DISK_LOW",
    });
    await expect(
      assertPreflightDisk(os.tmpdir(), {
        minFreeGb: 1_000_000_000,
        preset: "DRAFT",
        durationSec: 1,
        audioEnabled: true,
      }),
    ).rejects.toMatchObject({ code: "DISK_LOW" });
  });
});
