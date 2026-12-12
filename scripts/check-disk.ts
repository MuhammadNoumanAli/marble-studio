import { mkdirSync, statfsSync } from "node:fs";
import path from "node:path";

const storageRoot = process.env.STORAGE_ROOT ?? path.resolve(process.cwd(), "storage");
const minimumGb = Number(process.env.RENDER_MIN_FREE_GB ?? "8");

if (!Number.isFinite(minimumGb) || minimumGb < 0) {
  console.error(`Invalid RENDER_MIN_FREE_GB value: ${process.env.RENDER_MIN_FREE_GB ?? "(unset)"}`);
  process.exit(1);
}

mkdirSync(storageRoot, { recursive: true });
const stats = statfsSync(storageRoot);

const blockSize = Number(stats.bsize);
const freeBytes = Number(stats.bavail) * blockSize;
const totalBytes = Number(stats.blocks) * blockSize;
const usedBytes = totalBytes - freeBytes;
const freeGb = freeBytes / 1_000_000_000;
const totalGb = totalBytes / 1_000_000_000;

console.log(
  JSON.stringify(
    {
      storageRoot,
      totalGb: Number(totalGb.toFixed(2)),
      usedGb: Number((usedBytes / 1_000_000_000).toFixed(2)),
      freeGb: Number(freeGb.toFixed(2)),
      minimumRequiredGb: minimumGb,
      passes: freeGb >= minimumGb,
    },
    null,
    2,
  ),
);

if (freeGb < minimumGb) {
  console.error(
    `Free space ${freeGb.toFixed(2)} GB is below the required ${minimumGb} GB for rendering.`,
  );
  process.exitCode = 1;
}
