import { z } from "zod";
import { isCountryCode } from "../countries.js";
import { HexChecksumSchema, IdSchema } from "./common.js";

/**
 * Thumbnail Studio configs are versioned pure data. The web editor renders the
 * exact same object with Canvas 2D, so the API can validate, canonicalize and
 * hash a config without depending on a browser or canvas implementation.
 */

export const THUMBNAIL_WIDTH = 1280;
export const THUMBNAIL_HEIGHT = 720;
export const THUMBNAIL_CONFIG_VERSION = 1;
export const THUMBNAIL_MAX_LAYERS = 80;
export const THUMBNAIL_MAX_GUIDES = 24;

export const THUMBNAIL_FONT_KEYS = ["bebas-neue", "archivo-black", "inter"] as const;
export const ThumbnailFontKeySchema = z.enum(THUMBNAIL_FONT_KEYS);
export type ThumbnailFontKey = z.output<typeof ThumbnailFontKeySchema>;

export interface ThumbnailFontDefinition {
  key: ThumbnailFontKey;
  label: string;
  /** CSS font-family name registered through FontFace before drawing. */
  family: string;
  /** Web path served from assets/fonts via Vite's publicDir. */
  file: string;
  /** CSS font-weight descriptor (a range for the Inter variable font). */
  weight: string;
  style: string;
}

export const THUMBNAIL_FONTS: Readonly<Record<ThumbnailFontKey, ThumbnailFontDefinition>> = {
  "bebas-neue": {
    key: "bebas-neue",
    label: "Bebas Neue",
    family: "Bebas Neue",
    file: "/fonts/bebas-neue/BebasNeue-Regular.ttf",
    weight: "400",
    style: "normal",
  },
  "archivo-black": {
    key: "archivo-black",
    label: "Archivo Black",
    family: "Archivo Black",
    file: "/fonts/archivo-black/ArchivoBlack-Regular.ttf",
    weight: "400",
    style: "normal",
  },
  inter: {
    key: "inter",
    label: "Inter",
    family: "Inter",
    file: "/fonts/inter/Inter-Variable.ttf",
    weight: "100 900",
    style: "normal",
  },
};

export const ColorSchema = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, "Color must be hex like #ffcc00");

const CountryRefSchema = z
  .string()
  .regex(/^[A-Z]{2}$/, "Country code must be an ISO 3166-1 alpha-2 code")
  .refine((code) => isCountryCode(code), "Country code is not in the catalog");

const LayerIdSchema = z
  .string()
  .trim()
  .min(1, "Layer id is required")
  .max(60, "Layer id is too long")
  .regex(/^[a-zA-Z0-9_-]+$/, "Layer ids may only contain letters, numbers, - and _");

export const ThumbnailShadowSchema = z
  .object({
    blur: z.number().finite().min(0).max(100),
    offsetX: z.number().finite().min(-120).max(120),
    offsetY: z.number().finite().min(-120).max(120),
    color: ColorSchema,
  })
  .strict();

export const ThumbnailGlowSchema = z
  .object({
    blur: z.number().finite().min(0).max(100),
    color: ColorSchema,
  })
  .strict();

const layerBase = {
  id: LayerIdSchema,
  name: z.string().trim().min(1, "Layer name is required").max(60, "Layer name is too long"),
  x: z.number().finite().min(-2000).max(4000),
  y: z.number().finite().min(-2000).max(4000),
  width: z.number().finite().min(1).max(4000),
  height: z.number().finite().min(1).max(4000),
  rotation: z.number().finite().min(-360).max(360).default(0),
  opacity: z.number().finite().min(0).max(1).default(1),
  visible: z.boolean().default(true),
  locked: z.boolean().default(false),
  shadow: ThumbnailShadowSchema.nullable().default(null),
  glow: ThumbnailGlowSchema.nullable().default(null),
};

export const BackgroundLayerSchema = z
  .object({
    ...layerBase,
    type: z.literal("background"),
    style: z.enum(["linear", "radial"]).default("linear"),
    from: ColorSchema,
    to: ColorSchema,
    angle: z.number().finite().min(0).max(360).default(135),
  })
  .strict();

