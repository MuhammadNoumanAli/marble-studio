import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const apiDir = resolve(root, "apps/api");
const dbDir = resolve(root, "storage/db");
const dbPath = resolve(dbDir, "marble-e2e.db");

mkdirSync(dbDir, { recursive: true });
for (const suffix of ["", "-wal", "-shm"]) {
  const file = `${dbPath}${suffix}`;
  if (existsSync(file)) {
    rmSync(file);
  }
}

const databaseUrl = `file:${dbPath.replaceAll("\\", "/")}`;
const env = { ...process.env, DATABASE_URL: databaseUrl };

function run(args: string[]): void {
  const result = spawnSync("pnpm", ["exec", ...args], {
    cwd: apiDir,
    env,
    stdio: "inherit",
    shell: true,
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

run(["prisma", "migrate", "deploy"]);
run(["tsx", "prisma/seed.ts"]);

console.log(`E2E database ready at ${databaseUrl}`);
