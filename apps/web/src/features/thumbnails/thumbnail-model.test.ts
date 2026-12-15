import {
  ThumbnailConfigV1Schema,
  canonicalize,
  createDefaultThumbnailConfig,
  type ThumbnailConfigV1,
  type ThumbnailLayer,
  type ThumbnailLayerType,
} from "@marble-studio/shared-types";
import { describe, expect, it } from "vitest";
import {
  addGuide,
  addLayer,
  commitHistory,
  createHistory,
  createLayer,
  draftKey,
  duplicateLayer,
  findLayer,
  hitTestLayer,
  layerCorners,
  moveGuide,
  nextLayerId,
  parseDraft,
  parseStoredConfig,
  redoHistory,
  removeLayer,
  reorderLayer,
  resizeLayer,
  serializeDraft,
  setGuides,
  snapMove,
  undoHistory,
  updateLayer,
  type ThumbnailDraft,
} from "./thumbnail-model.js";

function baseConfig(): ThumbnailConfigV1 {
  return createDefaultThumbnailConfig({
    projectName: "Model Test",
    raceName: "Spec Final",
  });
}

function emptyConfig(): ThumbnailConfigV1 {
  return { ...baseConfig(), layers: [] };
}

function textLayer(overrides: Partial<ThumbnailLayer> = {}): ThumbnailLayer {
  return {
    type: "text",
    id: "text-a",
    name: "Text A",
    x: 100,
    y: 100,
    width: 200,
    height: 100,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    shadow: null,
    glow: null,
    text: "HELLO",
    fontKey: "bebas-neue",
    fontSize: 72,
    fontWeight: 400,
    color: "#ffffff",
    align: "left",
    verticalAlign: "middle",
    lineHeight: 1,
    letterSpacing: 0,
    strokeColor: "#000000",
    strokeWidth: 0,
    uppercase: true,
    ...overrides,
  } as ThumbnailLayer;
}

