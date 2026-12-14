import {
  AudioManifestSchema,
  hasAudioLicense,
  type AudioAsset,
  type AudioMusicSlot,
  type AudioSfxCategory,
  type RenderAudioOptions,
} from "@marble-studio/shared-types";

export class AudioPlanError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AudioPlanError";
  }
}

export type AudioAssetIndex = ReadonlyMap<string, AudioAsset>;

export function parseAudioManifest(raw: unknown): AudioManifestParsed {
  const result = AudioManifestSchema.safeParse(raw);
  if (!result.success) {
    const detail = result.error.issues
      .map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new AudioPlanError("AUDIO_MANIFEST_INVALID", `Audio manifest is invalid: ${detail}`);
  }
  const ids = new Set<string>();
  for (const asset of result.data.assets) {
    if (ids.has(asset.id)) {
      throw new AudioPlanError("AUDIO_MANIFEST_INVALID", `Duplicate audio asset id "${asset.id}"`);
    }
    ids.add(asset.id);
  }
  return result.data;
}

export type AudioManifestParsed = ReturnType<typeof AudioManifestSchema.parse>;

export function indexAudioAssets(manifest: AudioManifestParsed): AudioAssetIndex {
  return new Map(manifest.assets.map((asset) => [asset.id, asset]));
}

/** Returns assets that may be selected or exported (license gate). */
export function licensedAudioAssets(manifest: AudioManifestParsed): AudioAsset[] {
  return manifest.assets.filter((asset) => hasAudioLicense(asset));
}

export interface ResolvedMusicPlan {
  intro: AudioAsset;
  race: AudioAsset;
  outro: AudioAsset;
}

export interface ResolvedSfxPlan {
  countdown: AudioAsset;
  go: AudioAsset;
  elimination: AudioAsset;
  finish: AudioAsset;
  winner: AudioAsset;
  celebration: AudioAsset;
  click: AudioAsset;
}

export interface ResolvedAudioPlan {
  enabled: boolean;
  musicEnabled: boolean;
  sfxEnabled: boolean;
  music: ResolvedMusicPlan | null;
  sfx: ResolvedSfxPlan | null;
}

function assertLicensed(asset: AudioAsset, role: string): void {
  if (!hasAudioLicense(asset)) {
    throw new AudioPlanError(
      "AUDIO_ASSET_UNLICENSED",
      `Audio asset "${asset.id}" (${role}) has no license record and cannot be selected or exported`,
    );
  }
}

function pickMusicSlot(
  index: AudioAssetIndex,
  manifest: AudioManifestParsed,
  slot: AudioMusicSlot,
  requestedId: string | null,
): AudioAsset {
  if (requestedId !== null) {
    const asset = index.get(requestedId);
    if (!asset) {
      throw new AudioPlanError("AUDIO_ASSET_UNKNOWN", `Music track "${requestedId}" was not found`);
    }
    if (asset.kind !== "music" || asset.category !== slot) {
      throw new AudioPlanError(
        "AUDIO_ASSET_CATEGORY",
        `Audio asset "${requestedId}" is not a ${slot} music track`,
      );
    }
    assertLicensed(asset, `${slot} music`);
    return asset;
  }
  const candidates = manifest.assets.filter(
    (asset) => asset.kind === "music" && asset.category === slot,
  );
  const fallback = candidates.find((asset) => hasAudioLicense(asset));
  if (!fallback) {
    if (candidates.length > 0) {
      throw new AudioPlanError(
        "AUDIO_ASSET_UNLICENSED",
        `Audio asset "${candidates[0]!.id}" (${slot} music) has no license record and cannot be selected or exported`,
      );
    }
    throw new AudioPlanError(
      "AUDIO_ASSET_MISSING",
      `No licensed ${slot} music track is available in the audio catalog`,
    );
  }
  return fallback;
}

function pickSfx(manifest: AudioManifestParsed, category: AudioSfxCategory): AudioAsset {
  const candidates = manifest.assets.filter(
    (asset) => asset.kind === "sfx" && asset.category === category,
  );
  if (candidates.length === 0) {
    throw new AudioPlanError(
      "AUDIO_ASSET_MISSING",
      `No sound effect for "${category}" is available in the audio catalog`,
    );
  }
  const explicit = candidates.find((asset) => asset.id === `sfx-${category}`);
  const chosen =
    (explicit && hasAudioLicense(explicit) ? explicit : undefined) ??
    candidates.find((asset) => hasAudioLicense(asset));
  if (!chosen) {
    throw new AudioPlanError(
      "AUDIO_ASSET_UNLICENSED",
      `Audio asset "${(explicit ?? candidates[0]!).id}" (${category} effect) has no license record and cannot be selected or exported`,
    );
  }
  return chosen;
}

/**
 * Resolves the user's audio options against the catalog and enforces the
 * licensing gate. Explicitly selected tracks are validated even when muted so
 * an unlicensed selection never travels with a job.
 */
export function resolveAudioPlan(
  manifest: AudioManifestParsed,
  options: RenderAudioOptions,
): ResolvedAudioPlan {
  const index = indexAudioAssets(manifest);
  let music: ResolvedMusicPlan | null = null;
  let sfx: ResolvedSfxPlan | null = null;

  const validateExplicit = (slot: AudioMusicSlot, id: string | null): void => {
    if (id !== null) {
      pickMusicSlot(index, manifest, slot, id);
    }
  };
  validateExplicit("intro", options.introTrackId);
  validateExplicit("race", options.raceTrackId);
  validateExplicit("outro", options.outroTrackId);
  if (options.music) {
    music = {
      intro: pickMusicSlot(index, manifest, "intro", options.introTrackId),
      race: pickMusicSlot(index, manifest, "race", options.raceTrackId),
      outro: pickMusicSlot(index, manifest, "outro", options.outroTrackId),
    };
  }

  if (options.sfx) {
    sfx = {
      countdown: pickSfx(manifest, "countdown"),
      go: pickSfx(manifest, "go"),
      elimination: pickSfx(manifest, "elimination"),
      finish: pickSfx(manifest, "finish"),
      winner: pickSfx(manifest, "winner"),
      celebration: pickSfx(manifest, "celebration"),
      click: pickSfx(manifest, "click"),
    };
  }

  return {
    enabled: Boolean(music || sfx),
    musicEnabled: Boolean(options.music),
    sfxEnabled: Boolean(options.sfx),
    music,
    sfx,
  };
}