export const ImageLayerSchema = z
  .object({
    ...layerBase,
    type: z.literal("image"),
    assetId: IdSchema,
    fit: z.enum(["cover", "contain", "fill"]).default("cover"),
    cornerRadius: z.number().finite().min(0).max(2000).default(0),
    alt: z.string().trim().max(120).default(""),
  })
  .strict();

export const FlagLayerSchema = z
  .object({
    ...layerBase,
    type: z.literal("flag"),
    countryCode: CountryRefSchema,
    shape: z.enum(["rect", "circle", "rounded"]).default("rounded"),
    cornerRadius: z.number().finite().min(0).max(1000).default(24),
    borderColor: ColorSchema.default("#ffffff"),
    borderWidth: z.number().finite().min(0).max(40).default(0),
  })
  .strict();

export const MarbleLayerSchema = z
  .object({
    ...layerBase,
    type: z.literal("marble"),
    countryCode: CountryRefSchema,
    colorPrimary: ColorSchema.default("#3b82f6"),
    colorSecondary: ColorSchema.default("#f8fafc"),
    colorTertiary: ColorSchema.default("#f59e0b"),
    pattern: z.enum(["solid", "split", "swirl", "tricolor"]).default("split"),
    shine: z.number().finite().min(0).max(1).default(0.6),
  })
  .strict();

export const ObstacleLayerSchema = z
  .object({
    ...layerBase,
    type: z.literal("obstacle"),
    kind: z.enum(["bumper", "spinner", "ramp", "block", "ring"]).default("bumper"),
    fill: ColorSchema.default("#334155"),
    accent: ColorSchema.default("#f59e0b"),
    strokeColor: ColorSchema.default("#0f172a"),
    strokeWidth: z.number().finite().min(0).max(40).default(4),
  })
  .strict();

export const TextLayerSchema = z
  .object({
    ...layerBase,
    type: z.literal("text"),
    text: z.string().min(1, "Text is required").max(240, "Text is too long"),
    fontKey: ThumbnailFontKeySchema.default("bebas-neue"),
    fontSize: z.number().finite().min(8).max(400).default(96),
    fontWeight: z.number().int().min(100).max(900).default(700),
    color: ColorSchema.default("#ffffff"),
    align: z.enum(["left", "center", "right"]).default("left"),
    verticalAlign: z.enum(["top", "middle", "bottom"]).default("middle"),
    lineHeight: z.number().finite().min(0.7).max(2).default(1),
    letterSpacing: z.number().finite().min(-20).max(80).default(0),
    strokeColor: ColorSchema.default("#000000"),
    strokeWidth: z.number().finite().min(0).max(40).default(0),
    uppercase: z.boolean().default(false),
  })
  .strict();

export const ShapeLayerSchema = z
  .object({
    ...layerBase,
    type: z.literal("shape"),
    shape: z
      .enum(["rect", "rounded-rect", "circle", "ellipse", "triangle", "line"])
      .default("rounded-rect"),
    fill: ColorSchema.nullable().default("#f59e0b"),
    strokeColor: ColorSchema.default("#ffffff"),
    strokeWidth: z.number().finite().min(0).max(40).default(0),
    cornerRadius: z.number().finite().min(0).max(2000).default(24),
  })
  .strict();

export const WinnerLayerSchema = z
  .object({
    ...layerBase,
    type: z.literal("winner"),
    countryCode: CountryRefSchema,
    title: z.string().trim().min(1, "Winner title is required").max(60).default("WINNER"),
    subtitle: z.string().trim().max(80).default(""),
    accent: ColorSchema.default("#ffd43b"),
    accentSecondary: ColorSchema.default("#ff8a00"),
    showCrown: z.boolean().default(true),
    showFlag: z.boolean().default(true),
  })
  .strict();

