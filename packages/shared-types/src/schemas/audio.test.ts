import { describe, expect, it } from "vitest";
import {
  AudioManifestSchema,
  hasAudioLicense,
  isSelectableAudioAsset,
  type AudioAsset,
} from "./audio.js";

const asset: AudioAsset = {
  id: "sfx-click",
  name: "Click",
  kind: "sfx",
  category: "click",
  file: "sfx/sfx-click.wav",
  durationSec: 0.05,
  sampleRate: 48_000,
  channels: 2,
  license: { name: "CC0-1.0" },
};

describe("audio manifest schema", () => {
  it("parses a licensed manifest", () => {
    const parsed = AudioManifestSchema.parse({ version: 1, assets: [asset] });
    expect(parsed.assets[0]!.id).toBe("sfx-click");
    expect(hasAudioLicense(parsed.assets[0]!)).toBe(true);
    expect(isSelectableAudioAsset(parsed.assets[0]!)).toBe(true);
  });

  it("treats a missing or blank license as unlicensed", () => {
    expect(hasAudioLicense({ license: null })).toBe(false);
    expect(hasAudioLicense({ license: { name: "  " } })).toBe(false);
    expect(hasAudioLicense({})).toBe(false);
  });

  it("rejects traversing paths and unknown fields", () => {
    expect(
      AudioManifestSchema.safeParse({
        version: 1,
        assets: [{ ...asset, file: "sfx/../secret.wav" }],
      }).success,
    ).toBe(false);
    expect(
      AudioManifestSchema.safeParse({ version: 1, assets: [{ ...asset, extra: true }] }).success,
    ).toBe(false);
  });
});
