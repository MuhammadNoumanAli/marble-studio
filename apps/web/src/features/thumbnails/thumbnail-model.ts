import {
  THUMBNAIL_HEIGHT,
  THUMBNAIL_MAX_GUIDES,
  THUMBNAIL_MAX_LAYERS,
  THUMBNAIL_WIDTH,
  ThumbnailConfigV1Schema,
  ThumbnailLayerSchema,
  type ThumbnailConfigV1,
  type ThumbnailGuide,
  type ThumbnailLayer,
  type ThumbnailLayerType,
} from "@marble-studio/shared-types";

export const CANVAS_WIDTH = THUMBNAIL_WIDTH;
export const CANVAS_HEIGHT = THUMBNAIL_HEIGHT;

export interface AlignmentGuide {
  axis: "x" | "y";
  position: number;
  kind: "canvas" | "guide" | "layer";
}

export interface Point {
  x: number;
  y: number;
}

export type ResizeHandle = "nw" | "ne" | "se" | "sw";

export const RESIZE_HANDLES: readonly ResizeHandle[] = ["nw", "ne", "se", "sw"];

export function cloneConfig(config: ThumbnailConfigV1): ThumbnailConfigV1 {
  return structuredClone(config);
}

export function findLayer(config: ThumbnailConfigV1, layerId: string): ThumbnailLayer | null {
  return config.layers.find((layer) => layer.id === layerId) ?? null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function nextLayerId(config: ThumbnailConfigV1, base: string): string {
  const stem =
    base
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "layer";
  const taken = new Set(config.layers.map((layer) => layer.id));
  if (!taken.has(stem)) {
    return stem;
  }
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = `${stem}-${index}`;
    if (!taken.has(candidate)) {
      return candidate;
    }
  }
  return `${stem}-${Date.now().toString(36)}`;
}

export interface LayerFactoryOptions {
  assetId?: string;
  assetName?: string;
  assetWidth?: number;
  assetHeight?: number;
}

function centeredBox(
  width: number,
  height: number,
  offsetX = 0,
  offsetY = 0,
): { x: number; y: number; width: number; height: number } {
  return {
    x: Math.round((CANVAS_WIDTH - width) / 2 + offsetX),
    y: Math.round((CANVAS_HEIGHT - height) / 2 + offsetY),
    width,
    height,
  };
}

