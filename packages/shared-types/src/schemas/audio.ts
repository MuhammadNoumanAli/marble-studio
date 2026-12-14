import { z } from "zod";

/**
 * Audio catalog contract shared by the API (catalog + licensing gate), the
 * worker (FFmpeg mix graph) and the web preview (WebAudio). Assets live under
 * `assets/audio` and are described by a manifest that records a license for
 * every file; an asset without a license record can never be selected or
 * exported (docs/05 §K, docs/02 §2.6).
 */

export const AUDIO_SAMPLE_RATE = 48_000;
export const AUDIO_CHANNELS = 2;
export const AUDIO_LOUDNESS_TARGET_LUFS = -14;
export const AUDIO_TRUE_PEAK_DB = -1.5;
export const AUDIO_LRA = 11;

export const AUDIO_ASSET_KINDS = ["music", "sfx"] as const;
export const AudioAssetKindSchema = z.enum(AUDIO_ASSET_KINDS);
export type AudioAssetKind = z.output<typeof AudioAssetKindSchema>;

export const AUDIO_MUSIC_SLOTS = ["intro", "race", "outro"] as const;
export const AudioMusicSlotSchema = z.enum(AUDIO_MUSIC_SLOTS);
export type AudioMusicSlot = z.output<typeof AudioMusicSlotSchema>;

export const AUDIO_SFX_CATEGORIES = [
  "countdown",
  "go",
  "elimination",
  "finish",
  "winner",
  "celebration",
  "click",
] as const;
export const AudioSfxCategorySchema = z.enum(AUDIO_SFX_CATEGORIES);
export type AudioSfxCategory = z.output<typeof AudioSfxCategorySchema>;

const audioAssetId = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, "Audio asset ids are lowercase slugs");

export const AudioLicenseSchema = z
  .object({
    /** Required license name; an empty record is not a license. */
    name: z.string().trim().min(1, "A license name is required").max(200),
    source: z.string().trim().max(300).optional(),
    url: z.string().trim().max(500).optional(),
    notes: z.string().trim().max(1000).optional(),
  })
  .strict();

export type AudioLicense = z.output<typeof AudioLicenseSchema>;

export const AudioAssetSchema = z
  .object({
    id: audioAssetId,
    name: z.string().trim().min(1).max(120),
    kind: AudioAssetKindSchema,
    /** "intro" | "race" | "outro" for music; a sound-effect category for sfx. */
    category: z.string().trim().min(1).max(40),
    /** Path relative to the audio assets root; never absolute or traversing. */
    file: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .regex(/^[a-zA-Z0-9._/-]+$/, "Audio paths use relative POSIX segments")
      .refine((value) => !value.split("/").includes(".."), "Audio paths may not traverse"),
    durationSec: z.number().finite().positive().max(900),
    sampleRate: z.number().int().min(8_000).max(192_000),
    channels: z.number().int().min(1).max(8),
    license: AudioLicenseSchema.nullable().optional(),
  })
  .strict();

export type AudioAsset = z.output<typeof AudioAssetSchema>;

export const AudioManifestSchema = z
  .object({
    version: z.literal(1),
    assets: z.array(AudioAssetSchema).max(500),
  })
  .strict();

export type AudioManifest = z.output<typeof AudioManifestSchema>;

/** Licensing gate: a usable asset carries a non-empty license name. */
export function hasAudioLicense(asset: Pick<AudioAsset, "license">): boolean {
  return Boolean(asset.license && asset.license.name.trim().length > 0);
}

export function isSelectableAudioAsset(asset: AudioAsset): boolean {
  return hasAudioLicense(asset);
}

/** Catalog entry returned by the API; fileUrl resolves to the asset bytes. */
export interface AudioAssetView extends AudioAsset {
  selectable: boolean;
  fileUrl: string;
}

/** Response of `GET /api/audio/assets`. */
export interface AudioCatalogView {
  assets: AudioAssetView[];
  sampleRate: number;
  loudnessTargetLufs: number;
}