describe("thumbnail layer model", () => {
  it("creates schema-valid starter layers with unique ids for every type", () => {
    let config = baseConfig();
    const types: ThumbnailLayerType[] = [
      "text",
      "flag",
      "marble",
      "winner",
      "shape",
      "obstacle",
      "background",
    ];
    const createdIds: string[] = [];
    for (const type of types) {
      const layer = createLayer(type, config);
      createdIds.push(layer.id);
      expect(layer.type).toBe(type);
      expect(layer.width).toBeGreaterThan(0);
      expect(layer.height).toBeGreaterThan(0);
      config = addLayer(config, layer);
      expect(() => ThumbnailConfigV1Schema.parse(config)).not.toThrow();
    }
    // Repeating a type never collides with existing ids.
    const second = createLayer("text", config);
    expect(createdIds).toContain("text");
    expect(second.id).toBe("text-2");
    expect(new Set([...createdIds, second.id]).size).toBe(createdIds.length + 1);
  });

  it("requires an asset for image layers and sizes them from the asset", () => {
    const config = baseConfig();
    expect(() => createLayer("image", config)).toThrow(/uploaded asset/);
    const layer = createLayer("image", config, {
      assetId: "asset-1",
      assetName: "Backdrop",
      assetWidth: 2560,
      assetHeight: 1440,
    });
    expect(layer.type).toBe("image");
    if (layer.type !== "image") {
      throw new Error("expected an image layer");
    }
    expect(layer.assetId).toBe("asset-1");
    expect(layer.width).toBeLessThanOrEqual(560);
    expect(layer.height).toBeLessThanOrEqual(420);
    expect(layer.x).toBeGreaterThanOrEqual(0);
    expect(layer.y).toBeGreaterThanOrEqual(0);
    expect(layer.x + layer.width).toBeLessThanOrEqual(1280);
    expect(layer.y + layer.height).toBeLessThanOrEqual(720);
  });

  it("adds, removes, updates and reorders layers without mutating the input", () => {
    const initial = baseConfig();
    const snapshot = canonicalize(initial);
    const layer = textLayer();
    const added = addLayer(initial, layer);
    expect(added.layers.at(-1)?.id).toBe("text-a");
    expect(initial.layers.some((entry) => entry.id === "text-a")).toBe(false);
    expect(canonicalize(initial)).toBe(snapshot);

    const updated = updateLayer(added, "text-a", { x: 320, opacity: 0.5 });
    expect(findLayer(updated, "text-a")).toMatchObject({ x: 320, opacity: 0.5 });
    expect(findLayer(updated, "text-a")?.type).toBe("text");

    const moved = reorderLayer(updated, "text-a", -1);
    expect(moved.layers.at(-2)?.id).toBe("text-a");
    const stays = reorderLayer(moved, "text-a", -100);
    expect(stays).toBe(moved);

    const removed = removeLayer(moved, "text-a");
    expect(findLayer(removed, "text-a")).toBeNull();
  });

  it("duplicates a layer with a fresh id, offset position and copy suffix", () => {
    const config = addLayer(baseConfig(), textLayer());
    const duplicated = duplicateLayer(config, "text-a");
    expect(duplicated.layers).toHaveLength(config.layers.length + 1);
    const index = duplicated.layers.findIndex((entry) => entry.id === "text-a");
    const copy = duplicated.layers[index + 1]!;
    expect(copy.id).toBe("text-a-copy");
    expect(copy.name).toBe("Text A copy");
    expect(copy).toMatchObject({ x: 124, y: 124 });
    expect(() => ThumbnailConfigV1Schema.parse(duplicated)).not.toThrow();
    // Duplicating the copy produces another unique id.
    const again = duplicateLayer(duplicated, copy.id);
    expect(again.layers.some((entry) => entry.id === "text-a-copy-copy")).toBe(true);
  });

  it("generates guide ids and positions and clamps dragged guides", () => {
    let config = baseConfig();
    config = addGuide(config, "x");
    config = addGuide(config, "x");
    config = addGuide(config, "y");
    expect(config.guides.map((guide) => guide.id)).toEqual(["vguide-1", "vguide-2", "hguide-1"]);
    expect(config.guides[0]?.position).toBe(640);
    expect(config.guides[1]?.position).toBe(480);
    expect(config.guides[2]?.position).toBe(360);

    const moved = moveGuide(config, "vguide-1", 120.6);
    expect(moved.guides[0]?.position).toBe(121);
    const clamped = moveGuide(config, "vguide-1", -99999);
    expect(clamped.guides[0]?.position).toBe(-2000);

    for (let index = 0; index < 40; index += 1) {
      config = addGuide(config, "x");
    }
    expect(config.guides.length).toBeLessThanOrEqual(24);
    expect(setGuides(config, []).guides).toEqual([]);
  });
});

