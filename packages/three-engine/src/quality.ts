export type QualityPresetName = "low" | "medium" | "high" | "experimental";

export interface QualityPreset {
  name: QualityPresetName;
  label: string;
  width: number;
  height: number;
  targetFps: number;
  devicePixelRatioCap: number;
  antialias: boolean;
  marbleSegments: [number, number];
  shadowMapSize: 0 | 1024 | 2048;
  experimental: boolean;
}

/** Preview presets from docs/08-performance.md §8.2.1. */
export const QUALITY_PRESETS: Record<QualityPresetName, QualityPreset> = {
  low: {
    name: "low",
    label: "Low",
    width: 1280,
    height: 720,
    targetFps: 30,
    devicePixelRatioCap: 1,
    antialias: false,
    marbleSegments: [16, 12],
    shadowMapSize: 0,
    experimental: false,
  },
  medium: {
    name: "medium",
    label: "Medium",
    width: 1600,
    height: 900,
    targetFps: 30,
    devicePixelRatioCap: 1,
    antialias: true,
    marbleSegments: [24, 18],
    shadowMapSize: 1024,
    experimental: false,
  },
  high: {
    name: "high",
    label: "High",
    width: 1920,
    height: 1080,
    targetFps: 30,
    devicePixelRatioCap: 1,
    antialias: true,
    marbleSegments: [32, 24],
    shadowMapSize: 2048,
    experimental: false,
  },
  experimental: {
    name: "experimental",
    label: "Experimental 1080p60",
    width: 1920,
    height: 1080,
    targetFps: 60,
    devicePixelRatioCap: 1,
    antialias: true,
    marbleSegments: [32, 24],
    shadowMapSize: 2048,
    experimental: true,
  },
};

/** Presets offered in the UI. The experimental 60 FPS preset stays opt-in. */
export const OFFERED_PRESETS: QualityPreset[] = [
  QUALITY_PRESETS.low,
  QUALITY_PRESETS.medium,
  QUALITY_PRESETS.high,
];

export function resolvePreset(name: QualityPresetName | string | null | undefined): QualityPreset {
  if (name && name in QUALITY_PRESETS) {
    return QUALITY_PRESETS[name as QualityPresetName];
  }
  return QUALITY_PRESETS.low;
}
