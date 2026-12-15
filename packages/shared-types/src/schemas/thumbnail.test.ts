import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { canonicalHash } from "../hash.js";
import { canonicalize } from "../json.js";
import {
  THUMBNAIL_FONTS,
  THUMBNAIL_HEIGHT,
  THUMBNAIL_LAYER_TYPES,
  THUMBNAIL_MAX_GUIDES,
  THUMBNAIL_MAX_LAYERS,
  THUMBNAIL_TEXT_PRESETS,
  THUMBNAIL_WIDTH,
  ThumbnailConfigV1Schema,
  ThumbnailCreateSchema,
  ThumbnailExportSchema,
  ThumbnailUpdateSchema,
  createDefaultThumbnailConfig,
} from "./thumbnail.js";

const FONTS_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../assets/fonts",
);

const layerBase = { name: "Layer", x: 0, y: 0, width: 100, height: 100 };

const minimalLayers = [
  { ...layerBase, id: "l-bg", type: "background", from: "#000000", to: "#ffffff" },
  { ...layerBase, id: "l-image", type: "image", assetId: "asset-1" },
  { ...layerBase, id: "l-flag", type: "flag", countryCode: "JP" },
  { ...layerBase, id: "l-marble", type: "marble", countryCode: "JP" },
  { ...layerBase, id: "l-obstacle", type: "obstacle" },
  { ...layerBase, id: "l-text", type: "text", text: "HELLO" },
  { ...layerBase, id: "l-shape", type: "shape" },
  { ...layerBase, id: "l-winner", type: "winner", countryCode: "JP" },
];

