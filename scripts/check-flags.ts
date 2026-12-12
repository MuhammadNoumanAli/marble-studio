/**
 * Verifies that `assets/flags/` matches the country catalog:
 * one 512×288 PNG with an alpha channel per country, no orphan PNGs, and a
 * license file. Fails with the missing or malformed codes listed.
 *
 * Run: pnpm check:flags
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { COUNTRY_RECORDS } from "../packages/shared-types/src/countries.data.ts";

/** Must match scripts/gen-flags.ts; duplicated to avoid triggering generation. */
const FLAG_WIDTH = 512;
const FLAG_HEIGHT = 288;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FLAG_DIR = join(ROOT, "assets", "flags");

async function main(): Promise<void> {
  const failures: string[] = [];
  const expected = new Set<string>();

  for (const country of COUNTRY_RECORDS) {
    const file = join(FLAG_DIR, `${country.code.toLowerCase()}.png`);
    expected.add(`${country.code.toLowerCase()}.png`);
    if (!existsSync(file)) {
      failures.push(`${country.code}: missing ${file}`);
      continue;
    }

    const metadata = await sharp(file).metadata();
    if (metadata.width !== FLAG_WIDTH || metadata.height !== FLAG_HEIGHT) {
      failures.push(
        `${country.code}: expected ${FLAG_WIDTH}×${FLAG_HEIGHT}, got ${metadata.width}×${metadata.height}`,
      );
    }
    if (!metadata.hasAlpha) {
      failures.push(`${country.code}: texture has no alpha channel`);
    }

    const trimmed = await sharp(file).trim().toBuffer({ resolveWithObject: true });
    if (trimmed.info.width === 0 || trimmed.info.height === 0) {
      failures.push(`${country.code}: texture is fully transparent`);
    }
  }

  const present = readdirSync(FLAG_DIR).filter((file) => file.endsWith(".png"));
  for (const file of present) {
    if (!expected.has(file)) {
      failures.push(`${file}: not in the country catalog (stale flag)`);
    }
  }

  const license = join(FLAG_DIR, "LICENSES.txt");
  if (!existsSync(license) || statSync(license).size === 0) {
    failures.push("LICENSES.txt is missing or empty");
  }

  if (failures.length > 0) {
    process.stderr.write(`Flag check failed (${failures.length}):\n${failures.join("\n")}\n`);
    process.exitCode = 1;
    return;
  }

  process.stdout.write(
    `Flag check passed: ${COUNTRY_RECORDS.length} textures at ${FLAG_WIDTH}×${FLAG_HEIGHT}.\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
