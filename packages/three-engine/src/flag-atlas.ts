import * as THREE from "three";

/**
 * Render-time flag atlas from docs/08-performance.md §8.3.1.
 *
 * Source textures are 512×288 PNGs whose artwork is already fitted with
 * "contain" semantics, so non-16:9 flags carry transparent bars. The atlas
 * draws the full source into a 256×144 cell, then records a UV rectangle that
 * covers only the visible flag artwork (derived from the catalog's native
 * aspect ratio). The marble shader uses that rectangle plus a per-flag band
 * span to wrap the flag around a sphere while the remaining longitude and the
 * poles use the secondary color.
 */
export const FLAG_ATLAS = {
  cellWidth: 256,
  cellHeight: 144,
  gutter: 2,
  columns: 8,
  rows: 8,
  width: 2048,
  height: 1152,
  slots: 64,
} as const;

/** Fraction of the sphere's pole-to-pole height used by the flag band. */
export const FLAG_BAND_HEIGHT = 0.44;
/** Longitude span cap so the flag never wraps the seam. */
export const FLAG_BAND_MAX_U = 0.92;
/** Sphere longitude the flag is centered on; u = 0.25 faces +Z in Three.js. */
export const FLAG_BAND_CENTER_U = 0.25;
export const FLAG_BAND_CENTER_V = 0.5;

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Texture-space rectangle [u0, v0, u1, v1] with v0 at the bottom edge. */
export type UvRect = readonly [number, number, number, number];

export interface FlagBand {
  /** Longitude span in UV units. */
  uSpan: number;
  /** Latitude span in UV units. */
  vSpan: number;
}

export interface FlagMarbleAssignment {
  code: string;
  atlasIndex: number;
  /** Slot within its atlas, 0–63. */
  slot: number;
  uvRect: UvRect;
  /** Longitude span, also called `aspectScale` in docs/08 §8.3.1. */
  aspectScale: number;
  bandSpan: number;
  /** Hex color used outside the flag artwork. */
  secondaryColor: string;
}

export interface FlagAtlasEntry {
  code: string;
  image: ImageBitmap;
  /** Native flag aspect ratio from the country catalog. */
  aspect: number;
  secondaryColor: string;
}

export interface FlagAtlasSet {
  /** One texture per 64-country chunk, in atlas order. */
  textures: THREE.Texture[];
  assignments: ReadonlyMap<string, FlagMarbleAssignment>;
  atlasCount: number;
}

export function slotCell(slot: number): PixelRect {
  if (!Number.isInteger(slot) || slot < 0 || slot >= FLAG_ATLAS.slots) {
    throw new RangeError(`Atlas slot must be an integer in [0, ${FLAG_ATLAS.slots - 1}]`);
  }
  return {
    x: (slot % FLAG_ATLAS.columns) * FLAG_ATLAS.cellWidth,
    y: Math.floor(slot / FLAG_ATLAS.columns) * FLAG_ATLAS.cellHeight,
    width: FLAG_ATLAS.cellWidth,
    height: FLAG_ATLAS.cellHeight,
  };
}

/** Largest rectangle with the source aspect ratio that fits inside `bounds`. */
export function fitContain(
  sourceWidth: number,
  sourceHeight: number,
  bounds: PixelRect,
): PixelRect {
  if (sourceWidth <= 0 || sourceHeight <= 0) {
    throw new RangeError("Source dimensions must be positive");
  }
  const scale = Math.min(bounds.width / sourceWidth, bounds.height / sourceHeight);
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  return {
    x: bounds.x + Math.round((bounds.width - width) / 2),
    y: bounds.y + Math.round((bounds.height - height) / 2),
    width,
    height,
  };
}

/** Visible flag artwork inside a 16:9 source texture, given its native aspect. */
export function flagContentBox(imageWidth: number, imageHeight: number, aspect: number): PixelRect {
  return fitContain(aspect, 1, { x: 0, y: 0, width: imageWidth, height: imageHeight });
}

/**
 * Band spans that keep the flag's physical aspect on the sphere. The sphere's
 * longitude circumference is twice its pole-to-pole height, so
 * `aspect = 2 × uSpan / vSpan`; vSpan stays at the baseline unless the flag is
 * so wide that its longitude span would cross the seam.
 */
export function computeFlagBand(aspect: number): FlagBand {
  if (!Number.isFinite(aspect) || aspect <= 0) {
    throw new RangeError("Flag aspect must be a positive number");
  }
  const safeAspect = Math.min(Math.max(aspect, 0.25), 8);
  const baseline = FLAG_BAND_HEIGHT;
  let uSpan = (safeAspect * baseline) / 2;
  let vSpan = baseline;
  if (uSpan > FLAG_BAND_MAX_U) {
    uSpan = FLAG_BAND_MAX_U;
    vSpan = (2 * uSpan) / safeAspect;
  }
  return { uSpan, vSpan };
}

