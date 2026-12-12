/**
 * Rasterizes one 512×288 PNG per catalog country into `assets/flags/`.
 *
 * Source: `svg-country-flags` 1.2.10 (public domain), which keeps each flag's
 * native aspect ratio. Flags are fitted with "contain" semantics, so a square
 * flag (Switzerland) or a tall pennant (Nepal) gets transparent side bars
 * instead of being stretched to 16:9.
 *
 * The web app serves this directory directly (Vite `publicDir` points at
 * `assets/`), so the PNGs are also the runtime textures.
 *
 * Run: pnpm gen:flags
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { COUNTRY_RECORDS } from "../packages/shared-types/src/countries.data.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SVG_DIR = join(ROOT, "node_modules", "svg-country-flags", "svg");
const OUTPUT_DIR = join(ROOT, "assets", "flags");

export const FLAG_WIDTH = 512;
export const FLAG_HEIGHT = 288;

const LICENSES = `Flag textures in this directory are generated, not hand-edited.
Do not edit the PNGs; run "pnpm gen:flags" instead.

Source artwork
  svg-country-flags 1.2.10
  https://github.com/hjnilsson/country-flags
  License: public domain (PD)

Country names and ISO codes used to drive generation
  countries-list 3.4.1
  https://github.com/annexare/Countries
  License: MIT

Rasterizer
  sharp 0.35.6 (Apache-2.0), librsvg-backed SVG decoding

Output
  512×288 PNG, native aspect ratio preserved with transparent "contain" bars,
  one file per ISO 3166-1 alpha-2 code in the Marble Studio country catalog.
`;

const RASTER_WIDTH = 1024;

/**
 * Source viewBoxes range from 3×2 (France) to 216,958×116,416 (Guam), so a
 * fixed raster density is either blurry or enormous. Rewriting the root
 * width/height makes librsvg produce a 1024 px-wide raster for every flag;
 * sharp then downsamples into the 512×288 texture.
 */
function prepareSvg(source: Buffer): Buffer {
  const text = source.toString("utf8");
  const viewBox = text.match(/viewBox="([^"]+)"/i)?.[1];
  if (!viewBox) {
    return source;
  }
  const parts = viewBox.trim().split(/\s+/).map(Number);
  const width = parts[2];
  const height = parts[3];
  if (!width || !height) {
    return source;
  }

  const openEnd = text.indexOf(">", text.indexOf("<svg"));
  if (openEnd < 0) {
    return source;
  }
  const opening = text
    .slice(0, openEnd)
    .replace(/\s(width|height)="[^"]*"/gi, "")
    .replace(/\s+$/, "");
  const rasterHeight = Math.max(1, Math.round((RASTER_WIDTH * height) / width));
  return Buffer.from(
    `${opening} width="${RASTER_WIDTH}" height="${rasterHeight}"${text.slice(openEnd)}`,
    "utf8",
  );
}

async function renderFlag(code: string): Promise<{ bytes: number }> {
  const source = prepareSvg(readFileSync(join(SVG_DIR, `${code.toLowerCase()}.svg`)));
  const png = await sharp(source, { density: 72, limitInputPixels: false })
    .resize(FLAG_WIDTH, FLAG_HEIGHT, {
      fit: "contain",
      position: "center",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer();

  writeFileSync(join(OUTPUT_DIR, `${code.toLowerCase()}.png`), png);
  return { bytes: png.byteLength };
}

async function main(): Promise<void> {
  mkdirSync(OUTPUT_DIR, { recursive: true });

  let totalBytes = 0;
  let largest = { code: "", bytes: 0 };

  for (const country of COUNTRY_RECORDS) {
    const { bytes } = await renderFlag(country.code);
    totalBytes += bytes;
    if (bytes > largest.bytes) {
      largest = { code: country.code, bytes };
    }
  }

  writeFileSync(join(OUTPUT_DIR, "LICENSES.txt"), LICENSES, "utf8");

  const average = Math.round(totalBytes / COUNTRY_RECORDS.length);
  process.stdout.write(
    `Wrote ${COUNTRY_RECORDS.length} flags to ${OUTPUT_DIR}\n` +
      `  total ${(totalBytes / 1024 / 1024).toFixed(2)} MiB, average ${(average / 1024).toFixed(
        1,
      )} KiB, largest ${largest.code} ${(largest.bytes / 1024).toFixed(1)} KiB\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