/** Builds a schema-valid layer with a unique id and sensible starter bounds. */
export function createLayer(
  type: ThumbnailLayerType,
  config: ThumbnailConfigV1,
  options: LayerFactoryOptions = {},
): ThumbnailLayer {
  const id = nextLayerId(config, type);
  switch (type) {
    case "background":
      return ThumbnailLayerSchema.parse({
        type,
        id,
        name: "Gradient background",
        x: 0,
        y: 0,
        width: CANVAS_WIDTH,
        height: CANVAS_HEIGHT,
        style: "linear",
        from: "#1e3a8a",
        to: "#050816",
        angle: 135,
      });
    case "image": {
      if (!options.assetId) {
        throw new Error("An image layer needs an uploaded asset");
      }
      const naturalWidth = Math.max(1, options.assetWidth ?? 1280);
      const naturalHeight = Math.max(1, options.assetHeight ?? 720);
      const scale = Math.min(560 / naturalWidth, 420 / naturalHeight);
      const width = Math.round(clamp(naturalWidth * scale, 48, 560));
      const height = Math.round(clamp(naturalHeight * scale, 32, 420));
      return ThumbnailLayerSchema.parse({
        type,
        id,
        name: options.assetName ? `Image · ${options.assetName}`.slice(0, 60) : "Image",
        ...centeredBox(width, height),
        assetId: options.assetId,
        fit: "cover",
        cornerRadius: 18,
        alt: options.assetName ?? "",
      });
    }
    case "flag":
      return ThumbnailLayerSchema.parse({
        type,
        id,
        name: "Flag badge",
        x: 96,
        y: 96,
        width: 168,
        height: 112,
        countryCode: "US",
        shape: "rounded",
        cornerRadius: 14,
        borderColor: "#ffffff",
        borderWidth: 4,
      });
    case "marble":
      return ThumbnailLayerSchema.parse({
        type,
        id,
        name: "Marble cutout",
        x: 600,
        y: 300,
        width: 148,
        height: 148,
        countryCode: "US",
        pattern: "split",
        shine: 0.65,
      });
    case "obstacle":
      return ThumbnailLayerSchema.parse({
        type,
        id,
        name: "Bumper",
        x: 200,
        y: 470,
        width: 148,
        height: 148,
        kind: "bumper",
      });
    case "text":
      return ThumbnailLayerSchema.parse({
        type,
        id,
        name: "Text",
        x: 88,
        y: 96,
        width: 640,
        height: 150,
        text: "NEW TEXT",
        fontKey: "bebas-neue",
        fontSize: 120,
        fontWeight: 400,
        color: "#ffffff",
        align: "left",
        verticalAlign: "middle",
        lineHeight: 0.95,
        uppercase: true,
        shadow: { blur: 0, offsetX: 0, offsetY: 8, color: "#000000cc" },
      });
    case "shape":
      return ThumbnailLayerSchema.parse({
        type,
        id,
        name: "Accent shape",
        x: 540,
        y: 610,
        width: 200,
        height: 28,
        shape: "rounded-rect",
        fill: "#f59e0b",
        cornerRadius: 14,
      });
    case "winner":
      return ThumbnailLayerSchema.parse({
        type,
        id,
        name: "Winner emphasis",
        x: 880,
        y: 90,
        width: 340,
        height: 520,
        countryCode: "US",
        title: "WINNER",
        subtitle: "Champion",
      });
  }
}

export function addLayer(config: ThumbnailConfigV1, layer: ThumbnailLayer): ThumbnailConfigV1 {
  if (config.layers.length >= THUMBNAIL_MAX_LAYERS) {
    throw new Error(`A thumbnail may contain at most ${THUMBNAIL_MAX_LAYERS} layers`);
  }
  return { ...config, layers: [...config.layers, layer] };
}

export function removeLayer(config: ThumbnailConfigV1, layerId: string): ThumbnailConfigV1 {
  return { ...config, layers: config.layers.filter((layer) => layer.id !== layerId) };
}

export function updateLayer(
  config: ThumbnailConfigV1,
  layerId: string,
  patch: Record<string, unknown>,
): ThumbnailConfigV1 {
  return {
    ...config,
    layers: config.layers.map((layer) =>
      layer.id === layerId ? ({ ...layer, ...patch } as ThumbnailLayer) : layer,
    ),
  };
}

/** Moves a layer by `delta` positions in render order (positive = toward the front). */
export function reorderLayer(
  config: ThumbnailConfigV1,
  layerId: string,
  delta: number,
): ThumbnailConfigV1 {
  const index = config.layers.findIndex((layer) => layer.id === layerId);
  if (index < 0) {
    return config;
  }
  const target = index + delta;
  if (target < 0 || target >= config.layers.length) {
    return config;
  }
  const layers = [...config.layers];
  const [moved] = layers.splice(index, 1);
  layers.splice(target, 0, moved!);
  return { ...config, layers };
}

export function duplicateLayer(config: ThumbnailConfigV1, layerId: string): ThumbnailConfigV1 {
  if (config.layers.length >= THUMBNAIL_MAX_LAYERS) {
    throw new Error(`A thumbnail may contain at most ${THUMBNAIL_MAX_LAYERS} layers`);
  }
  const layer = findLayer(config, layerId);
  if (!layer) {
    return config;
  }
  const id = nextLayerId(config, `${layer.id}-copy`);
  const copy = ThumbnailLayerSchema.parse({
    ...layer,
    id,
    name: `${layer.name} copy`.slice(0, 60),
    x: clamp(layer.x + 24, -2000, 4000),
    y: clamp(layer.y + 24, -2000, 4000),
  });
  const index = config.layers.findIndex((entry) => entry.id === layerId);
  const layers = [...config.layers];
  layers.splice(index + 1, 0, copy);
  return { ...config, layers };
}