function uvRectFromPixels(rect: PixelRect): UvRect {
  const u0 = rect.x / FLAG_ATLAS.width;
  const u1 = (rect.x + rect.width) / FLAG_ATLAS.width;
  // Canvas y grows downward; texture v grows upward (three flips Y by default).
  const v1 = 1 - rect.y / FLAG_ATLAS.height;
  const v0 = 1 - (rect.y + rect.height) / FLAG_ATLAS.height;
  return [u0, v0, u1, v1];
}

/**
 * Places one flag in an atlas slot and returns its assignment. Exposed for
 * orientation tests; `buildFlagAtlas` uses the same math.
 */
export function planFlagSlot(
  entry: Pick<FlagAtlasEntry, "code" | "aspect" | "secondaryColor"> & {
    imageWidth: number;
    imageHeight: number;
  },
  atlasIndex: number,
  slot: number,
): { assignment: FlagMarbleAssignment; destination: PixelRect } {
  const cell = slotCell(slot);
  const contentArea: PixelRect = {
    x: cell.x + FLAG_ATLAS.gutter,
    y: cell.y + FLAG_ATLAS.gutter,
    width: cell.width - FLAG_ATLAS.gutter * 2,
    height: cell.height - FLAG_ATLAS.gutter * 2,
  };
  const destination = fitContain(entry.imageWidth, entry.imageHeight, contentArea);
  const source = flagContentBox(entry.imageWidth, entry.imageHeight, entry.aspect);

  const scaleX = destination.width / entry.imageWidth;
  const scaleY = destination.height / entry.imageHeight;
  const artwork: PixelRect = {
    x: destination.x + source.x * scaleX,
    y: destination.y + source.y * scaleY,
    width: source.width * scaleX,
    height: source.height * scaleY,
  };

  const band = computeFlagBand(entry.aspect);
  return {
    destination,
    assignment: {
      code: entry.code,
      atlasIndex,
      slot,
      uvRect: uvRectFromPixels(artwork),
      aspectScale: band.uSpan,
      bandSpan: band.vSpan,
      secondaryColor: entry.secondaryColor,
    },
  };
}

function createCanvas(
  width: number,
  height: number,
): {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
} {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: true });
  if (!context) {
    throw new Error("2D canvas context is unavailable; flag atlases cannot be built");
  }
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.clearRect(0, 0, width, height);
  return { canvas, context };
}

/**
 * Builds one atlas per 64 entries, preserving input order. Callers pass the
 * deterministic assignment order (catalog order in the Flag Lab, `seedIndex`
 * order for a race), so slot assignment is reproducible.
 */
export function buildFlagAtlas(
  entries: readonly FlagAtlasEntry[],
  options: { maxAnisotropy?: number } = {},
): FlagAtlasSet {
  const assignments = new Map<string, FlagMarbleAssignment>();
  const textures: THREE.Texture[] = [];
  const anisotropy = Math.min(4, Math.max(1, options.maxAnisotropy ?? 4));

  for (let offset = 0; offset < entries.length; offset += FLAG_ATLAS.slots) {
    const chunk = entries.slice(offset, offset + FLAG_ATLAS.slots);
    const atlasIndex = textures.length;
    const { canvas, context } = createCanvas(FLAG_ATLAS.width, FLAG_ATLAS.height);

    chunk.forEach((entry, slot) => {
      const { assignment, destination } = planFlagSlot(
        {
          code: entry.code,
          aspect: entry.aspect,
          secondaryColor: entry.secondaryColor,
          imageWidth: entry.image.width,
          imageHeight: entry.image.height,
        },
        atlasIndex,
        slot,
      );
      context.drawImage(
        entry.image,
        destination.x,
        destination.y,
        destination.width,
        destination.height,
      );
      assignments.set(entry.code, assignment);
    });

    const texture = new THREE.CanvasTexture(canvas);
    texture.name = `flag-atlas-${atlasIndex}`;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.generateMipmaps = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.anisotropy = anisotropy;
    texture.needsUpdate = true;
    textures.push(texture);
  }

  return { textures, assignments, atlasCount: textures.length };
}

/**
 * Loads flag PNGs in a small worker pool and decodes them to ImageBitmaps.
 * Order of the returned array matches `entries`.
 */
export async function loadFlagBitmaps(
  entries: readonly { code: string; url: string }[],
  options: { concurrency?: number } = {},
): Promise<ImageBitmap[]> {
  const results = new Array<ImageBitmap>(entries.length);
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 8, entries.length || 1));
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < entries.length) {
      const index = cursor;
      cursor += 1;
      const entry = entries[index];
      if (!entry) {
        continue;
      }
      const response = await fetch(entry.url, { cache: "force-cache" });
      if (!response.ok) {
        throw new Error(`Flag ${entry.code} failed to load (${response.status} ${entry.url})`);
      }
      results[index] = await createImageBitmap(await response.blob());
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

export function disposeFlagAtlas(atlas: FlagAtlasSet | null): void {
  if (!atlas) {
    return;
  }
  for (const texture of atlas.textures) {
    texture.dispose();
  }
}
