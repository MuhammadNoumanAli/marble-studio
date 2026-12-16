import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "../src/generated/prisma/client.js";
import {
  encryptToken,
  encryptWithKeyring,
  parseTokenKeyring,
  decryptWithKeyring,
} from "../src/modules/youtube/token-crypto.js";
import { rotateYouTubeTokens } from "../src/modules/youtube/token-rotation.js";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(testDirectory, "..");
const repoRoot = path.resolve(apiRoot, "..", "..");
const OLD_KEY = Buffer.alloc(32, 0x11);
const NEW_KEY = Buffer.alloc(32, 0x22);
const THIRD_KEY = Buffer.alloc(32, 0x33);

let tempDir: string;
let databaseUrl: string;
let emptyEnvPath: string;
let dbClient: PrismaClient;

function sqliteUrl(filePath: string): string {
  return `file:${filePath.replaceAll("\\", "/")}`;
}

function keyring(activeKeyId = "new") {
  return parseTokenKeyring({
    keys: `default:${OLD_KEY.toString("base64")},new:${NEW_KEY.toString("base64")}`,
    activeKeyId,
  });
}

async function createAccount(
  id: string,
  accessTokenEnc: string,
  refreshTokenEnc: string,
  status = "CONNECTED",
): Promise<void> {
  await dbClient.youTubeAccount.create({
    data: {
      id,
      channelId: `UC-${id}`,
      channelTitle: `Channel ${id}`,
      accessTokenEnc,
      refreshTokenEnc,
      tokenExpiresAt: new Date(Date.now() + 3600_000),
      scopes: "https://www.googleapis.com/auth/youtube",
      status,
    },
  });
}

async function accountRow(id: string) {
  return dbClient.youTubeAccount.findUniqueOrThrow({
    where: { id },
    select: { accessTokenEnc: true, refreshTokenEnc: true, status: true, updatedAt: true },
  });
}

function cliEnv(keys: string, activeKeyId: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: databaseUrl,
    TOKEN_ENCRYPTION_KEYS: keys,
    TOKEN_ENCRYPTION_ACTIVE_KEY_ID: activeKeyId,
    DOTENV_CONFIG_PATH: emptyEnvPath,
    DOTENV_CONFIG_QUIET: "true",
  };
  delete env.TOKEN_ENCRYPTION_KEY;
  return env;
}

function runRotationCli(
  args: string,
  env: NodeJS.ProcessEnv,
): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execSync(`pnpm youtube:rotate-tokens ${args}`.trim(), {
      cwd: repoRoot,
      env,
      encoding: "utf8",
      stdio: "pipe",
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failure = error as {
      status?: number | null;
      stdout?: string | Buffer;
      stderr?: string | Buffer;
    };
    return {
      status: typeof failure.status === "number" ? failure.status : 1,
      stdout: String(failure.stdout ?? ""),
      stderr: String(failure.stderr ?? ""),
    };
  }
}

function parseReport(stdout: string): Record<string, unknown> {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error(`CLI output did not contain a JSON report: ${stdout}`);
  }
  return JSON.parse(stdout.slice(start, end + 1)) as Record<string, unknown>;
}

beforeAll(async () => {
  tempDir = mkdtempSync(path.join(tmpdir(), "marble-token-rotation-"));
  const dbPath = path.join(tempDir, "rotation.db");
  databaseUrl = sqliteUrl(dbPath);
  emptyEnvPath = path.join(tempDir, "empty.env");
  writeFileSync(emptyEnvPath, "", "utf8");
  const env = { ...process.env, DATABASE_URL: databaseUrl };
  execSync("pnpm exec prisma migrate deploy", { cwd: apiRoot, env, stdio: "pipe" });
  dbClient = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: databaseUrl }),
  });
  await dbClient.$connect();
});

beforeEach(async () => {
  await dbClient.youTubeAccount.deleteMany();
});