describe("thumbnail config schema", () => {
  it("builds a valid 1280×720 default config with unique layer ids", () => {
    const config = createDefaultThumbnailConfig({
      projectName: "World Cup",
      raceName: "Grand Final",
      winner: { countryCode: "JP", name: "Japan" },
    });
    expect(config.version).toBe(1);
    expect(config.canvas.width).toBe(THUMBNAIL_WIDTH);
    expect(config.canvas.height).toBe(THUMBNAIL_HEIGHT);
    const ids = config.layers.map((layer) => layer.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(config.layers.some((layer) => layer.type === "winner")).toBe(true);
    expect(ThumbnailConfigV1Schema.safeParse(config).success).toBe(true);
  });

  it("rejects wrong canvas sizes, unsupported versions and duplicate ids", () => {
    const config = createDefaultThumbnailConfig();
    expect(
      ThumbnailConfigV1Schema.safeParse({
        ...config,
        canvas: { ...config.canvas, width: 1279 },
      }).success,
    ).toBe(false);
    expect(ThumbnailConfigV1Schema.safeParse({ ...config, version: 2 }).success).toBe(false);
    const duplicated = { ...config, layers: [config.layers[0]!, config.layers[0]!] };
    expect(ThumbnailConfigV1Schema.safeParse(duplicated).success).toBe(false);
  });

  it("rejects unknown countries, bad colors and extra layer fields", () => {
    const base = {
      id: "flag-1",
      name: "Flag",
      x: 10,
      y: 10,
      width: 200,
      height: 120,
      type: "flag" as const,
      countryCode: "US",
    };
    const config = createDefaultThumbnailConfig();
    expect(
      ThumbnailConfigV1Schema.safeParse({ ...config, layers: [{ ...base, countryCode: "ZZ" }] })
        .success,
    ).toBe(false);
    expect(
      ThumbnailConfigV1Schema.safeParse({ ...config, layers: [{ ...base, countryCode: "us" }] })
        .success,
    ).toBe(false);
    expect(
      ThumbnailConfigV1Schema.safeParse({ ...config, layers: [{ ...base, borderColor: "red" }] })
        .success,
    ).toBe(false);
    expect(
      ThumbnailConfigV1Schema.safeParse({ ...config, layers: [{ ...base, bogus: true }] }).success,
    ).toBe(false);
  });

  it("defaults layer fields deterministically so parse output hashes identically", async () => {
    const minimal = {
      version: 1,
      canvas: { width: 1280, height: 720, background: "#000000" },
      layers: [
        {
          type: "text",
          id: "t1",
          name: "Title",
          x: 40,
          y: 40,
          width: 600,
          height: 120,
          text: "HELLO",
        },
      ],
      guides: [{ id: "g1", axis: "x", position: 640 }],
    };
    const first = ThumbnailConfigV1Schema.parse(minimal);
    const second = ThumbnailConfigV1Schema.parse(JSON.parse(canonicalize(first)));
    expect(canonicalize(first)).toBe(canonicalize(second));
    expect(await canonicalHash(first)).toBe(await canonicalHash(second));
    const text = first.layers[0]!;
    expect(text.type === "text" && text.fontKey).toBe("bebas-neue");
    expect(text.rotation).toBe(0);
    expect(text.glow).toBeNull();
  });

  it("ships the documented default composition and supports all eight layer types", () => {
    const config = createDefaultThumbnailConfig();
    expect(config.layers.map((layer) => layer.id)).toEqual([
      "bg-base",
      "accent-bar",
      "obstacle-bumper",
      "winner-badge",
      "title",
      "subtitle",
      "flag-winner",
      "marble-winner",
    ]);
    expect(config.guides).toEqual([]);

    const composed = ThumbnailConfigV1Schema.parse({
      version: 1,
      canvas: { width: THUMBNAIL_WIDTH, height: THUMBNAIL_HEIGHT },
      layers: minimalLayers,
      guides: [],
    });
    expect(composed.layers.map((layer) => layer.type)).toEqual([...THUMBNAIL_LAYER_TYPES]);
    expect(composed.canvas.background).toBe("#0b1020");
    expect(composed.layers[5]!.type === "text" && composed.layers[5]!.fontKey).toBe("bebas-neue");
  });

  it("enforces the 80-layer and 24-guide limits at the exact boundary", () => {
    const base = createDefaultThumbnailConfig();
    const layer = {
      ...layerBase,
      type: "flag" as const,
      countryCode: "US",
    };
    const layersAtLimit = Array.from({ length: THUMBNAIL_MAX_LAYERS }, (_, index) => ({
      ...layer,
      id: `flag-${index}`,
    }));
    expect(
      ThumbnailConfigV1Schema.safeParse({ ...base, layers: layersAtLimit, guides: [] }).success,
    ).toBe(true);
    expect(
      ThumbnailConfigV1Schema.safeParse({
        ...base,
        layers: [...layersAtLimit, { ...layer, id: "flag-overflow" }],
        guides: [],
      }).success,
    ).toBe(false);

    const guidesAtLimit = Array.from({ length: THUMBNAIL_MAX_GUIDES }, (_, index) => ({
      id: `guide-${index}`,
      axis: index % 2 === 0 ? ("x" as const) : ("y" as const),
      position: 100 + index,
    }));
    expect(ThumbnailConfigV1Schema.safeParse({ ...base, guides: guidesAtLimit }).success).toBe(
      true,
    );
    expect(
      ThumbnailConfigV1Schema.safeParse({
        ...base,
        guides: [...guidesAtLimit, { id: "guide-overflow", axis: "x", position: 1 }],
      }).success,
    ).toBe(false);
  });

  it("rejects duplicate layer ids and duplicate guide ids", () => {
    const base = createDefaultThumbnailConfig();
    const duplicateLayers = [base.layers[0]!, base.layers[0]!];
    expect(ThumbnailConfigV1Schema.safeParse({ ...base, layers: duplicateLayers }).success).toBe(
      false,
    );
    const guide = { id: "guide-1", axis: "x" as const, position: 640 };
    expect(
      ThumbnailConfigV1Schema.safeParse({ ...base, guides: [guide, { ...guide, position: 320 }] })
        .success,
    ).toBe(false);
  });

  it("validates glow, shadow and layer bounds strictly", () => {
    const config = createDefaultThumbnailConfig();
    const textLayer = config.layers.find((layer) => layer.type === "text")!;
    const parseWith = (layer: Record<string, unknown>) =>
      ThumbnailConfigV1Schema.safeParse({ ...config, layers: [{ ...textLayer, ...layer }] })
        .success;

    expect(
      parseWith({ shadow: { blur: 100, offsetX: -120, offsetY: 120, color: "#000000" } }),
    ).toBe(true);
    expect(parseWith({ shadow: { blur: 101, offsetX: 0, offsetY: 0, color: "#000000" } })).toBe(
      false,
    );
    expect(parseWith({ shadow: { blur: -1, offsetX: 0, offsetY: 0, color: "#000000" } })).toBe(
      false,
    );
    expect(parseWith({ shadow: { blur: 0, offsetX: 121, offsetY: 0, color: "#000000" } })).toBe(
      false,
    );
    expect(parseWith({ shadow: { blur: 0, offsetX: 0, offsetY: 0, color: "red" } })).toBe(false);
    expect(
      parseWith({ shadow: { blur: 0, offsetX: 0, offsetY: 0, color: "#000000", spread: 4 } }),
    ).toBe(false);
    expect(
      parseWith({ shadow: { blur: Number.NaN, offsetX: 0, offsetY: 0, color: "#000000" } }),
    ).toBe(false);
    expect(
      parseWith({
        shadow: { blur: Number.POSITIVE_INFINITY, offsetX: 0, offsetY: 0, color: "#000" },
      }),
    ).toBe(false);
    expect(parseWith({ glow: { blur: 0, color: "#ffffff" } })).toBe(true);
    expect(parseWith({ glow: { blur: 100, color: "#ffffff" } })).toBe(true);
    expect(parseWith({ glow: { blur: 101, color: "#ffffff" } })).toBe(false);
    expect(parseWith({ glow: { blur: -1, color: "#ffffff" } })).toBe(false);
    expect(parseWith({ glow: { blur: 4, color: "#ffffff", offset: 2 } })).toBe(false);

    expect(parseWith({ x: -2000, y: -2000, width: 1, height: 1 })).toBe(true);
    expect(parseWith({ x: 4000, y: 4000, width: 4000, height: 4000 })).toBe(true);
    expect(parseWith({ x: -2001 })).toBe(false);
    expect(parseWith({ y: 4001 })).toBe(false);
    expect(parseWith({ width: 0 })).toBe(false);
    expect(parseWith({ width: 4001 })).toBe(false);
    expect(parseWith({ opacity: 1.1 })).toBe(false);
    expect(parseWith({ opacity: -0.1 })).toBe(false);
    expect(parseWith({ rotation: 361 })).toBe(false);
    expect(parseWith({ rotation: Number.NaN })).toBe(false);
    expect(parseWith({ name: "   " })).toBe(false);
    expect(parseWith({ id: "bad id!" })).toBe(false);
    expect(parseWith({ visible: "yes" })).toBe(false);
  });

  it("rejects malformed, missing and unknown config inputs", () => {
    const config = createDefaultThumbnailConfig();
    expect(ThumbnailConfigV1Schema.safeParse({ ...config, extra: true }).success).toBe(false);
    expect(ThumbnailConfigV1Schema.safeParse({ ...config, guides: undefined }).success).toBe(false);
    expect(
      ThumbnailConfigV1Schema.safeParse({
        ...config,
        canvas: { ...config.canvas, extra: 1 },
      }).success,
    ).toBe(false);
    expect(
      ThumbnailConfigV1Schema.safeParse({
        ...config,
        canvas: { width: 1280 },
      }).success,
    ).toBe(false);
    expect(
      ThumbnailConfigV1Schema.safeParse({ ...config, layers: [{ id: "x", type: "unknown" }] })
        .success,
    ).toBe(false);
    expect(
      ThumbnailConfigV1Schema.safeParse({
        ...config,
        layers: [{ ...layerBase, id: "t", type: "text", text: "" }],
      }).success,
    ).toBe(false);
    expect(
      ThumbnailConfigV1Schema.safeParse({
        ...config,
        layers: [{ ...layerBase, id: "i", type: "image" }],
      }).success,
    ).toBe(false);
    expect(
      ThumbnailConfigV1Schema.safeParse({
        ...config,
        guides: [{ id: "g", axis: "z", position: 10 }],
      }).success,
    ).toBe(false);
    expect(
      ThumbnailConfigV1Schema.safeParse({
        ...config,
        guides: [{ id: "g", axis: "x", position: 4001 }],
      }).success,
    ).toBe(false);
    expect(
      ThumbnailConfigV1Schema.safeParse({
        ...config,
        guides: [{ id: "g", axis: "x", position: 10, extra: true }],
      }).success,
    ).toBe(false);
  });

  it("hashes canonical JSON deterministically and detects any config change", async () => {
    const config = createDefaultThumbnailConfig();
    const reordered = {
      guides: config.guides,
      layers: config.layers,
      canvas: config.canvas,
      version: config.version,
    };
    expect(canonicalize(reordered)).toBe(canonicalize(config));
    const firstHash = await canonicalHash(config);
    expect(firstHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await canonicalHash(JSON.parse(canonicalize(config)))).toBe(firstHash);

    const changed = {
      ...config,
      layers: config.layers.map((layer, index) =>
        index === config.layers.length - 1 ? { ...layer, opacity: 0.5 } : layer,
      ),
    };
    expect(await canonicalHash(changed)).not.toBe(firstHash);
  });

  it("validates create/update/export request payloads", () => {
    const config = createDefaultThumbnailConfig();
    expect(ThumbnailCreateSchema.parse({ name: "Hero", config }).name).toBe("Hero");
    expect(ThumbnailCreateSchema.safeParse({ name: "Hero", extra: 1 }).success).toBe(false);
    expect(ThumbnailUpdateSchema.safeParse({}).success).toBe(false);
    expect(ThumbnailUpdateSchema.parse({ name: "Renamed" }).name).toBe("Renamed");
    expect(
      ThumbnailExportSchema.safeParse({
        format: "png",
        width: 1280,
        height: 720,
        dataBase64: "AAAA",
        configHash: "a".repeat(64),
      }).success,
    ).toBe(true);
    expect(
      ThumbnailExportSchema.safeParse({
        format: "png",
        width: 1920,
        height: 1080,
        dataBase64: "AAAA",
        configHash: "a".repeat(64),
      }).success,
    ).toBe(false);
  });

  it("exposes bundled OFL fonts and typography presets", () => {
    expect(Object.keys(THUMBNAIL_FONTS).sort()).toEqual(["archivo-black", "bebas-neue", "inter"]);
    for (const font of Object.values(THUMBNAIL_FONTS)) {
      expect(font.file.startsWith("/fonts/")).toBe(true);
      expect(font.family.length).toBeGreaterThan(0);
    }
    expect(THUMBNAIL_TEXT_PRESETS.map((preset) => preset.key)).toEqual([
      "headline",
      "impact",
      "caption",
      "badge",
    ]);
  });

  it("keeps the font manifest, binary files and OFL licenses consistent with shared-types", () => {
    interface FontManifest {
      version: number;
      fonts: Array<{
        id: string;
        name: string;
        family: string;
        file: string;
        weight: string;
        style: string;
        license: { name: string; source: string; file: string };
      }>;
    }
    const manifest = JSON.parse(
      readFileSync(path.join(FONTS_ROOT, "manifest.json"), "utf8"),
    ) as FontManifest;
    expect(manifest.version).toBe(1);
    expect(manifest.fonts.map((entry) => entry.id).sort()).toEqual(
      Object.keys(THUMBNAIL_FONTS).sort(),
    );
    for (const entry of manifest.fonts) {
      const definition = THUMBNAIL_FONTS[entry.id as keyof typeof THUMBNAIL_FONTS];
      expect(definition).toBeDefined();
      expect(entry.family).toBe(definition.family);
      expect(entry.weight).toBe(definition.weight);
      expect(entry.style).toBe(definition.style);
      expect(`/fonts/${entry.file}`).toBe(definition.file);
      expect(entry.license.name).toBe("OFL-1.1");
      expect(entry.license.source.startsWith("https://github.com/google/fonts/")).toBe(true);

      const fontBytes = readFileSync(path.join(FONTS_ROOT, entry.file));
      expect(fontBytes.length).toBeGreaterThan(1000);
      // TrueType sfnt version (0x00010000) proves the bundled file is a real TTF.
      expect([...fontBytes.subarray(0, 4)]).toEqual([0, 1, 0, 0]);

      const licenseText = readFileSync(path.join(FONTS_ROOT, entry.license.file), "utf8");
      expect(licenseText).toContain("SIL OPEN FONT LICENSE Version 1.1");
    }
    const licenseSummary = readFileSync(path.join(FONTS_ROOT, "LICENSES.txt"), "utf8");
    expect(licenseSummary).toContain("SIL Open Font License 1.1");
    for (const definition of Object.values(THUMBNAIL_FONTS)) {
      expect(licenseSummary).toContain(definition.family);
      expect(licenseSummary).toContain(definition.file.replace(/^\/fonts\//, ""));
    }
  });
});
