import {
  THUMBNAIL_FONTS,
  THUMBNAIL_HEIGHT,
  THUMBNAIL_WIDTH,
  getCountry,
  type ThumbnailConfigV1,
  type ThumbnailFontKey,
  type ThumbnailLayer,
} from "@marble-studio/shared-types";
import { API_ORIGIN } from "@/lib/api";
import { fitWrappedTextBlock } from "./thumbnail-text-fit";

let fontsPromise: Promise<void> | null = null;

/**
 * Registers the bundled OFL fonts through FontFace before any text is drawn.
 * Canvas text silently falls back to system fonts when a face is missing, so
 * both preview and export await this loader to keep reloads identical.
 */
export function ensureThumbnailFontsLoaded(): Promise<void> {
  if (!fontsPromise) {
    fontsPromise = (async () => {
      if (typeof document === "undefined" || !("fonts" in document)) {
        throw new Error("The browser does not expose the CSS Font Loading API");
      }
      const definitions = Object.values(THUMBNAIL_FONTS);
      await Promise.all(
        definitions.map(async (definition) => {
          const url = new URL(definition.file, window.location.origin).toString();
          let face: FontFace;
          try {
            face = new FontFace(definition.family, `url("${url}")`, {
              weight: definition.weight,
              style: definition.style,
            });
          } catch {
            face = new FontFace(definition.family, `url("${url}")`);
          }
          await face.load();
          document.fonts.add(face);
        }),
      );
      await document.fonts.ready;
    })().catch((error: unknown) => {
      fontsPromise = null;
      throw new Error(
        `Thumbnail fonts could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }
  return fontsPromise;
}

export function flagAssetKey(countryCode: string): string {
  return `flag:${countryCode}`;
}

export function imageAssetKey(assetId: string): string {
  return `asset:${assetId}`;
}

/**
 * Resolves flags (same-origin static assets) and API media (cross-origin,
 * loaded with CORS) to images that can be painted onto an exportable canvas.
 */
export class ThumbnailAssetCache {
  private readonly pending = new Map<string, Promise<HTMLImageElement | null>>();
  private readonly resolved = new Map<string, HTMLImageElement | null>();

  constructor(private readonly apiOrigin: string = API_ORIGIN) {}

  private load(key: string, src: string, cors: boolean): Promise<HTMLImageElement | null> {
    const existing = this.pending.get(key);
    if (existing) {
      return existing;
    }
    const promise = new Promise<HTMLImageElement | null>((resolve) => {
      const image = new Image();
      if (cors) {
        image.crossOrigin = "anonymous";
      }
      image.decoding = "sync";
      let settled = false;
      const complete = (value: HTMLImageElement | null) => {
        if (settled) {
          return;
        }
        settled = true;
        this.resolved.set(key, value);
        resolve(value);
      };
      image.onload = () => {
        // `onload` can fire before the bitmap is decoded; painting an
        // undecoded image on the first draw produces subtly different pixels
        // than later draws, which broke reload-identical exports.
        if (typeof image.decode === "function") {
          image.decode().then(
            () => complete(image),
            () => complete(image),
          );
        } else {
          complete(image);
        }
      };
      image.onerror = () => {
        complete(null);
      };
      image.src = src;
    });
    this.pending.set(key, promise);
    return promise;
  }

  loadFlag(countryCode: string): Promise<HTMLImageElement | null> {
    const country = getCountry(countryCode);
    const src = country?.flag ?? `/flags/${countryCode.toLowerCase()}.png`;
    return this.load(flagAssetKey(countryCode), src, false);
  }

  loadAsset(assetId: string): Promise<HTMLImageElement | null> {
    return this.load(imageAssetKey(assetId), `${this.apiOrigin}/api/media/${assetId}`, true);
  }

  /** Synchronous lookup for draw calls after `preload` has completed. */
  image(key: string): HTMLImageElement | null {
    return this.resolved.get(key) ?? null;
  }

  async preload(config: ThumbnailConfigV1): Promise<void> {
    const tasks: Array<Promise<unknown>> = [];
    const seenFlags = new Set<string>();
    const seenAssets = new Set<string>();
    for (const layer of config.layers) {
      if (layer.type === "flag" || layer.type === "marble" || layer.type === "winner") {
        if (!seenFlags.has(layer.countryCode)) {
          seenFlags.add(layer.countryCode);
          tasks.push(this.loadFlag(layer.countryCode));
        }
      }
      if (layer.type === "image" && !seenAssets.has(layer.assetId)) {
        seenAssets.add(layer.assetId);
        tasks.push(this.loadAsset(layer.assetId));
      }
    }
    await Promise.all(tasks);
  }
}

export async function preloadThumbnailAssets(
  config: ThumbnailConfigV1,
  assets: ThumbnailAssetCache,
): Promise<void> {
  await Promise.all([ensureThumbnailFontsLoaded(), assets.preload(config)]);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function withAlpha(color: string, alpha: number): string {
  const hex = color.replace("#", "");
  let red: number;
  let green: number;
  let blue: number;
  let baseAlpha = 1;
  if (hex.length === 3) {
    red = parseInt(hex[0]! + hex[0]!, 16);
    green = parseInt(hex[1]! + hex[1]!, 16);
    blue = parseInt(hex[2]! + hex[2]!, 16);
  } else if (hex.length === 6 || hex.length === 8) {
    red = parseInt(hex.slice(0, 2), 16);
    green = parseInt(hex.slice(2, 4), 16);
    blue = parseInt(hex.slice(4, 6), 16);
    if (hex.length === 8) {
      baseAlpha = parseInt(hex.slice(6, 8), 16) / 255;
    }
  } else {
    return color;
  }
  return `rgba(${red}, ${green}, ${blue}, ${clamp(alpha * baseAlpha, 0, 1)})`;
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = clamp(radius, 0, Math.min(width, height) / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource & {
    naturalWidth?: number;
    naturalHeight?: number;
    width: number;
    height: number;
  },
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const iw = image.naturalWidth || image.width;
  const ih = image.naturalHeight || image.height;
  if (iw <= 0 || ih <= 0) {
    return;
  }
  const scale = Math.max(width / iw, height / ih);
  const sw = width / scale;
  const sh = height / scale;
  const sx = (iw - sw) / 2;
  const sy = (ih - sh) / 2;
  ctx.drawImage(image, sx, sy, sw, sh, x, y, width, height);
}

function drawContain(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource & {
    naturalWidth?: number;
    naturalHeight?: number;
    width: number;
    height: number;
  },
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const iw = image.naturalWidth || image.width;
  const ih = image.naturalHeight || image.height;
  if (iw <= 0 || ih <= 0) {
    return;
  }
  const scale = Math.min(width / iw, height / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  ctx.drawImage(image, x + (width - dw) / 2, y + (height - dh) / 2, dw, dh);
}

function applyEffects(
  ctx: CanvasRenderingContext2D,
  layer: ThumbnailLayer,
  draw: () => void,
): void {
  if (layer.glow && layer.glow.blur > 0) {
    ctx.save();
    ctx.shadowColor = layer.glow.color;
    ctx.shadowBlur = layer.glow.blur;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    draw();
    ctx.restore();
  }
  if (layer.shadow) {
    ctx.save();
    ctx.shadowColor = layer.shadow.color;
    ctx.shadowBlur = layer.shadow.blur;
    ctx.shadowOffsetX = layer.shadow.offsetX;
    ctx.shadowOffsetY = layer.shadow.offsetY;
    draw();
    ctx.restore();
  }
  draw();
}

function fontFamily(fontKey: ThumbnailFontKey): string {
  return `"${THUMBNAIL_FONTS[fontKey].family}", sans-serif`;
}

function cssFont(fontKey: ThumbnailFontKey, fontSize: number, fontWeight: number): string {
  return `${fontWeight} ${fontSize}px ${fontFamily(fontKey)}`;
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (paragraph.trim().length === 0) {
      lines.push("");
      continue;
    }
    const words = paragraph.split(/\s+/).filter(Boolean);
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth || !current) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) {
      lines.push(current);
    }
  }
  return lines.length > 0 ? lines : [""];
}

function fitFontSize(
  ctx: CanvasRenderingContext2D,
  text: string,
  fontKey: ThumbnailFontKey,
  fontWeight: number,
  maxWidth: number,
  startSize: number,
  minSize: number,
): number {
  let size = Math.max(minSize, startSize);
  while (size > minSize) {
    ctx.font = cssFont(fontKey, size, fontWeight);
    if (ctx.measureText(text).width <= maxWidth) {
      break;
    }
    size -= 1;
  }
  return size;
}

function drawBackground(
  ctx: CanvasRenderingContext2D,
  layer: Extract<ThumbnailLayer, { type: "background" }>,
  width: number,
  height: number,
): void {
  ctx.fillStyle = layer.to;
  ctx.fillRect(0, 0, width, height);
  if (layer.style === "radial") {
    const gradient = ctx.createRadialGradient(
      width / 2,
      height / 2,
      0,
      width / 2,
      height / 2,
      Math.hypot(width, height) / 2,
    );
    gradient.addColorStop(0, layer.from);
    gradient.addColorStop(1, layer.to);
    ctx.fillStyle = gradient;
  } else {
    const radians = ((layer.angle - 90) * Math.PI) / 180;
    const dirX = Math.cos(radians);
    const dirY = Math.sin(radians);
    const length = Math.abs(width * dirX) + Math.abs(height * dirY);
    const cx = width / 2;
    const cy = height / 2;
    const gradient = ctx.createLinearGradient(
      cx - (dirX * length) / 2,
      cy - (dirY * length) / 2,
      cx + (dirX * length) / 2,
      cy + (dirY * length) / 2,
    );
    gradient.addColorStop(0, layer.from);
    gradient.addColorStop(1, layer.to);
    ctx.fillStyle = gradient;
  }
  ctx.fillRect(0, 0, width, height);
}

function drawImageLayer(
  ctx: CanvasRenderingContext2D,
  layer: Extract<ThumbnailLayer, { type: "image" }>,
  width: number,
  height: number,
  assets: ThumbnailAssetCache,
): void {
  const image = assets.image(imageAssetKey(layer.assetId));
  ctx.save();
  if (layer.cornerRadius > 0) {
    roundedRectPath(ctx, 0, 0, width, height, layer.cornerRadius);
    ctx.clip();
  }
  if (!image) {
    ctx.fillStyle = "#1f2937";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#94a3b8";
    ctx.font = `700 ${Math.max(12, Math.min(width, height) * 0.12)}px ${fontFamily("inter")}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(layer.alt || "Image unavailable", width / 2, height / 2, width * 0.9);
  } else if (layer.fit === "fill") {
    ctx.drawImage(image, 0, 0, width, height);
  } else if (layer.fit === "contain") {
    ctx.fillStyle = withAlpha("#0b1020", 0.45);
    ctx.fillRect(0, 0, width, height);
    drawContain(ctx, image, 0, 0, width, height);
  } else {
    drawCover(ctx, image, 0, 0, width, height);
  }
  ctx.restore();
}

function flagShapePath(
  ctx: CanvasRenderingContext2D,
  layer: Extract<ThumbnailLayer, { type: "flag" }>,
  width: number,
  height: number,
): void {
  if (layer.shape === "circle") {
    const radius = Math.min(width, height) / 2;
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, radius, 0, Math.PI * 2);
    ctx.closePath();
  } else if (layer.shape === "rounded") {
    roundedRectPath(ctx, 0, 0, width, height, layer.cornerRadius);
  } else {
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
  }
}

function drawFlagLayer(
  ctx: CanvasRenderingContext2D,
  layer: Extract<ThumbnailLayer, { type: "flag" }>,
  width: number,
  height: number,
  assets: ThumbnailAssetCache,
): void {
  const image = assets.image(flagAssetKey(layer.countryCode));
  const shape = layer.shape;
  const targetX = shape === "circle" ? (width - Math.min(width, height)) / 2 : 0;
  const targetY = shape === "circle" ? (height - Math.min(width, height)) / 2 : 0;
  const targetW = shape === "circle" ? Math.min(width, height) : width;
  const targetH = shape === "circle" ? Math.min(width, height) : height;

  ctx.save();
  flagShapePath(ctx, layer, width, height);
  ctx.clip();
  if (image) {
    drawCover(ctx, image, targetX, targetY, targetW, targetH);
  } else {
    ctx.fillStyle = "#1f2937";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = `800 ${Math.max(14, Math.min(width, height) * 0.32)}px ${fontFamily("inter")}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(layer.countryCode, width / 2, height / 2);
  }
  ctx.restore();

  if (layer.borderWidth > 0) {
    ctx.save();
    flagShapePath(ctx, layer, width, height);
    ctx.strokeStyle = layer.borderColor;
    ctx.lineWidth = layer.borderWidth;
    ctx.stroke();
    ctx.restore();
  }
}

function drawMarbleLayer(
  ctx: CanvasRenderingContext2D,
  layer: Extract<ThumbnailLayer, { type: "marble" }>,
  width: number,
  height: number,
): void {
  const radius = Math.min(width, height) / 2;
  const cx = width / 2;
  const cy = height / 2;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = layer.colorPrimary;
  ctx.fillRect(0, 0, width, height);

  if (layer.pattern === "split") {
    ctx.fillStyle = layer.colorSecondary;
    ctx.beginPath();
    ctx.moveTo(cx - radius, cy - radius);
    ctx.lineTo(cx - radius * 0.12, cy - radius);
    ctx.bezierCurveTo(
      cx + radius * 0.42,
      cy - radius * 0.38,
      cx - radius * 0.48,
      cy + radius * 0.42,
      cx + radius * 0.08,
      cy + radius,
    );
    ctx.lineTo(cx - radius, cy + radius);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = layer.colorTertiary;
    ctx.lineWidth = Math.max(2, radius * 0.09);
    ctx.beginPath();
    ctx.moveTo(cx - radius * 0.12, cy - radius);
    ctx.bezierCurveTo(
      cx + radius * 0.42,
      cy - radius * 0.38,
      cx - radius * 0.48,
      cy + radius * 0.42,
      cx + radius * 0.08,
      cy + radius,
    );
    ctx.stroke();
  } else if (layer.pattern === "tricolor") {
    ctx.fillStyle = layer.colorSecondary;
    ctx.fillRect(0, height / 3, width, height / 3);
    ctx.fillStyle = layer.colorTertiary;
    ctx.fillRect(0, (height * 2) / 3, width, height / 3);
  } else if (layer.pattern === "swirl") {
    ctx.lineCap = "round";
    ctx.strokeStyle = layer.colorSecondary;
    ctx.lineWidth = radius * 0.36;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.58, -1.1, 2.1);
    ctx.stroke();
    ctx.strokeStyle = layer.colorTertiary;
    ctx.lineWidth = radius * 0.24;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.26, 2.4, 5.1);
    ctx.stroke();
  }

  const shade = ctx.createRadialGradient(
    cx - radius * 0.36,
    cy - radius * 0.4,
    radius * 0.05,
    cx,
    cy,
    radius * 1.05,
  );
  shade.addColorStop(0, `rgba(255, 255, 255, ${clamp(0.15 + layer.shine * 0.75, 0, 0.95)})`);
  shade.addColorStop(0.32, "rgba(255, 255, 255, 0)");
  shade.addColorStop(0.74, "rgba(0, 0, 0, 0.06)");
  shade.addColorStop(1, "rgba(0, 0, 0, 0.52)");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, width, height);

  const specular = ctx.createRadialGradient(
    cx - radius * 0.36,
    cy - radius * 0.42,
    0,
    cx - radius * 0.36,
    cy - radius * 0.42,
    radius * 0.34,
  );
  specular.addColorStop(0, `rgba(255, 255, 255, ${clamp(layer.shine * 0.9, 0, 1)})`);
  specular.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = specular;
  ctx.beginPath();
  ctx.ellipse(
    cx - radius * 0.36,
    cy - radius * 0.42,
    radius * 0.3,
    radius * 0.2,
    -0.6,
    0,
    Math.PI * 2,
  );
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(0, 0, 0, 0.35)";
  ctx.lineWidth = Math.max(1, radius * 0.035);
  ctx.stroke();
  ctx.restore();
}

function drawObstacleLayer(
  ctx: CanvasRenderingContext2D,
  layer: Extract<ThumbnailLayer, { type: "obstacle" }>,
  width: number,
  height: number,
): void {
  const cx = width / 2;
  const cy = height / 2;
  const size = Math.min(width, height);
  const stroke = layer.strokeWidth;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  switch (layer.kind) {
    case "bumper": {
      ctx.beginPath();
      ctx.arc(cx, cy, size * 0.46, 0, Math.PI * 2);
      ctx.fillStyle = layer.fill;
      ctx.fill();
      if (stroke > 0) {
        ctx.strokeStyle = layer.strokeColor;
        ctx.lineWidth = stroke;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(cx, cy, size * 0.29, 0, Math.PI * 2);
      ctx.strokeStyle = layer.accent;
      ctx.lineWidth = size * 0.09;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, size * 0.12, 0, Math.PI * 2);
      ctx.fillStyle = layer.accent;
      ctx.fill();
      break;
    }
    case "spinner": {
      for (let index = 0; index < 4; index += 1) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate((index * Math.PI) / 2 + 0.26);
        roundedRectPath(ctx, -size * 0.075, -size * 0.44, size * 0.15, size * 0.42, size * 0.06);
        ctx.fillStyle = layer.accent;
        ctx.fill();
        if (stroke > 0) {
          ctx.strokeStyle = layer.strokeColor;
          ctx.lineWidth = stroke * 0.6;
          ctx.stroke();
        }
        ctx.restore();
      }
      ctx.beginPath();
      ctx.arc(cx, cy, size * 0.3, 0, Math.PI * 2);
      ctx.fillStyle = layer.fill;
      ctx.fill();
      if (stroke > 0) {
        ctx.strokeStyle = layer.strokeColor;
        ctx.lineWidth = stroke;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(cx, cy, size * 0.13, 0, Math.PI * 2);
      ctx.fillStyle = layer.accent;
      ctx.fill();
      break;
    }
    case "ramp": {
      ctx.beginPath();
      ctx.moveTo(width * 0.08, height * 0.86);
      ctx.lineTo(width * 0.92, height * 0.86);
      ctx.lineTo(width * 0.92, height * 0.2);
      ctx.closePath();
      ctx.fillStyle = layer.fill;
      ctx.fill();
      if (stroke > 0) {
        ctx.strokeStyle = layer.strokeColor;
        ctx.lineWidth = stroke;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(width * 0.16, height * 0.76);
      ctx.lineTo(width * 0.84, height * 0.29);
      ctx.strokeStyle = layer.accent;
      ctx.lineWidth = size * 0.07;
      ctx.stroke();
      break;
    }
    case "block": {
      roundedRectPath(ctx, width * 0.08, height * 0.18, width * 0.84, height * 0.64, size * 0.08);
      ctx.fillStyle = layer.fill;
      ctx.fill();
      if (stroke > 0) {
        ctx.strokeStyle = layer.strokeColor;
        ctx.lineWidth = stroke;
        ctx.stroke();
      }
      roundedRectPath(ctx, width * 0.16, height * 0.27, width * 0.68, height * 0.1, size * 0.04);
      ctx.fillStyle = layer.accent;
      ctx.fill();
      break;
    }
    case "ring": {
      ctx.beginPath();
      ctx.arc(cx, cy, size * 0.34, 0, Math.PI * 2);
      ctx.strokeStyle = layer.fill;
      ctx.lineWidth = size * 0.18;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, size * 0.34, -0.8, 1.4);
      ctx.strokeStyle = layer.accent;
      ctx.lineWidth = size * 0.18;
      ctx.stroke();
      if (stroke > 0) {
        ctx.beginPath();
        ctx.arc(cx, cy, size * 0.44, 0, Math.PI * 2);
        ctx.strokeStyle = layer.strokeColor;
        ctx.lineWidth = stroke;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, size * 0.24, 0, Math.PI * 2);
        ctx.stroke();
      }
      break;
    }
  }
  ctx.restore();
}

function drawTextLayer(
  ctx: CanvasRenderingContext2D,
  layer: Extract<ThumbnailLayer, { type: "text" }>,
  width: number,
  height: number,
): void {
  const text = layer.uppercase ? layer.text.toUpperCase() : layer.text;
  ctx.save();
  ctx.textBaseline = "middle";
  ctx.textAlign = layer.align;
  if ("letterSpacing" in ctx) {
    ctx.letterSpacing = `${layer.letterSpacing}px`;
  }
  const { fontSize, lines } = fitWrappedTextBlock({
    fontSize: layer.fontSize,
    lineHeight: layer.lineHeight,
    maxHeight: height,
    wrap: (size) => {
      ctx.font = cssFont(layer.fontKey, size, layer.fontWeight);
      return wrapText(ctx, text, Math.max(1, width));
    },
  });
  ctx.font = cssFont(layer.fontKey, fontSize, layer.fontWeight);
  const lineHeight = fontSize * layer.lineHeight;
  const totalHeight = lines.length * lineHeight;
  let startY = 0;
  if (layer.verticalAlign === "middle") {
    startY = (height - totalHeight) / 2;
  } else if (layer.verticalAlign === "bottom") {
    startY = height - totalHeight;
  }
  const x = layer.align === "left" ? 0 : layer.align === "center" ? width / 2 : width;
  ctx.lineJoin = "round";
  ctx.miterLimit = 2;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (!line) {
      continue;
    }
    const y = startY + index * lineHeight + lineHeight / 2;
    if (layer.strokeWidth > 0) {
      ctx.strokeStyle = layer.strokeColor;
      ctx.lineWidth = layer.strokeWidth;
      ctx.strokeText(line, x, y);
    }
    ctx.fillStyle = layer.color;
    ctx.fillText(line, x, y);
  }
  ctx.restore();
}

function shapePath(
  ctx: CanvasRenderingContext2D,
  layer: Extract<ThumbnailLayer, { type: "shape" }>,
  width: number,
  height: number,
): void {
  switch (layer.shape) {
    case "rect":
      ctx.beginPath();
      ctx.rect(0, 0, width, height);
      break;
    case "rounded-rect":
      roundedRectPath(ctx, 0, 0, width, height, layer.cornerRadius);
      break;
    case "circle": {
      const radius = Math.min(width, height) / 2;
      ctx.beginPath();
      ctx.arc(width / 2, height / 2, radius, 0, Math.PI * 2);
      ctx.closePath();
      break;
    }
    case "ellipse":
      ctx.beginPath();
      ctx.ellipse(width / 2, height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
      ctx.closePath();
      break;
    case "triangle":
      ctx.beginPath();
      ctx.moveTo(width / 2, 0);
      ctx.lineTo(width, height);
      ctx.lineTo(0, height);
      ctx.closePath();
      break;
    case "line":
      ctx.beginPath();
      ctx.moveTo(0, height / 2);
      ctx.lineTo(width, height / 2);
      break;
  }
}

function drawShapeLayer(
  ctx: CanvasRenderingContext2D,
  layer: Extract<ThumbnailLayer, { type: "shape" }>,
  width: number,
  height: number,
): void {
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (layer.shape === "line") {
    ctx.strokeStyle = layer.strokeColor;
    ctx.lineWidth = layer.strokeWidth > 0 ? layer.strokeWidth : Math.max(2, height * 0.5);
    shapePath(ctx, layer, width, height);
    ctx.stroke();
    ctx.restore();
    return;
  }
  shapePath(ctx, layer, width, height);
  if (layer.fill) {
    ctx.fillStyle = layer.fill;
    ctx.fill();
  }
  if (layer.strokeWidth > 0) {
    ctx.strokeStyle = layer.strokeColor;
    ctx.lineWidth = layer.strokeWidth;
    ctx.stroke();
  }
  ctx.restore();
}

function drawCrown(
  ctx: CanvasRenderingContext2D,
  cx: number,
  bottomY: number,
  size: number,
  accent: string,
  accentSecondary: string,
): void {
  const height = size * 0.19;
  const half = size * 0.21;
  const gradient = ctx.createLinearGradient(cx, bottomY - height, cx, bottomY);
  gradient.addColorStop(0, accent);
  gradient.addColorStop(1, accentSecondary);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(cx - half, bottomY);
  ctx.lineTo(cx - half * 1.1, bottomY - height);
  ctx.lineTo(cx - half * 0.48, bottomY - height * 0.52);
  ctx.lineTo(cx, bottomY - height * 1.15);
  ctx.lineTo(cx + half * 0.48, bottomY - height * 0.52);
  ctx.lineTo(cx + half * 1.1, bottomY - height);
  ctx.lineTo(cx + half, bottomY);
  ctx.closePath();
  ctx.fillStyle = gradient;
  ctx.fill();
  ctx.strokeStyle = "rgba(0, 0, 0, 0.35)";
  ctx.lineWidth = Math.max(2, size * 0.008);
  ctx.lineJoin = "round";
  ctx.stroke();
  const gems: Array<[number, number, number]> = [
    [cx - half * 1.1, bottomY - height, size * 0.022],
    [cx, bottomY - height * 1.15, size * 0.026],
    [cx + half * 1.1, bottomY - height, size * 0.022],
  ];
  for (const [gemX, gemY, gemRadius] of gems) {
    ctx.beginPath();
    ctx.arc(gemX, gemY, gemRadius, 0, Math.PI * 2);
    ctx.fillStyle = "#fff8db";
    ctx.fill();
  }
  roundedRectPath(ctx, cx - half, bottomY - size * 0.022, half * 2, size * 0.05, size * 0.018);
  ctx.fillStyle = accentSecondary;
  ctx.fill();
  ctx.restore();
}

function drawWinnerLayer(
  ctx: CanvasRenderingContext2D,
  layer: Extract<ThumbnailLayer, { type: "winner" }>,
  width: number,
  height: number,
  assets: ThumbnailAssetCache,
): void {
  const cx = width / 2;
  const size = Math.min(width, height);
  const cy = height * 0.4;
  const radius = size * 0.29;

  ctx.save();
  // Warm halo behind the medallion.
  const halo = ctx.createRadialGradient(cx, cy, radius * 0.2, cx, cy, size * 0.56);
  halo.addColorStop(0, withAlpha(layer.accent, 0.5));
  halo.addColorStop(0.55, withAlpha(layer.accentSecondary, 0.2));
  halo.addColorStop(1, withAlpha(layer.accentSecondary, 0));
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.56, 0, Math.PI * 2);
  ctx.fill();

  // Sunburst rays.
  const rays = 18;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = withAlpha(layer.accentSecondary, 0.32);
  for (let index = 0; index < rays; index += 1) {
    ctx.save();
    ctx.rotate((index / rays) * Math.PI * 2);
    const outer = size * (index % 2 === 0 ? 0.52 : 0.45);
    const inner = radius * 1.02;
    const spread = Math.PI / rays / 1.8;
    ctx.beginPath();
    ctx.moveTo(Math.cos(-spread) * inner, Math.sin(-spread) * inner);
    ctx.lineTo(outer, 0);
    ctx.lineTo(Math.cos(spread) * inner, Math.sin(spread) * inner);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();

  if (layer.showCrown) {
    drawCrown(ctx, cx, cy - radius - size * 0.02, size, layer.accent, layer.accentSecondary);
  }

  // Medallion with the winner flag.
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();
  const flag = assets.image(flagAssetKey(layer.countryCode));
  if (layer.showFlag && flag) {
    drawCover(ctx, flag, cx - radius, cy - radius, radius * 2, radius * 2);
  } else if (layer.showFlag) {
    ctx.fillStyle = layer.accentSecondary;
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
    ctx.fillStyle = "#ffffff";
    ctx.font = `800 ${radius * 0.52}px ${fontFamily("inter")}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(layer.countryCode, cx, cy);
  } else {
    const medal = ctx.createRadialGradient(
      cx - radius * 0.3,
      cy - radius * 0.35,
      radius * 0.1,
      cx,
      cy,
      radius,
    );
    medal.addColorStop(0, "#fff7d6");
    medal.addColorStop(0.5, layer.accent);
    medal.addColorStop(1, layer.accentSecondary);
    ctx.fillStyle = medal;
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
  }
  ctx.restore();

  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.strokeStyle = layer.accent;
  ctx.lineWidth = Math.max(4, size * 0.038);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, radius - size * 0.032, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
  ctx.lineWidth = Math.max(1, size * 0.007);
  ctx.stroke();

  // Title.
  const title = layer.title.toUpperCase();
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if ("letterSpacing" in ctx) {
    ctx.letterSpacing = `${Math.max(1, size * 0.006)}px`;
  }
  const titleSize = fitFontSize(
    ctx,
    title,
    "archivo-black",
    400,
    width * 0.9,
    Math.min(height * 0.125, width * 0.17),
    Math.max(16, size * 0.06),
  );
  ctx.font = cssFont("archivo-black", titleSize, 400);
  const titleY = height * 0.725;
  const titleGradient = ctx.createLinearGradient(
    0,
    titleY - titleSize * 0.5,
    0,
    titleY + titleSize * 0.5,
  );
  titleGradient.addColorStop(0, "#ffffff");
  titleGradient.addColorStop(1, layer.accent);
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
  ctx.lineWidth = Math.max(2, titleSize * 0.07);
  ctx.strokeText(title, cx, titleY, width * 0.92);
  ctx.fillStyle = titleGradient;
  ctx.fillText(title, cx, titleY, width * 0.92);
  ctx.restore();

  // Subtitle.
  if (layer.subtitle) {
    const maxWidth = width * 0.88;
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    let subtitleSize = clamp(size * 0.055, 12, 30);
    ctx.font = cssFont("inter", subtitleSize, 700);
    ctx.letterSpacing = "0px";
    let lines = wrapText(ctx, layer.subtitle, maxWidth);
    if (lines.length > 2) {
      while (subtitleSize > 11) {
        subtitleSize -= 1;
        ctx.font = cssFont("inter", subtitleSize, 700);
        lines = wrapText(ctx, layer.subtitle, maxWidth);
        if (lines.length <= 2) {
          break;
        }
      }
    }
    const lineHeight = subtitleSize * 1.18;
    const startY = height * 0.805;
    lines.forEach((line, index) => {
      ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
      ctx.fillText(line, cx, startY + index * lineHeight + 2, maxWidth);
      ctx.fillStyle = "#f8fafc";
      ctx.fillText(line, cx, startY + index * lineHeight, maxWidth);
    });
    ctx.restore();
  }
  ctx.restore();
}

function drawLayerContent(
  ctx: CanvasRenderingContext2D,
  layer: ThumbnailLayer,
  width: number,
  height: number,
  assets: ThumbnailAssetCache,
): void {
  switch (layer.type) {
    case "background":
      drawBackground(ctx, layer, width, height);
      break;
    case "image":
      drawImageLayer(ctx, layer, width, height, assets);
      break;
    case "flag":
      drawFlagLayer(ctx, layer, width, height, assets);
      break;
    case "marble":
      drawMarbleLayer(ctx, layer, width, height);
      break;
    case "obstacle":
      drawObstacleLayer(ctx, layer, width, height);
      break;
    case "text":
      drawTextLayer(ctx, layer, width, height);
      break;
    case "shape":
      drawShapeLayer(ctx, layer, width, height);
      break;
    case "winner":
      drawWinnerLayer(ctx, layer, width, height, assets);
      break;
  }
}

function drawLayer(
  ctx: CanvasRenderingContext2D,
  layer: ThumbnailLayer,
  assets: ThumbnailAssetCache,
): void {
  const width = layer.width;
  const height = layer.height;
  ctx.save();
  ctx.globalAlpha = clamp(layer.opacity, 0, 1);
  ctx.translate(layer.x + width / 2, layer.y + height / 2);
  if (layer.rotation !== 0) {
    ctx.rotate((layer.rotation * Math.PI) / 180);
  }
  ctx.translate(-width / 2, -height / 2);
  applyEffects(ctx, layer, () => drawLayerContent(ctx, layer, width, height, assets));
  ctx.restore();
}

/**
 * Paints the full 1280×720 thumbnail into `ctx`, which must already be sized
 * to the canonical canvas. Fonts and images should be preloaded first.
 */
export function drawThumbnail(
  ctx: CanvasRenderingContext2D,
  config: ThumbnailConfigV1,
  assets: ThumbnailAssetCache,
): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.fillStyle = config.canvas.background;
  ctx.fillRect(0, 0, THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT);
  for (const layer of config.layers) {
    if (layer.visible) {
      drawLayer(ctx, layer, assets);
    }
  }
  ctx.restore();
}

export async function renderThumbnailToCanvas(
  config: ThumbnailConfigV1,
  assets: ThumbnailAssetCache,
): Promise<HTMLCanvasElement> {
  await preloadThumbnailAssets(config, assets);
  const canvas = document.createElement("canvas");
  canvas.width = THUMBNAIL_WIDTH;
  canvas.height = THUMBNAIL_HEIGHT;
  // Software rasterization keeps the first paint identical to later paints;
  // GPU-backed canvases occasionally differed on antialiased edges, breaking
  // reload-identical export checksums.
  const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
  if (!ctx) {
    throw new Error("The browser could not create a 2D canvas context");
  }
  drawThumbnail(ctx, config, assets);
  return canvas;
}

export async function exportThumbnailBlob(
  config: ThumbnailConfigV1,
  assets: ThumbnailAssetCache,
  format: "png" | "jpeg",
): Promise<Blob> {
  const canvas = await renderThumbnailToCanvas(config, assets);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error("The canvas could not encode the thumbnail"));
        }
      },
      format === "png" ? "image/png" : "image/jpeg",
      format === "jpeg" ? 0.9 : undefined,
    );
  });
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunk = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

export function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: mimeType });
}
