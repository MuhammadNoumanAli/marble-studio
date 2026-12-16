import "dotenv/config";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../src/generated/prisma/client.js";
import { parseTokenKeyring, TokenCryptoError } from "../src/modules/youtube/token-crypto.js";
import { rotateYouTubeTokens } from "../src/modules/youtube/token-rotation.js";

function parseArgs(argv: string[]): { dryRun: boolean; batchSize?: number } {
  let dryRun = false;
  let batchSize: number | undefined;
  for (const arg of argv) {
    if (arg === "--") {
      // pnpm forwards the separator used as `pnpm youtube:rotate-tokens -- --dry-run`.
      continue;
    }
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg.startsWith("--batch-size=")) {
      const parsed = Number(arg.slice("--batch-size=".length));
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
        throw new Error("--batch-size must be an integer between 1 and 500");
      }
      batchSize = parsed;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { dryRun, batchSize };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to rotate YouTube tokens");
  }
  const keyring = parseTokenKeyring({
    legacyKey: process.env.TOKEN_ENCRYPTION_KEY,
    keys: process.env.TOKEN_ENCRYPTION_KEYS,
    activeKeyId: process.env.TOKEN_ENCRYPTION_ACTIVE_KEY_ID,
  });
  const prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: databaseUrl }) });
  try {
    await prisma.$connect();
    const report = await rotateYouTubeTokens(prisma, keyring, {
      dryRun: args.dryRun,
      batchSize: args.batchSize,
    });
    console.log(JSON.stringify(report, null, 2));
    if (report.failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  const message =
    error instanceof TokenCryptoError
      ? error.message
      : error instanceof Error
        ? error.message
        : "Unknown rotation error";
  console.error(`YouTube token rotation failed: ${message}`);
  process.exitCode = 1;
});