describe("thumbnail geometry and snapping", () => {
  it("hit-tests the top-most visible unlocked layer and respects rotation", () => {
    let config = emptyConfig();
    config = addLayer(config, textLayer({ id: "low", locked: false }));
    config = addLayer(config, textLayer({ id: "top", x: 120, y: 100, locked: false }));
    expect(hitTestLayer(config, { x: 150, y: 150 })?.id).toBe("top");
    config = updateLayer(config, "top", { locked: true });
    expect(hitTestLayer(config, { x: 150, y: 150 })?.id).toBe("low");
    config = updateLayer(config, "top", { locked: false, visible: false });
    expect(hitTestLayer(config, { x: 150, y: 150 })?.id).toBe("low");

    const rotated = textLayer({
      id: "rot",
      x: 300,
      y: 300,
      width: 200,
      height: 40,
      rotation: 90,
    });
    const rotationConfig = addLayer(emptyConfig(), rotated);
    // After a 90° rotation the layer is tall: a point 80 px below its center hits it.
    expect(hitTestLayer(rotationConfig, { x: 400, y: 420 })?.id).toBe("rot");
    // A point 80 px to the left of its center is outside the rotated rectangle.
    expect(hitTestLayer(rotationConfig, { x: 320, y: 320 })).toBeNull();
  });

  it("computes rotated corners around the layer center", () => {
    const corners = layerCorners(
      textLayer({ x: 100, y: 100, width: 200, height: 100, rotation: 90 }) as ThumbnailLayer,
    );
    // Center is (200, 150); a 90° turn moves the 200-wide axis onto Y.
    expect(corners.nw.x).toBeCloseTo(250, 5);
    expect(corners.nw.y).toBeCloseTo(50, 5);
    expect(corners.se.x).toBeCloseTo(150, 5);
    expect(corners.se.y).toBeCloseTo(250, 5);
  });

  it("snaps layer edges and centers to canvas landmarks, custom guides and layers", () => {
    let config = emptyConfig();
    config = setGuides(config, [{ id: "g1", axis: "x", position: 500 }]);
    const layer = textLayer({ id: "moving", x: 0, y: 0, width: 200, height: 100 });

    // Left edge near the canvas center snaps exactly to x = 640.
    const centered = snapMove(config, layer, 636, 0, 8);
    expect(centered.x).toBe(640);
    expect(centered.guides.some((guide) => guide.axis === "x" && guide.position === 640)).toBe(
      true,
    );

    // Center near the custom guide at 500 -> x = 400 so center lands on 500.
    const guided = snapMove(config, layer, 396, 0, 8);
    expect(guided.x).toBe(400);
    expect(
      guided.guides.some(
        (guide) => guide.kind === "guide" && guide.axis === "x" && guide.position === 500,
      ),
    ).toBe(true);

    // Bottom edge near the horizontal center (360) snaps y + height to 360.
    const vertical = snapMove(config, layer, 50, 256, 8);
    expect(vertical.y).toBe(260);
    expect(vertical.guides.some((guide) => guide.axis === "y" && guide.position === 360)).toBe(
      true,
    );

    // Outside the threshold nothing moves.
    const free = snapMove(config, layer, 173, 211, 8);
    expect(free).toEqual({ x: 173, y: 211, guides: [] });

    // Other layers contribute their edges and centers as snap targets.
    const withOther = addLayer(
      config,
      textLayer({ id: "other", x: 900, y: 400, width: 200, height: 100 }),
    );
    const toLayer = snapMove(withOther, layer, 897, 400, 8);
    expect(toLayer.x).toBe(900);
    expect(
      toLayer.guides.some(
        (guide) => guide.kind === "layer" && guide.axis === "x" && guide.position === 900,
      ),
    ).toBe(true);
  });

  it("resizes from a corner while keeping the opposite corner fixed", () => {
    const layer = textLayer({ x: 100, y: 120, width: 200, height: 100, rotation: 0 });
    const grown = resizeLayer(layer, "se", 40, 30);
    expect(grown).toEqual({ x: 100, y: 120, width: 240, height: 130 });

    const fromNorthWest = resizeLayer(layer, "nw", -20, -10);
    expect(fromNorthWest).toEqual({ x: 80, y: 110, width: 220, height: 110 });

    const shrunk = resizeLayer(layer, "se", -500, -500, 16);
    expect(shrunk.width).toBe(16);
    expect(shrunk.height).toBe(16);
    expect(shrunk.x).toBe(100);
    expect(shrunk.y).toBe(120);

    // Rotated resize still anchors the opposite (north-west) corner.
    const rotated = textLayer({
      x: 300,
      y: 200,
      width: 200,
      height: 100,
      rotation: 35,
    });
    const before = layerCorners(rotated as ThumbnailLayer).nw;
    const box = resizeLayer(rotated, "se", 30, 20);
    const after = layerCorners({ ...rotated, ...box } as ThumbnailLayer).nw;
    expect(after.x).toBeCloseTo(before.x, 4);
    expect(after.y).toBeCloseTo(before.y, 4);
    expect(box.width).toBeGreaterThan(200);
  });
});

