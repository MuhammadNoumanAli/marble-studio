import { execSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { describe, expect, it } from "vitest";
import { PrismaClient } from "../src/generated/prisma/client.js";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(testDirectory, "..");
const migrationsRoot = path.join(apiRoot, "prisma", "migrations");

function sqliteUrl(filePath: string): string {
  return `file:${filePath.replaceAll("\\", "/")}`;
}

function prisma(args: string[], env: NodeJS.ProcessEnv): void {
  const command = ["pnpm", "exec", "prisma", ...args]
    .map((arg) => (arg.includes(" ") ? `"${arg}"` : arg))
    .join(" ");
  execSync(command, { cwd: apiRoot, env, stdio: "pipe" });
}

async function withClient<T>(dbPath: string, fn: (client: PrismaClient) => Promise<T>): Promise<T> {
  const client = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: sqliteUrl(dbPath) }),
  });
  await client.$connect();
  try {
    return await fn(client);
  } finally {
    await client.$disconnect();
  }
}

describe("Phase 10 database migrations", () => {
  it("applies all migrations cleanly on a fresh isolated database", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "marble-migration-fresh-"));
    const dbPath = path.join(tempDir, "fresh.db");
    const env = { ...process.env, DATABASE_URL: sqliteUrl(dbPath) };
    try {
      prisma(["migrate", "deploy"], env);

      await withClient(dbPath, async (client) => {
        const migrations = await client.$queryRawUnsafe<
          Array<{
            migration_name: string;
            finished_at: string | Date | null;
            rolled_back_at: string | Date | null;
          }>
        >(
          'SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY started_at',
        );
        expect(migrations.map((row) => row.migration_name)).toEqual([
          "20261212155316_init",
          "20261213120000_phase5_series_heats",
          "20261214120000_phase6_camera_sequences",
          "20261214150000_phase8_render_options",
          "20261215100000_phase9_thumbnail_studio",
          "20261215120000_phase10_youtube_uploads",
          "20261216090000_phase10_1_upload_recovery",
        ]);
        for (const row of migrations) {
          expect(row.finished_at, `${row.migration_name} was not finished`).toBeTruthy();
          expect(row.rolled_back_at, `${row.migration_name} was rolled back`).toBeNull();
        }

        const tables = await client.$queryRawUnsafe<Array<{ name: string }>>(
          "SELECT name FROM sqlite_master WHERE type = 'table'",
        );
        expect(tables.map((row) => row.name)).toEqual(
          expect.arrayContaining([
            "Project",
            "Race",
            "Thumbnail",
            "VideoExport",
            "YouTubeAccount",
            "YouTubeUpload",
          ]),
        );
        const uploadColumns = await client.$queryRawUnsafe<Array<{ name: string }>>(
          'PRAGMA table_info("YouTubeUpload")',
        );
        expect(uploadColumns.map((row) => row.name)).toContain("thumbnailId");
        expect(uploadColumns.map((row) => row.name)).toEqual(
          expect.arrayContaining([
            "sessionUriEnc",
            "sessionApprovedAt",
            "sessionAccountId",
            "sessionChecksum",
            "sessionTotalBytes",
            "sessionConfirmedOffset",
            "sessionLastRequestEnd",
            "thumbnailAppliedChecksum",
            "playlistAppliedId",
          ]),
        );
        const indexes = await client.$queryRawUnsafe<Array<{ name: string }>>(
          'PRAGMA index_list("YouTubeUpload")',
        );
        expect(indexes.map((row) => row.name)).toContain("YouTubeUpload_thumbnailId_idx");
        const foreignKeys = await client.$queryRawUnsafe<
          Array<{ table: string; from: string; on_delete: string }>
        >('PRAGMA foreign_key_list("YouTubeUpload")');
        expect(foreignKeys).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              table: "Thumbnail",
              from: "thumbnailId",
              on_delete: "SET NULL",
            }),
            expect.objectContaining({
              table: "VideoExport",
              from: "videoExportId",
              on_delete: "SET NULL",
            }),
            expect.objectContaining({
              table: "YouTubeAccount",
              from: "accountId",
              on_delete: "CASCADE",
            }),
          ]),
        );
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }, 90_000);

  it("preserves Phase 9 rows when upgrading and enforces SET NULL / CASCADE relations", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "marble-migration-upgrade-"));
    const dbPath = path.join(tempDir, "upgrade.db");
    const env = { ...process.env, DATABASE_URL: sqliteUrl(dbPath) };
    try {
      const migrationNames = readdirSync(migrationsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
      const phase10 = "20261215120000_phase10_youtube_uploads";
      expect(migrationNames).toContain(phase10);
      const phase9Sql = migrationNames
        .filter((name) => name < phase10)
        .map((name) => readFileSync(path.join(migrationsRoot, name, "migration.sql"), "utf8"))
        .join("\n");
      const prePhase10Path = path.join(tempDir, "pre-phase10.sql");
      writeFileSync(prePhase10Path, phase9Sql, "utf8");
      prisma(["db", "execute", "--file", prePhase10Path], env);

      await withClient(dbPath, async (client) => {
        await client.$executeRawUnsafe(
          'INSERT INTO "Project" ("id", "name", "updatedAt") VALUES (?, ?, CURRENT_TIMESTAMP)',
          "p-phase9",
          "Phase 9 Project",
        );
        await client.$executeRawUnsafe(
          'INSERT INTO "Thumbnail" ("id", "projectId", "name", "configJson", "updatedAt") VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)',
          "t-phase9",
          "p-phase9",
          "Phase 9 Thumb",
          "{}",
        );
        await client.$executeRawUnsafe(
          'UPDATE "Thumbnail" SET "exportPath" = ?, "exportFormat" = ?, "exportBytes" = ?, "exportChecksum" = ?, "exportedAt" = CURRENT_TIMESTAMP WHERE "id" = ?',
          "thumbnails/t-phase9.png",
          "png",
          123,
          "phase9-checksum",
          "t-phase9",
        );
        await client.$executeRawUnsafe(
          'INSERT INTO "YouTubeAccount" ("id", "channelId", "channelTitle", "accessTokenEnc", "refreshTokenEnc", "tokenExpiresAt", "scopes", "updatedAt") VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, CURRENT_TIMESTAMP)',
          "a-phase9",
          "UCphase9",
          "Phase 9 Channel",
          "v1:old-access",
          "v1:old-refresh",
          "scope",
        );
        await client.$executeRawUnsafe(
          'INSERT INTO "YouTubeUpload" ("id", "accountId", "title", "updatedAt") VALUES (?, ?, ?, CURRENT_TIMESTAMP)',
          "u-phase9",
          "a-phase9",
          "Phase 9 Upload",
        );
      });

      prisma(["db", "execute", "--file", path.join(migrationsRoot, phase10, "migration.sql")], env);

      await withClient(dbPath, async (client) => {
        const uploadAfter = await client.$queryRawUnsafe<
          Array<{ id: string; title: string; thumbnailId: string | null; accountId: string }>
        >(
          'SELECT "id", "title", "thumbnailId", "accountId" FROM "YouTubeUpload" WHERE "id" = ?',
          "u-phase9",
        );
        expect(uploadAfter).toEqual([
          {
            id: "u-phase9",
            title: "Phase 9 Upload",
            thumbnailId: null,
            accountId: "a-phase9",
          },
        ]);
        const thumbnailAfter = await client.$queryRawUnsafe<
          Array<{
            name: string;
            exportFormat: string;
            exportBytes: number | bigint;
            exportChecksum: string;
          }>
        >(
          'SELECT "name", "exportFormat", "exportBytes", "exportChecksum" FROM "Thumbnail" WHERE "id" = ?',
          "t-phase9",
        );
        expect(thumbnailAfter).toHaveLength(1);
        expect(thumbnailAfter[0]).toMatchObject({
          name: "Phase 9 Thumb",
          exportFormat: "png",
          exportChecksum: "phase9-checksum",
        });
        expect(Number(thumbnailAfter[0]!.exportBytes)).toBe(123);

        await client.$executeRawUnsafe("PRAGMA foreign_keys = ON");
        await client.$executeRawUnsafe(
          'UPDATE "YouTubeUpload" SET "thumbnailId" = ? WHERE "id" = ?',
          "t-phase9",
          "u-phase9",
        );
        await client.$executeRawUnsafe('DELETE FROM "Thumbnail" WHERE "id" = ?', "t-phase9");
        const clearedThumb = await client.$queryRawUnsafe<Array<{ thumbnailId: string | null }>>(
          'SELECT "thumbnailId" FROM "YouTubeUpload" WHERE "id" = ?',
          "u-phase9",
        );
        expect(clearedThumb[0]?.thumbnailId).toBeNull();

        await client.$executeRawUnsafe('DELETE FROM "YouTubeAccount" WHERE "id" = ?', "a-phase9");
        const uploadsLeft = await client.$queryRawUnsafe<Array<{ count: number | bigint }>>(
          'SELECT COUNT(*) AS count FROM "YouTubeUpload" WHERE "id" = ?',
          "u-phase9",
        );
        expect(Number(uploadsLeft[0]?.count)).toBe(0);
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }, 90_000);

  it("upgrades an existing Phase 10 database without losing rows or legacy ciphertext", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "marble-migration-phase10-upgrade-"));
    const dbPath = path.join(tempDir, "phase10.db");
    const env = { ...process.env, DATABASE_URL: sqliteUrl(dbPath) };
    const phase10_1 = "20261216090000_phase10_1_upload_recovery";
    try {
      const migrationNames = readdirSync(migrationsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
      expect(migrationNames).toContain(phase10_1);
      const previousMigrations = migrationNames.filter((name) => name < phase10_1);
      const beforePhase10_1 = previousMigrations
        .map((name) => readFileSync(path.join(migrationsRoot, name, "migration.sql"), "utf8"))
        .join("\n");
      const preHardeningPath = path.join(tempDir, "pre-phase10-1.sql");
      writeFileSync(preHardeningPath, beforePhase10_1, "utf8");
      prisma(["db", "execute", "--file", preHardeningPath], env);
      for (const name of previousMigrations) {
        prisma(["migrate", "resolve", "--applied", name], env);
      }

      await withClient(dbPath, async (client) => {
        await client.$executeRawUnsafe(
          'INSERT INTO "YouTubeAccount" ("id", "channelId", "channelTitle", "accessTokenEnc", "refreshTokenEnc", "tokenExpiresAt", "scopes", "status", "updatedAt") VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, ?, CURRENT_TIMESTAMP)',
          "a-phase10",
          "UCphase10",
          "Phase 10 Channel",
          "v1:legacy-access-iv:tag:cipher",
          "v1:legacy-refresh-iv:tag:cipher",
          "https://www.googleapis.com/auth/youtube",
          "CONNECTED",
        );
        await client.$executeRawUnsafe(
          'INSERT INTO "YouTubeUpload" ("id", "accountId", "status", "title", "description", "tagsJson", "categoryId", "privacyStatus", "progress", "approvedAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)',
          "u-phase10-active",
          "a-phase10",
          "UPLOADING",
          "Interrupted Phase 10 upload",
          "phase10 description",
          '["legacy"]',
          "24",
          "unlisted",
          45,
        );
        await client.$executeRawUnsafe(
          'INSERT INTO "YouTubeUpload" ("id", "accountId", "status", "title", "youtubeVideoId", "updatedAt") VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)',
          "u-phase10-published",
          "a-phase10",
          "PUBLISHED",
          "Published Phase 10 upload",
          "legacyVideo123",
        );
      });

      prisma(["migrate", "deploy"], env);

      await withClient(dbPath, async (client) => {
        const accounts = await client.$queryRawUnsafe<
          Array<{
            id: string;
            accessTokenEnc: string;
            refreshTokenEnc: string;
            status: string;
          }>
        >(
          'SELECT "id", "accessTokenEnc", "refreshTokenEnc", "status" FROM "YouTubeAccount" WHERE "id" = ?',
          "a-phase10",
        );
        expect(accounts).toEqual([
          {
            id: "a-phase10",
            accessTokenEnc: "v1:legacy-access-iv:tag:cipher",
            refreshTokenEnc: "v1:legacy-refresh-iv:tag:cipher",
            status: "CONNECTED",
          },
        ]);
        const uploads = await client.$queryRawUnsafe<Array<Record<string, unknown>>>(
          'SELECT "id", "status", "title", "description", "tagsJson", "privacyStatus", "progress", "youtubeVideoId", "sessionUriEnc", "sessionApprovedAt", "sessionAccountId", "sessionChecksum", "sessionTotalBytes", "sessionConfirmedOffset", "sessionLastRequestEnd", "thumbnailAppliedChecksum", "playlistAppliedId" FROM "YouTubeUpload" ORDER BY "id"',
        );
        expect(uploads).toHaveLength(2);
        const active = uploads.find((row) => row.id === "u-phase10-active");
        expect(active).toMatchObject({
          status: "UPLOADING",
          title: "Interrupted Phase 10 upload",
          description: "phase10 description",
          tagsJson: '["legacy"]',
          privacyStatus: "unlisted",
          youtubeVideoId: null,
          sessionUriEnc: null,
          sessionApprovedAt: null,
          sessionAccountId: null,
          sessionChecksum: null,
          sessionTotalBytes: null,
          sessionConfirmedOffset: null,
          sessionLastRequestEnd: null,
          thumbnailAppliedChecksum: null,
          playlistAppliedId: null,
        });
        expect(Number(active?.progress)).toBe(45);
        const published = uploads.find((row) => row.id === "u-phase10-published");
        expect(published).toMatchObject({
          status: "PUBLISHED",
          title: "Published Phase 10 upload",
          youtubeVideoId: "legacyVideo123",
          sessionUriEnc: null,
        });
        const migrations = await client.$queryRawUnsafe<
          Array<{ migration_name: string; finished_at: string | Date | null }>
        >(
          'SELECT migration_name, finished_at FROM "_prisma_migrations" WHERE migration_name = ?',
          phase10_1,
        );
        expect(migrations).toHaveLength(1);
        expect(migrations[0]?.finished_at).toBeTruthy();
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }, 90_000);
});