export const ThumbnailLayerSchema = z.discriminatedUnion("type", [
  BackgroundLayerSchema,
  ImageLayerSchema,
  FlagLayerSchema,
  MarbleLayerSchema,
  ObstacleLayerSchema,
  TextLayerSchema,
  ShapeLayerSchema,
  WinnerLayerSchema,
]);

export type ThumbnailLayer = z.output<typeof ThumbnailLayerSchema>;
export type ThumbnailLayerInput = z.input<typeof ThumbnailLayerSchema>;
export type BackgroundLayer = z.output<typeof BackgroundLayerSchema>;
export type ImageLayer = z.output<typeof ImageLayerSchema>;
export type FlagLayer = z.output<typeof FlagLayerSchema>;
export type MarbleLayer = z.output<typeof MarbleLayerSchema>;
export type ObstacleLayer = z.output<typeof ObstacleLayerSchema>;
export type TextLayer = z.output<typeof TextLayerSchema>;
export type ShapeLayer = z.output<typeof ShapeLayerSchema>;
export type WinnerLayer = z.output<typeof WinnerLayerSchema>;
export type ThumbnailLayerType = ThumbnailLayer["type"];

export const THUMBNAIL_LAYER_TYPES = [
  "background",
  "image",
  "flag",
  "marble",
  "obstacle",
  "text",
  "shape",
  "winner",
] as const;

export const ThumbnailGuideSchema = z
  .object({
    id: LayerIdSchema,
    axis: z.enum(["x", "y"]),
    position: z.number().finite().min(-2000).max(4000),
  })
  .strict();

export type ThumbnailGuide = z.output<typeof ThumbnailGuideSchema>;

export const ThumbnailCanvasSchema = z
  .object({
    width: z.literal(THUMBNAIL_WIDTH),
    height: z.literal(THUMBNAIL_HEIGHT),
    background: ColorSchema.default("#0b1020"),
  })
  .strict();

export const ThumbnailConfigV1Schema = z
  .object({
    version: z.literal(THUMBNAIL_CONFIG_VERSION),
    canvas: ThumbnailCanvasSchema,
    layers: z
      .array(ThumbnailLayerSchema)
      .max(THUMBNAIL_MAX_LAYERS, "A thumbnail may contain at most 80 layers"),
    guides: z
      .array(ThumbnailGuideSchema)
      .max(THUMBNAIL_MAX_GUIDES, "A thumbnail may contain at most 24 guides"),
  })
  .strict()
  .superRefine((config, context) => {
    const seen = new Set<string>();
    config.layers.forEach((layer, index) => {
      if (seen.has(layer.id)) {
        context.addIssue({
          code: "custom",
          path: ["layers", index, "id"],
          message: `Duplicate layer id "${layer.id}"`,
        });
      }
      seen.add(layer.id);
    });
    const seenGuides = new Set<string>();
    config.guides.forEach((guide, index) => {
      if (seenGuides.has(guide.id)) {
        context.addIssue({
          code: "custom",
          path: ["guides", index, "id"],
          message: `Duplicate guide id "${guide.id}"`,
        });
      }
      seenGuides.add(guide.id);
    });
  });

export type ThumbnailConfigV1 = z.output<typeof ThumbnailConfigV1Schema>;
export type ThumbnailConfigV1Input = z.input<typeof ThumbnailConfigV1Schema>;

/** Legacy or unsupported versions fail loudly instead of rendering a guess. */
export const ThumbnailConfigSchema = ThumbnailConfigV1Schema;

export interface ThumbnailTextPreset {
  key: string;
  label: string;
  fontKey: ThumbnailFontKey;
  fontSize: number;
  fontWeight: number;
  letterSpacing: number;
  lineHeight: number;
  uppercase: boolean;
  color: string;
  shadow: z.output<typeof ThumbnailShadowSchema> | null;
  glow: z.output<typeof ThumbnailGlowSchema> | null;
}

