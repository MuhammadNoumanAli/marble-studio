import { describe, expect, it } from "vitest";
import { annexBParameterSetHash, audioBitrateForPreset } from "./ffmpeg.js";

// Minimal Annex-B access units: parameter sets followed by an IDR slice. The
// slice bytes deliberately differ per call to prove the hash covers only
// SPS/PPS and never drifts into the following NAL payload.
const SPS = Buffer.from([0x67, 0x64, 0x00, 0x29, 0xac, 0x2b, 0x70, 0x28, 0x02, 0xdd, 0x80, 0x88]);
const PPS = Buffer.from([0x68, 0xee, 0x3c, 0xb0]);

function accessUnit(sps: Buffer, pps: Buffer, slice: number[]): Buffer {
  return Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x01]),
    sps,
    Buffer.from([0x00, 0x00, 0x01]),
    pps,
    Buffer.from([0x00, 0x00, 0x01, 0x65]),
    Buffer.from(slice),
  ]);
}

describe("annexBParameterSetHash", () => {
  it("hashes identical parameter sets equally when the slice data differs", () => {
    const first = accessUnit(SPS, PPS, [0x88, 0x84, 0x21, 0xff, 0x37]);
    const second = accessUnit(SPS, PPS, [0x88, 0x84, 0x3f, 0x0a, 0xe1, 0x55]);

    expect(annexBParameterSetHash(first)).toBe(annexBParameterSetHash(second));
    expect(annexBParameterSetHash(first)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("distinguishes a changed SPS or PPS", () => {
    const baseline = accessUnit(SPS, PPS, [0x88, 0x84, 0x21]);
    const changedSps = accessUnit(
      Buffer.from([...SPS.slice(0, -1), SPS[SPS.length - 1]! ^ 0xff]),
      PPS,
      [0x88, 0x84, 0x21],
    );
    const changedPps = accessUnit(
      SPS,
      Buffer.from([...PPS.slice(0, -1), 0x00]),
      [0x88, 0x84, 0x21],
    );

    expect(annexBParameterSetHash(changedSps)).not.toBe(annexBParameterSetHash(baseline));
    expect(annexBParameterSetHash(changedPps)).not.toBe(annexBParameterSetHash(baseline));
  });

  it("returns null when an access unit carries only slice data", () => {
    const sliceOnly = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65]),
      Buffer.from([0x88, 0x84, 0x21]),
    ]);

    expect(annexBParameterSetHash(sliceOnly)).toBeNull();
  });

  it("hashes parameter sets that end the access unit", () => {
    const trailing = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x01]),
      SPS,
      Buffer.from([0x00, 0x00, 0x01]),
      PPS,
    ]);

    expect(annexBParameterSetHash(trailing)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("audioBitrateForPreset", () => {
  it("uses 128 kb/s for drafts and 192 kb/s for final-quality presets", () => {
    expect(audioBitrateForPreset("DRAFT")).toBe("128k");
    expect(audioBitrateForPreset("STANDARD")).toBe("192k");
    expect(audioBitrateForPreset("FINAL")).toBe("192k");
    expect(audioBitrateForPreset("SHORTS")).toBe("192k");
  });
});
