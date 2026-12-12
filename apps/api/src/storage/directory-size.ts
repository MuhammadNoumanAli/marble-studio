import { readdir, stat } from "node:fs/promises";
import path from "node:path";

/**
 * Recursively totals regular files below a directory. Missing directories count
 * as zero bytes; any other filesystem error is propagated so the dashboard never
 * reports a fabricated number.
 */
export async function directorySize(root: string): Promise<number> {
  let entries;

  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return 0;
    }
    throw error;
  }

  let total = 0;
  for (const entry of entries) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      total += await directorySize(fullPath);
    } else if (entry.isFile()) {
      const info = await stat(fullPath);
      total += info.size;
    }
  }
  return total;
}
