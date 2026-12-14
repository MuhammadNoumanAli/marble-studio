import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  AUDIO_LOUDNESS_TARGET_LUFS,
  AUDIO_SAMPLE_RATE,
  hasAudioLicense,
  isSelectableAudioAsset,
  type AudioAssetView,
  type AudioCatalogView,
  type AudioManifest,
} from "@marble-studio/shared-types";
import {
  AudioPlanError,
  indexAudioAssets,
  parseAudioManifest,
  type AudioManifestParsed,
} from "@marble-studio/audio-engine";
import type { ResolvedFile } from "../../common/http/file-response.js";

const CONTENT_TYPES: Record<string, string> = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
};

@Injectable()
export class AudioCatalogService {
  constructor(private readonly config: ConfigService) {}

  /**
   * Locates the audio assets root. `AUDIO_ASSETS_DIR` wins when configured;
   * otherwise the repository layout (API cwd or repo root) is tried.
   */
  private assetsRoot(): string {
    const configured = this.config.get<string>("AUDIO_ASSETS_DIR");
    const candidates = configured
      ? [path.resolve(configured)]
      : [
          path.resolve(process.cwd(), "assets", "audio"),
          path.resolve(process.cwd(), "..", "..", "assets", "audio"),
        ];
    for (const candidate of candidates) {
      if (existsSync(path.join(candidate, "manifest.json"))) {
        return candidate;
      }
    }
    throw new ServiceUnavailableException(
      `The audio catalog manifest was not found (looked in ${candidates.join(", ")}); set AUDIO_ASSETS_DIR or run pnpm gen:audio`,
    );
  }

  async loadManifest(): Promise<AudioManifestParsed> {
    const manifestPath = path.join(this.assetsRoot(), "manifest.json");
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(manifestPath, "utf8"));
    } catch (error) {
      throw new ServiceUnavailableException(
        `The audio catalog manifest could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      return parseAudioManifest(raw);
    } catch (error) {
      if (error instanceof AudioPlanError) {
        throw new ServiceUnavailableException(error.message);
      }
      throw error;
    }
  }

  async catalog(): Promise<AudioCatalogView> {
    const manifest: AudioManifest = await this.loadManifest();
    const assets: AudioAssetView[] = manifest.assets.map((asset) => ({
      ...asset,
      selectable: isSelectableAudioAsset(asset),
      fileUrl: `/api/audio/assets/${encodeURIComponent(asset.id)}/file`,
    }));
    return {
      assets,
      sampleRate: AUDIO_SAMPLE_RATE,
      loudnessTargetLufs: AUDIO_LOUDNESS_TARGET_LUFS,
    };
  }

  async resolveAssetFile(id: string): Promise<ResolvedFile> {
    const root = this.assetsRoot();
    const manifest = await this.loadManifest();
    const asset = indexAudioAssets(manifest).get(id);
    if (!asset) {
      throw new NotFoundException(`Audio asset "${id}" was not found`);
    }
    if (!hasAudioLicense(asset)) {
      throw new ForbiddenException(
        `Audio asset "${asset.id}" has no license record and cannot be selected or exported`,
      );
    }
    const target = path.resolve(root, ...asset.file.split("/"));
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new NotFoundException("Audio asset path escapes the audio catalog root");
    }
    const info = await stat(target).catch(() => null);
    if (!info?.isFile()) {
      throw new NotFoundException(`Audio asset "${asset.id}" is missing from disk`);
    }
    const extension = path.extname(target).toLowerCase();
    return {
      path: target,
      bytes: info.size,
      checksum: null,
      name: path.basename(target),
      contentType: CONTENT_TYPES[extension] ?? "application/octet-stream",
    };
  }
}