afterAll(async () => {
  if (dbClient) {
    await dbClient.$disconnect();
  }
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

describe("YouTube token encryption-key rotation", () => {
  it("rotates multiple accounts including legacy ciphertext, reports dry runs and skips ineligible rows", async () => {
    const oldRing = keyring("default");
    const activeRing = keyring("new");
    await createAccount(
      "acc-legacy",
      encryptToken("legacy-access", OLD_KEY),
      encryptToken("legacy-refresh", OLD_KEY),
    );
    await createAccount(
      "acc-v2-default",
      encryptWithKeyring("old-access", oldRing),
      encryptWithKeyring("old-refresh", oldRing),
    );
    await createAccount(
      "acc-active",
      encryptWithKeyring("active-access", activeRing),
      encryptWithKeyring("active-refresh", activeRing),
    );
    await createAccount("acc-empty", "", "");
    await createAccount(
      "acc-revoked",
      encryptToken("revoked-access", OLD_KEY),
      encryptToken("revoked-refresh", OLD_KEY),
      "REVOKED",
    );
    const before = {
      legacy: await accountRow("acc-legacy"),
      v2: await accountRow("acc-v2-default"),
      active: await accountRow("acc-active"),
      revoked: await accountRow("acc-revoked"),
    };

    const dryRun = await rotateYouTubeTokens(dbClient, activeRing, {
      dryRun: true,
      batchSize: 1,
    });
    expect(dryRun).toMatchObject({
      dryRun: true,
      activeKeyId: "new",
      scanned: 5,
      eligible: 3,
      alreadyActive: 1,
      rotated: 0,
      wouldRotate: 2,
      skippedRevoked: 1,
      skippedEmpty: 1,
      failed: 0,
    });
    expect(await accountRow("acc-legacy")).toMatchObject({
      accessTokenEnc: before.legacy.accessTokenEnc,
      refreshTokenEnc: before.legacy.refreshTokenEnc,
    });
    expect(await accountRow("acc-v2-default")).toMatchObject({
      accessTokenEnc: before.v2.accessTokenEnc,
      refreshTokenEnc: before.v2.refreshTokenEnc,
    });

    const report = await rotateYouTubeTokens(dbClient, activeRing, { batchSize: 1 });
    expect(report).toMatchObject({
      dryRun: false,
      scanned: 5,
      eligible: 3,
      alreadyActive: 1,
      rotated: 2,
      wouldRotate: 0,
      skippedRevoked: 1,
      skippedEmpty: 1,
      failed: 0,
      failures: [],
    });
    for (const [id, access, refresh] of [
      ["acc-legacy", "legacy-access", "legacy-refresh"],
      ["acc-v2-default", "old-access", "old-refresh"],
    ] as const) {
      const row = await accountRow(id);
      expect(row.accessTokenEnc.startsWith("v2:new:")).toBe(true);
      expect(row.refreshTokenEnc.startsWith("v2:new:")).toBe(true);
      expect(decryptWithKeyring(row.accessTokenEnc, activeRing)).toBe(access);
      expect(decryptWithKeyring(row.refreshTokenEnc, activeRing)).toBe(refresh);
    }
    const activeAfter = await accountRow("acc-active");
    expect(activeAfter.accessTokenEnc).toBe(before.active.accessTokenEnc);
    expect(activeAfter.refreshTokenEnc).toBe(before.active.refreshTokenEnc);
    const revokedAfter = await accountRow("acc-revoked");
    expect(revokedAfter.accessTokenEnc).toBe(before.revoked.accessTokenEnc);
    expect(revokedAfter.refreshTokenEnc).toBe(before.revoked.refreshTokenEnc);
    expect(revokedAfter.status).toBe("REVOKED");

    const secondRun = await rotateYouTubeTokens(dbClient, activeRing);
    expect(secondRun).toMatchObject({
      scanned: 5,
      eligible: 3,
      alreadyActive: 3,
      rotated: 0,
      failed: 0,
    });
  });

  it("recovers cleanly from an interrupted rotation without corrupting credentials", async () => {
    const oldRing = keyring("default");
    const activeRing = keyring("new");
    await createAccount(
      "acc-first",
      encryptWithKeyring("first-access", oldRing),
      encryptWithKeyring("first-refresh", oldRing),
    );
    await createAccount(
      "acc-second",
      encryptWithKeyring("second-access", oldRing),
      encryptWithKeyring("second-refresh", oldRing),
    );
    const originalFirst = await accountRow("acc-first");
    const originalSecond = await accountRow("acc-second");

    let seen = 0;
    await expect(
      rotateYouTubeTokens(dbClient, activeRing, {
        batchSize: 1,
        onBeforeUpdate: async () => {
          seen += 1;
          if (seen === 2) {
            throw new Error("simulated interruption");
          }
        },
      }),
    ).rejects.toThrow("simulated interruption");

    const firstAfterInterrupt = await accountRow("acc-first");
    const secondAfterInterrupt = await accountRow("acc-second");
    expect(firstAfterInterrupt.accessTokenEnc.startsWith("v2:new:")).toBe(true);
    expect(firstAfterInterrupt.refreshTokenEnc.startsWith("v2:new:")).toBe(true);
    expect(decryptWithKeyring(firstAfterInterrupt.accessTokenEnc, activeRing)).toBe("first-access");
    expect(decryptWithKeyring(firstAfterInterrupt.refreshTokenEnc, activeRing)).toBe(
      "first-refresh",
    );
    expect(secondAfterInterrupt.accessTokenEnc).toBe(originalSecond.accessTokenEnc);
    expect(secondAfterInterrupt.refreshTokenEnc).toBe(originalSecond.refreshTokenEnc);
    expect(decryptWithKeyring(secondAfterInterrupt.accessTokenEnc, oldRing)).toBe("second-access");
    expect(decryptWithKeyring(secondAfterInterrupt.refreshTokenEnc, oldRing)).toBe(
      "second-refresh",
    );
    expect(originalFirst.accessTokenEnc.startsWith("v2:default:")).toBe(true);

    const resumed = await rotateYouTubeTokens(dbClient, activeRing, { batchSize: 1 });
    expect(resumed).toMatchObject({
      scanned: 2,
      eligible: 2,
      alreadyActive: 1,
      rotated: 1,
      failed: 0,
      failures: [],
    });
    const firstFinal = await accountRow("acc-first");
    const secondFinal = await accountRow("acc-second");
    expect(firstFinal.accessTokenEnc).toBe(firstAfterInterrupt.accessTokenEnc);
    expect(secondFinal.accessTokenEnc.startsWith("v2:new:")).toBe(true);
    expect(decryptWithKeyring(secondFinal.accessTokenEnc, activeRing)).toBe("second-access");
    expect(decryptWithKeyring(secondFinal.refreshTokenEnc, activeRing)).toBe("second-refresh");
  });

  it("reports missing historical keys without discarding or rewriting credentials", async () => {
    const oldRing = keyring("default");
    const newOnly = parseTokenKeyring({
      keys: `new:${NEW_KEY.toString("base64")}`,
      activeKeyId: "new",
    });
    const legacyCipher = encryptToken("legacy-access", THIRD_KEY);
    await createAccount(
      "acc-old-v2",
      encryptWithKeyring("old-access", oldRing),
      encryptWithKeyring("old-refresh", oldRing),
    );
    await createAccount(
      "acc-unknown-legacy",
      legacyCipher,
      encryptToken("legacy-refresh", THIRD_KEY),
    );
    await createAccount(
      "acc-ok",
      encryptWithKeyring("ok-access", newOnly),
      encryptWithKeyring("ok-refresh", newOnly),
    );
    const beforeOld = await accountRow("acc-old-v2");
    const beforeLegacy = await accountRow("acc-unknown-legacy");
    const beforeOk = await accountRow("acc-ok");

    const report = await rotateYouTubeTokens(dbClient, newOnly);
    expect(report).toMatchObject({
      scanned: 3,
      eligible: 3,
      alreadyActive: 1,
      rotated: 0,
      failed: 2,
    });
    expect(report.failures).toHaveLength(2);
    expect(report.failures.find((failure) => failure.accountId === "acc-old-v2")?.reason).toMatch(
      /key "default".*not configured/i,
    );
    expect(
      report.failures.find((failure) => failure.accountId === "acc-unknown-legacy")?.reason,
    ).toMatch(/legacy v1/i);
    expect(JSON.stringify(report)).not.toContain("old-access");
    expect(JSON.stringify(report)).not.toContain("old-refresh");
    expect(JSON.stringify(report)).not.toContain("legacy-access");
    expect(JSON.stringify(report)).not.toContain("ok-access");

    const oldAfter = await accountRow("acc-old-v2");
    expect(oldAfter.accessTokenEnc).toBe(beforeOld.accessTokenEnc);
    expect(oldAfter.refreshTokenEnc).toBe(beforeOld.refreshTokenEnc);
    expect(oldAfter.status).toBe("CONNECTED");
    const legacyUnchanged = await accountRow("acc-unknown-legacy");
    expect(legacyUnchanged.accessTokenEnc).toBe(beforeLegacy.accessTokenEnc);
    expect(legacyUnchanged.refreshTokenEnc).toBe(beforeLegacy.refreshTokenEnc);
    const okAfter = await accountRow("acc-ok");
    expect(okAfter.accessTokenEnc).toBe(beforeOk.accessTokenEnc);
    expect(okAfter.refreshTokenEnc).toBe(beforeOk.refreshTokenEnc);
    expect(beforeOk.accessTokenEnc.startsWith("v2:new:")).toBe(true);

    // A legacy v1 row can be migrated when its historical key is still configured.
    const newOnlyWithLegacy = parseTokenKeyring({
      legacyKey: THIRD_KEY.toString("base64"),
      keys: `new:${NEW_KEY.toString("base64")}`,
      activeKeyId: "new",
    });
    const legacyReport = await rotateYouTubeTokens(dbClient, newOnlyWithLegacy);
    expect(legacyReport).toMatchObject({
      scanned: 3,
      eligible: 3,
      alreadyActive: 1,
      rotated: 1,
      failed: 1,
    });
    expect(legacyReport.failures[0]).toMatchObject({ accountId: "acc-old-v2" });
    expect(legacyReport.failures[0]?.reason).toMatch(/key "default"/i);
    const legacyAfter = await accountRow("acc-unknown-legacy");
    expect(legacyAfter.accessTokenEnc.startsWith("v2:new:")).toBe(true);
    expect(decryptWithKeyring(legacyAfter.accessTokenEnc, newOnlyWithLegacy)).toBe("legacy-access");
    expect(decryptWithKeyring(legacyAfter.refreshTokenEnc, newOnlyWithLegacy)).toBe(
      "legacy-refresh",
    );
    const okAfterLegacyRun = await accountRow("acc-ok");
    expect(decryptWithKeyring(okAfterLegacyRun.accessTokenEnc, newOnly)).toBe("ok-access");

    // Full historical keyring resolves every row safely; nothing is discarded.
    const completeReport = await rotateYouTubeTokens(dbClient, keyring("new"));
    expect(completeReport).toMatchObject({
      scanned: 3,
      eligible: 3,
      alreadyActive: 2,
      rotated: 1,
      failed: 0,
    });
    const repaired = await accountRow("acc-old-v2");
    expect(decryptWithKeyring(repaired.accessTokenEnc, keyring("new"))).toBe("old-access");
    expect(decryptWithKeyring(repaired.refreshTokenEnc, keyring("new"))).toBe("old-refresh");
    expect(legacyAfter.accessTokenEnc).not.toBe(beforeLegacy.accessTokenEnc);
  });

  it("fails the compare-and-swap safely when an account changes during rotation", async () => {
    const oldRing = keyring("default");
    const activeRing = keyring("new");
    await createAccount(
      "acc-race",
      encryptWithKeyring("race-access", oldRing),
      encryptWithKeyring("race-refresh", oldRing),
    );
    const replacementAccess = encryptWithKeyring("replacement-access", activeRing);
    const replacementRefresh = encryptWithKeyring("replacement-refresh", activeRing);
    const report = await rotateYouTubeTokens(dbClient, activeRing, {
      onBeforeUpdate: async (accountId) => {
        await dbClient.youTubeAccount.update({
          where: { id: accountId },
          data: {
            accessTokenEnc: replacementAccess,
            refreshTokenEnc: replacementRefresh,
          },
        });
      },
    });
    expect(report.rotated).toBe(0);
    expect(report.failed).toBe(1);
    expect(report.failures[0]).toEqual({
      accountId: "acc-race",
      reason: "Account changed while rotating; run the rotation again.",
    });
    const row = await accountRow("acc-race");
    expect(row.accessTokenEnc).toBe(replacementAccess);
    expect(row.refreshTokenEnc).toBe(replacementRefresh);
    expect(decryptWithKeyring(row.accessTokenEnc, activeRing)).toBe("replacement-access");
    expect(decryptWithKeyring(row.refreshTokenEnc, activeRing)).toBe("replacement-refresh");
  });

  it("runs the root rotation CLI with --dry-run through pnpm without writing or leaking secrets", async () => {
    const newRing = keyring("new");
    await createAccount(
      "cli-legacy",
      encryptToken("cli-legacy-access", OLD_KEY),
      encryptToken("cli-legacy-refresh", OLD_KEY),
    );
    await createAccount(
      "cli-active",
      encryptWithKeyring("cli-active-access", newRing),
      encryptWithKeyring("cli-active-refresh", newRing),
    );
    const beforeLegacy = await accountRow("cli-legacy");
    const beforeActive = await accountRow("cli-active");
    const env = cliEnv(
      `default:${OLD_KEY.toString("base64")},new:${NEW_KEY.toString("base64")}`,
      "new",
    );

    const dryRun = runRotationCli("-- --dry-run", env);
    expect(dryRun.status, dryRun.stderr).toBe(0);
    const dryReport = parseReport(dryRun.stdout);
    expect(dryReport).toMatchObject({
      dryRun: true,
      activeKeyId: "new",
      scanned: 2,
      eligible: 2,
      alreadyActive: 1,
      rotated: 0,
      wouldRotate: 1,
      failed: 0,
    });
    const dryOutput = dryRun.stdout + dryRun.stderr;
    expect(dryOutput).not.toContain("cli-legacy-access");
    expect(dryOutput).not.toContain("cli-legacy-refresh");
    expect(dryOutput).not.toContain(beforeLegacy.accessTokenEnc);
    expect(dryOutput).not.toContain(OLD_KEY.toString("base64"));
    expect(dryOutput).not.toContain(NEW_KEY.toString("base64"));
    expect(await accountRow("cli-legacy")).toMatchObject({
      accessTokenEnc: beforeLegacy.accessTokenEnc,
      refreshTokenEnc: beforeLegacy.refreshTokenEnc,
    });
    expect(await accountRow("cli-active")).toMatchObject({
      accessTokenEnc: beforeActive.accessTokenEnc,
      refreshTokenEnc: beforeActive.refreshTokenEnc,
    });

    const rotated = runRotationCli("", env);
    expect(rotated.status, rotated.stderr).toBe(0);
    const report = parseReport(rotated.stdout);
    expect(report).toMatchObject({
      dryRun: false,
      activeKeyId: "new",
      scanned: 2,
      eligible: 2,
      alreadyActive: 1,
      rotated: 1,
      failed: 0,
    });
    const afterLegacy = await accountRow("cli-legacy");
    expect(afterLegacy.accessTokenEnc.startsWith("v2:new:")).toBe(true);
    expect(afterLegacy.refreshTokenEnc.startsWith("v2:new:")).toBe(true);
    expect(decryptWithKeyring(afterLegacy.accessTokenEnc, newRing)).toBe("cli-legacy-access");
    expect(decryptWithKeyring(afterLegacy.refreshTokenEnc, newRing)).toBe("cli-legacy-refresh");
  }, 60_000);

  it("fails the rotation CLI safely when a historical key is missing and reports without secrets", async () => {
    const oldRing = keyring("default");
    await createAccount(
      "cli-missing-old",
      encryptWithKeyring("old-secret-access", oldRing),
      encryptWithKeyring("old-secret-refresh", oldRing),
    );
    const before = await accountRow("cli-missing-old");
    const env = cliEnv(`new:${NEW_KEY.toString("base64")}`, "new");
    const result = runRotationCli("", env);
    expect(result.status).toBe(1);
    const output = result.stdout + result.stderr;
    expect(output).not.toContain("old-secret-access");
    expect(output).not.toContain("old-secret-refresh");
    expect(output).not.toContain(before.accessTokenEnc);
    expect(output).not.toContain(before.refreshTokenEnc);
    expect(output).not.toContain(NEW_KEY.toString("base64"));
    const report = parseReport(result.stdout);
    expect(report).toMatchObject({
      dryRun: false,
      activeKeyId: "new",
      scanned: 1,
      eligible: 1,
      rotated: 0,
      failed: 1,
    });
    const failures = report.failures as Array<{ accountId: string; reason: string }>;
    expect(failures).toHaveLength(1);
    expect(failures[0]?.accountId).toBe("cli-missing-old");
    expect(failures[0]?.reason).toMatch(/key "default".*not configured/i);
    const after = await accountRow("cli-missing-old");
    expect(after).toMatchObject({
      accessTokenEnc: before.accessTokenEnc,
      refreshTokenEnc: before.refreshTokenEnc,
      status: "CONNECTED",
    });
  }, 60_000);
});