export const THUMBNAIL_TEXT_PRESETS: readonly ThumbnailTextPreset[] = [
  {
    key: "headline",
    label: "Headline",
    fontKey: "bebas-neue",
    fontSize: 148,
    fontWeight: 400,
    letterSpacing: 1,
    lineHeight: 0.92,
    uppercase: true,
    color: "#ffffff",
    shadow: { blur: 0, offsetX: 0, offsetY: 8, color: "#000000cc" },
    glow: null,
  },
  {
    key: "impact",
    label: "Impact",
    fontKey: "archivo-black",
    fontSize: 92,
    fontWeight: 400,
    letterSpacing: -1,
    lineHeight: 1.02,
    uppercase: true,
    color: "#ffe066",
    shadow: { blur: 0, offsetX: 0, offsetY: 6, color: "#000000dd" },
    glow: { blur: 24, color: "#ffb70366" },
  },
  {
    key: "caption",
    label: "Caption",
    fontKey: "inter",
    fontSize: 38,
    fontWeight: 700,
    letterSpacing: 0,
    lineHeight: 1.15,
    uppercase: false,
    color: "#e2e8f0",
    shadow: { blur: 0, offsetX: 0, offsetY: 3, color: "#000000aa" },
    glow: null,
  },
  {
    key: "badge",
    label: "Badge",
    fontKey: "inter",
    fontSize: 30,
    fontWeight: 800,
    letterSpacing: 4,
    lineHeight: 1,
    uppercase: true,
    color: "#0b1020",
    shadow: null,
    glow: null,
  },
];

export const THUMBNAIL_EXPORT_FORMATS = ["png", "jpeg"] as const;
export const ThumbnailExportFormatSchema = z.enum(THUMBNAIL_EXPORT_FORMATS);
export type ThumbnailExportFormat = z.output<typeof ThumbnailExportFormatSchema>;

export const ThumbnailCreateSchema = z
  .object({
    name: z.string().trim().min(1, "Thumbnail name is required").max(80, "Name is too long"),
    raceId: IdSchema.nullable().optional(),
    config: ThumbnailConfigV1Schema.optional(),
  })
  .strict();

export type ThumbnailCreate = z.output<typeof ThumbnailCreateSchema>;
export type ThumbnailCreateInput = z.input<typeof ThumbnailCreateSchema>;

export const ThumbnailUpdateSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Thumbnail name is required")
      .max(80, "Name is too long")
      .optional(),
    raceId: IdSchema.nullable().optional(),
    config: ThumbnailConfigV1Schema.optional(),
  })
  .strict()
  .refine(
    (value) => value.name !== undefined || value.raceId !== undefined || value.config !== undefined,
    {
      message: "Provide at least one of name, raceId or config",
    },
  );

export type ThumbnailUpdate = z.output<typeof ThumbnailUpdateSchema>;

export const ThumbnailExportSchema = z
  .object({
    format: ThumbnailExportFormatSchema,
    width: z.literal(THUMBNAIL_WIDTH),
    height: z.literal(THUMBNAIL_HEIGHT),
    dataBase64: z
      .string()
      .min(4, "Export data is missing")
      .max(20_000_000, "Export data exceeds the 15 MB limit")
      .regex(/^[A-Za-z0-9+/]+={0,2}$/, "Export data must be base64"),
    /** Hash of the saved config the client rendered; rejects stale exports. */
    configHash: HexChecksumSchema,
  })
  .strict();

export type ThumbnailExport = z.output<typeof ThumbnailExportSchema>;