export function setGuides(config: ThumbnailConfigV1, guides: ThumbnailGuide[]): ThumbnailConfigV1 {
  return { ...config, guides };
}

export function nextGuideId(config: ThumbnailConfigV1, axis: "x" | "y"): string {
  const prefix = axis === "x" ? "vguide" : "hguide";
  const taken = new Set(config.guides.map((guide) => guide.id));
  for (let index = 1; index < 10_000; index += 1) {
    const candidate = `${prefix}-${index}`;
    if (!taken.has(candidate)) {
      return candidate;
    }
  }
  return `${prefix}-${Date.now().toString(36)}`;
}

export function addGuide(config: ThumbnailConfigV1, axis: "x" | "y"): ThumbnailConfigV1 {
  if (config.guides.length >= THUMBNAIL_MAX_GUIDES) {
    return config;
  }
  const offsets = axis === "x" ? [0, -160, 160, -320, 320] : [0, -120, 120, -240, 240];
  const center = axis === "x" ? CANVAS_WIDTH / 2 : CANVAS_HEIGHT / 2;
  const taken = config.guides.map((guide) => `${guide.axis}:${guide.position}`);
  let position = center;
  for (const offset of offsets) {
    const candidate = center + offset;
    if (!taken.includes(`${axis}:${candidate}`)) {
      position = candidate;
      break;
    }
  }
  return {
    ...config,
    guides: [...config.guides, { id: nextGuideId(config, axis), axis, position }],
  };
}

export function moveGuide(
  config: ThumbnailConfigV1,
  guideId: string,
  position: number,
): ThumbnailConfigV1 {
  const limit = 4000;
  const clamped = Math.round(clamp(position, -2000, limit));
  return {
    ...config,
    guides: config.guides.map((guide) =>
      guide.id === guideId ? { ...guide, position: clamped } : guide,
    ),
  };
}

function rotationRadians(layer: Pick<ThumbnailLayer, "rotation">): number {
  return (layer.rotation * Math.PI) / 180;
}

export function layerCenter(layer: Pick<ThumbnailLayer, "x" | "y" | "width" | "height">): Point {
  return { x: layer.x + layer.width / 2, y: layer.y + layer.height / 2 };
}

export function rotatePoint(point: Point, radians: number): Point {
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return {
    x: point.x * cos - point.y * sin,
    y: point.x * sin + point.y * cos,
  };
}

export function layerCorners(layer: ThumbnailLayer): Record<ResizeHandle, Point> {
  const center = layerCenter(layer);
  const radians = rotationRadians(layer);
  const halfWidth = layer.width / 2;
  const halfHeight = layer.height / 2;
  const local: Record<ResizeHandle, Point> = {
    nw: { x: -halfWidth, y: -halfHeight },
    ne: { x: halfWidth, y: -halfHeight },
    se: { x: halfWidth, y: halfHeight },
    sw: { x: -halfWidth, y: halfHeight },
  };
  const result = {} as Record<ResizeHandle, Point>;
  for (const handle of RESIZE_HANDLES) {
    const rotated = rotatePoint(local[handle], radians);
    result[handle] = { x: center.x + rotated.x, y: center.y + rotated.y };
  }
  return result;
}

