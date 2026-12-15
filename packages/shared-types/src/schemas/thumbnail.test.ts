import { describe, expect, it } from "vitest";
import { canonicalHash } from "../hash.js";
import { canonicalize } from "../json.js";
import {
  THUMBNAIL_FONTS,
  THUMBNAIL_HEIGHT,
  THUMBNAIL_TEXT_PRESETS,
  THUMBNAIL_WIDTH,
  ThumbnailConfigV1Schema,
  ThumbnailCreateSchema,
  ThumbnailExportSchema,
  ThumbnailUpdateSchema,
  createDefaultThumbnailConfig,
} from "./thumbnail.js";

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
});