describe("thumbnail history and drafts", () => {
  it("commits, undoes and redoes with a bounded past", () => {
    let state = createHistory(0);
    state = commitHistory(state, 1);
    state = commitHistory(state, 2);
    state = commitHistory(state, 2);
    expect(state).toMatchObject({ past: [0, 1], present: 2, future: [] });

    state = undoHistory(state);
    expect(state).toMatchObject({ past: [0], present: 1, future: [2] });
    state = redoHistory(state);
    expect(state).toMatchObject({ past: [0, 1], present: 2, future: [] });

    state = undoHistory(state);
    state = commitHistory(state, 5);
    expect(state).toMatchObject({ past: [0, 1], present: 5, future: [] });

    let bounded = createHistory(-1);
    for (let value = 0; value < 10; value += 1) {
      bounded = commitHistory(bounded, value, 3);
    }
    expect(bounded.past).toEqual([6, 7, 8]);
    expect(bounded.present).toBe(9);
  });

  it("serializes and parses drafts and rejects malformed data", () => {
    const config = baseConfig();
    const draft: ThumbnailDraft = {
      version: 1,
      projectId: "project-1",
      thumbnailId: "thumb-1",
      name: "Draft name",
      raceId: null,
      config,
      baseConfigHash: "abc123",
      savedAt: "2026-12-15T10:00:00.000Z",
    };
    const parsed = parseDraft(serializeDraft(draft));
    expect(parsed).toEqual(draft);
    expect(parseDraft(null)).toBeNull();
    expect(parseDraft("{not json")).toBeNull();
    expect(parseDraft(JSON.stringify({ ...draft, version: 2 }))).toBeNull();
    const broken = JSON.parse(serializeDraft(draft)) as Record<string, unknown>;
    (broken.config as { canvas: { width: number } }).canvas.width = 640;
    expect(parseDraft(JSON.stringify(broken))).toBeNull();
    expect(draftKey("p1", null)).toBe("marble:thumbnail-draft:p1:new");
    expect(draftKey("p1", "t1")).toBe("marble:thumbnail-draft:p1:t1");
  });

  it("parses stored configs with readable errors and stable canonical hashes", () => {
    const config = baseConfig();
    const stored = canonicalize(config);
    const parsed = parseStoredConfig(stored);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(canonicalize(parsed.config)).toBe(stored);
    }
    const invalid = parseStoredConfig('{"version":1,"canvas":{"width":640}}');
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.error.length).toBeGreaterThan(0);
    }
    const notJson = parseStoredConfig("nope");
    expect(notJson.ok).toBe(false);
  });

  it("derives unique non-empty layer ids from messy names", () => {
    const config = addLayer(baseConfig(), textLayer({ id: "my-layer" }));
    expect(nextLayerId(config, "My Layer!")).toBe("my-layer-2");
    expect(nextLayerId(config, "!!!")).toBe("layer");
    expect(nextLayerId(config, "fresh")).toBe("fresh");
  });

  it("enforces the 80-layer limit in addLayer and duplicateLayer before saving", () => {
    let config = emptyConfig();
    for (let index = 0; index < 79; index += 1) {
      config = addLayer(config, createLayer("flag", config));
    }
    expect(config.layers).toHaveLength(79);

    const duplicated = duplicateLayer(config, config.layers[0]!.id);
    expect(duplicated.layers).toHaveLength(80);
    expect(ThumbnailConfigV1Schema.safeParse(duplicated).success).toBe(true);

    expect(() => addLayer(duplicated, createLayer("flag", duplicated))).toThrow(
      /at most 80 layers/,
    );
    expect(() => duplicateLayer(duplicated, duplicated.layers[0]!.id)).toThrow(/at most 80 layers/);
  });
});