/** Returns the layer id at a canvas-space point, top-most first. */
export function hitTestLayer(
  config: ThumbnailConfigV1,
  point: Point,
  skipBackground = true,
): ThumbnailLayer | null {
  for (let index = config.layers.length - 1; index >= 0; index -= 1) {
    const layer = config.layers[index]!;
    if (!layer.visible || layer.locked) {
      continue;
    }
    if (skipBackground && layer.type === "background") {
      continue;
    }
    const center = layerCenter(layer);
    const local = rotatePoint(
      { x: point.x - center.x, y: point.y - center.y },
      -rotationRadians(layer),
    );
    if (Math.abs(local.x) <= layer.width / 2 && Math.abs(local.y) <= layer.height / 2) {
      return layer;
    }
  }
  return null;
}

export interface SnapResult {
  x: number;
  y: number;
  guides: AlignmentGuide[];
}

/**
 * Snaps a moving layer's edges or center to canvas landmarks, custom guides and
 * other layers' edges/centers. All values are canvas pixels.
 */
export function snapMove(
  config: ThumbnailConfigV1,
  layer: Pick<ThumbnailLayer, "id" | "width" | "height">,
  x: number,
  y: number,
  threshold: number,
): SnapResult {
  const xCandidates: AlignmentGuide[] = [];
  const yCandidates: AlignmentGuide[] = [];
  for (const position of [
    0,
    CANVAS_WIDTH / 3,
    CANVAS_WIDTH / 2,
    (2 * CANVAS_WIDTH) / 3,
    CANVAS_WIDTH,
  ]) {
    xCandidates.push({ axis: "x", position, kind: "canvas" });
  }
  for (const position of [
    0,
    CANVAS_HEIGHT / 3,
    CANVAS_HEIGHT / 2,
    (2 * CANVAS_HEIGHT) / 3,
    CANVAS_HEIGHT,
  ]) {
    yCandidates.push({ axis: "y", position, kind: "canvas" });
  }
  for (const guide of config.guides) {
    const entry: AlignmentGuide = {
      axis: guide.axis,
      position: guide.position,
      kind: "guide",
    };
    if (guide.axis === "x") {
      xCandidates.push(entry);
    } else {
      yCandidates.push(entry);
    }
  }
  for (const other of config.layers) {
    if (other.id === layer.id || !other.visible) {
      continue;
    }
    for (const position of [other.x, other.x + other.width / 2, other.x + other.width]) {
      xCandidates.push({ axis: "x", position, kind: "layer" });
    }
    for (const position of [other.y, other.y + other.height / 2, other.y + other.height]) {
      yCandidates.push({ axis: "y", position, kind: "layer" });
    }
  }

  const best = (
    anchors: number[],
    candidates: AlignmentGuide[],
  ): { delta: number; guide: AlignmentGuide } | null => {
    let found: { delta: number; guide: AlignmentGuide; distance: number } | null = null;
    for (const candidate of candidates) {
      for (const anchor of anchors) {
        const delta = candidate.position - anchor;
        const distance = Math.abs(delta);
        if (distance <= threshold && (!found || distance < found.distance)) {
          found = { delta, guide: candidate, distance };
        }
      }
    }
    return found ? { delta: found.delta, guide: found.guide } : null;
  };

  const xSnap = best([x, x + layer.width / 2, x + layer.width], xCandidates);
  const ySnap = best([y, y + layer.height / 2, y + layer.height], yCandidates);
  const guides: AlignmentGuide[] = [];
  if (xSnap) {
    guides.push(xSnap.guide);
  }
  if (ySnap) {
    guides.push(ySnap.guide);
  }
  return {
    x: x + (xSnap?.delta ?? 0),
    y: y + (ySnap?.delta ?? 0),
    guides,
  };
}