export const ThumbnailAssetUploadSchema = z
  .object({
    name: z.string().trim().min(1, "Image name is required").max(120, "Image name is too long"),
    mimeType: z.enum(["image/png", "image/jpeg"]),
    dataBase64: z
      .string()
      .min(4, "Image data is missing")
      .max(20_000_000, "Image data exceeds the 15 MB limit")
      .regex(/^[A-Za-z0-9+/]+={0,2}$/, "Image data must be base64"),
    metadata: z
      .object({
        source: z.enum(["upload", "trace-still"]).default("upload"),
        raceId: IdSchema.optional(),
        runId: IdSchema.optional(),
        tick: z.number().int().min(0).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type ThumbnailAssetUpload = z.output<typeof ThumbnailAssetUploadSchema>;

export interface DefaultThumbnailOptions {
  projectName?: string;
  raceName?: string;
  winner?: { countryCode?: string; name?: string } | null;
}

function safeCountry(code: string | undefined): string {
  return code && isCountryCode(code) ? code : "US";
}

export function createDefaultThumbnailConfig(
  options: DefaultThumbnailOptions = {},
): ThumbnailConfigV1 {
  const winnerCountry = safeCountry(options.winner?.countryCode);
  const titleSource = (options.raceName || options.projectName || "Marble Race").toUpperCase();
  const subtitle = options.winner?.name
    ? `${options.winner.name} takes the crown`
    : options.projectName
      ? `${options.projectName} · Grand Final`
      : "Grand Final · Live from the arena";
  return ThumbnailConfigV1Schema.parse({
    version: THUMBNAIL_CONFIG_VERSION,
    canvas: { width: THUMBNAIL_WIDTH, height: THUMBNAIL_HEIGHT, background: "#070b18" },
    layers: [
      {
        type: "background",
        id: "bg-base",
        name: "Arena backdrop",
        x: 0,
        y: 0,
        width: THUMBNAIL_WIDTH,
        height: THUMBNAIL_HEIGHT,
        style: "linear",
        from: "#0d1b3e",
        to: "#04060d",
        angle: 135,
      },
      {
        type: "shape",
        id: "accent-bar",
        name: "Accent bar",
        x: 0,
        y: 648,
        width: THUMBNAIL_WIDTH,
        height: 72,
        shape: "rect",
        fill: "#f59e0b",
        glow: { blur: 30, color: "#f59e0b88" },
      },
      {
        type: "obstacle",
        id: "obstacle-bumper",
        name: "Bumper obstacle",
        x: 48,
        y: 486,
        width: 168,
        height: 168,
        kind: "bumper",
        opacity: 0.9,
      },
      {
        type: "winner",
        id: "winner-badge",
        name: "Winner emphasis",
        x: 852,
        y: 56,
        width: 372,
        height: 536,
        countryCode: winnerCountry,
        title: "WINNER",
        subtitle: options.winner?.name ?? "Champion",
        accent: "#ffd43b",
        accentSecondary: "#ff8a00",
      },
      {
        type: "text",
        id: "title",
        name: "Headline",
        x: 64,
        y: 128,
        width: 760,
        height: 300,
        text: titleSource,
        fontKey: "bebas-neue",
        fontSize: 172,
        fontWeight: 400,
        color: "#ffffff",
        align: "left",
        verticalAlign: "middle",
        lineHeight: 0.9,
        uppercase: true,
        shadow: { blur: 0, offsetX: 0, offsetY: 10, color: "#000000dd" },
        glow: { blur: 26, color: "#3b82f655" },
      },
      {
        type: "text",
        id: "subtitle",
        name: "Subtitle",
        x: 68,
        y: 430,
        width: 700,
        height: 120,
        text: subtitle,
        fontKey: "inter",
        fontSize: 42,
        fontWeight: 700,
        color: "#e2e8f0",
        align: "left",
        verticalAlign: "middle",
        lineHeight: 1.15,
        shadow: { blur: 0, offsetX: 0, offsetY: 3, color: "#000000aa" },
      },
      {
        type: "flag",
        id: "flag-winner",
        name: "Winner flag",
        x: 68,
        y: 552,
        width: 128,
        height: 82,
        countryCode: winnerCountry,
        shape: "rounded",
        cornerRadius: 12,
        borderColor: "#ffffff",
        borderWidth: 4,
      },
      {
        type: "marble",
        id: "marble-winner",
        name: "Winner marble",
        x: 232,
        y: 540,
        width: 108,
        height: 108,
        countryCode: winnerCountry,
        colorPrimary: "#2563eb",
        colorSecondary: "#f8fafc",
        colorTertiary: "#dc2626",
        pattern: "split",
        shine: 0.65,
      },
    ],
    guides: [],
  });
}