/** Resizes from a corner handle while keeping the opposite corner fixed. */
export function resizeLayer(
  layer: Pick<ThumbnailLayer, "x" | "y" | "width" | "height" | "rotation">,
  handle: ResizeHandle,
  deltaX: number,
  deltaY: number,
  minSize = 16,
): { x: number; y: number; width: number; height: number } {
  const radians = rotationRadians(layer);
  const local = rotatePoint({ x: deltaX, y: deltaY }, -radians);
  const signX = handle.includes("e") ? 1 : -1;
  const signY = handle.includes("s") ? 1 : -1;
  const width = clamp(layer.width + signX * local.x, minSize, 4000);
  const height = clamp(layer.height + signY * local.y, minSize, 4000);
  const sizeDelta = { x: width - layer.width, y: height - layer.height };
  const localShift = {
    x: (signX * sizeDelta.x) / 2,
    y: (signY * sizeDelta.y) / 2,
  };
  const shift = rotatePoint(localShift, radians);
  const center = layerCenter(layer);
  const centerX = center.x + shift.x;
  const centerY = center.y + shift.y;
  return {
    x: clamp(centerX - width / 2, -2000, 4000),
    y: clamp(centerY - height / 2, -2000, 4000),
    width,
    height,
  };
}

export interface HistoryState<T> {
  past: T[];
  present: T;
  future: T[];
}

export function createHistory<T>(present: T): HistoryState<T> {
  return { past: [], present, future: [] };
}

export function commitHistory<T>(state: HistoryState<T>, next: T, limit = 60): HistoryState<T> {
  if (state.present === next) {
    return state;
  }
  const past = [...state.past, state.present];
  if (past.length > limit) {
    past.splice(0, past.length - limit);
  }
  return { past, present: next, future: [] };
}

export function undoHistory<T>(state: HistoryState<T>): HistoryState<T> {
  if (state.past.length === 0) {
    return state;
  }
  const previous = state.past[state.past.length - 1]!;
  return {
    past: state.past.slice(0, -1),
    present: previous,
    future: [state.present, ...state.future],
  };
}

export function redoHistory<T>(state: HistoryState<T>): HistoryState<T> {
  if (state.future.length === 0) {
    return state;
  }
  const [next, ...rest] = state.future;
  return {
    past: [...state.past, state.present],
    present: next!,
    future: rest,
  };
}

export interface ThumbnailDraft {
  version: 1;
  projectId: string;
  thumbnailId: string | null;
  name: string;
  raceId: string | null;
  config: ThumbnailConfigV1;
  baseConfigHash: string;
  savedAt: string;
}

export function draftKey(projectId: string, thumbnailId: string | null): string {
  return `marble:thumbnail-draft:${projectId}:${thumbnailId ?? "new"}`;
}

export function serializeDraft(draft: ThumbnailDraft): string {
  return JSON.stringify(draft);
}

export function parseDraft(raw: string | null): ThumbnailDraft | null {
  if (!raw) {
    return null;
  }
  try {
    const value = JSON.parse(raw) as Partial<ThumbnailDraft>;
    if (
      value.version !== 1 ||
      typeof value.projectId !== "string" ||
      !(value.thumbnailId === null || typeof value.thumbnailId === "string") ||
      typeof value.name !== "string" ||
      !(value.raceId === null || typeof value.raceId === "string") ||
      typeof value.baseConfigHash !== "string" ||
      typeof value.savedAt !== "string"
    ) {
      return null;
    }
    const config = ThumbnailConfigV1Schema.parse(value.config);
    return {
      version: 1,
      projectId: value.projectId,
      thumbnailId: value.thumbnailId,
      name: value.name,
      raceId: value.raceId,
      config,
      baseConfigHash: value.baseConfigHash,
      savedAt: value.savedAt,
    };
  } catch {
    return null;
  }
}

/** Parses a persisted config and reports a readable error instead of throwing. */
export function parseStoredConfig(
  configJson: string,
): { ok: true; config: ThumbnailConfigV1 } | { ok: false; error: string } {
  try {
    const value: unknown = JSON.parse(configJson);
    const parsed = ThumbnailConfigV1Schema.safeParse(value);
    if (!parsed.success) {
      return {
        ok: false,
        error: parsed.error.issues
          .map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`)
          .join("; "),
      };
    }
    return { ok: true, config: parsed.data };
  } catch {
    return { ok: false, error: "The saved thumbnail config is not valid JSON" };
  }
}
