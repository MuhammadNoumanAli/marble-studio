import type { PrismaClient } from "../../generated/prisma/client.js";
import {
  TokenCryptoError,
  decryptWithKeyring,
  encryptWithKeyring,
  storedTokenKeyId,
  type TokenKeyring,
} from "./token-crypto.js";

const TOKEN_CONTEXT = "youtube-token" as const;

export interface TokenRotationOptions {
  dryRun?: boolean;
  batchSize?: number;
  /** Deterministic hook used by tests to simulate an interrupted rotation. */
  onBeforeUpdate?: (accountId: string) => void | Promise<void>;
}

export interface TokenRotationFailure {
  accountId: string;
  reason: string;
}

export interface TokenRotationReport {
  dryRun: boolean;
  activeKeyId: string;
  scanned: number;
  eligible: number;
  alreadyActive: number;
  rotated: number;
  wouldRotate: number;
  skippedRevoked: number;
  skippedEmpty: number;
  failed: number;
  failures: TokenRotationFailure[];
}

function safeReason(error: unknown): string {
  if (error instanceof TokenCryptoError) {
    return error.message.slice(0, 300);
  }
  if (error instanceof Error) {
    return `Rotation step failed (${error.name})`;
  }
  return "Rotation step failed";
}

/**
 * Re-encrypts every non-revoked YouTube account's access and refresh tokens
 * under the keyring's active key. Each account is updated atomically with a
 * compare-and-swap on the previous ciphertext values, so an interrupted run
 * never leaves a half-updated credential pair: the next run picks up where it
 * stopped. Nothing sensitive (plaintext tokens or ciphertext) is returned.
 */
export async function rotateYouTubeTokens(
  prisma: Pick<PrismaClient, "youTubeAccount">,
  keyring: TokenKeyring,
  options: TokenRotationOptions = {},
): Promise<TokenRotationReport> {
  const dryRun = options.dryRun ?? false;
  const batchSize = Math.min(Math.max(Math.trunc(options.batchSize ?? 100), 1), 500);
  const report: TokenRotationReport = {
    dryRun,
    activeKeyId: keyring.activeKeyId,
    scanned: 0,
    eligible: 0,
    alreadyActive: 0,
    rotated: 0,
    wouldRotate: 0,
    skippedRevoked: 0,
    skippedEmpty: 0,
    failed: 0,
    failures: [],
  };

  let cursor: string | undefined;
  for (;;) {
    const rows = await prisma.youTubeAccount.findMany({
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { id: "asc" },
      take: batchSize,
      select: { id: true, status: true, accessTokenEnc: true, refreshTokenEnc: true },
    });
    if (rows.length === 0) {
      break;
    }
    cursor = rows[rows.length - 1]!.id;

    for (const row of rows) {
      report.scanned += 1;
      if (row.status === "REVOKED") {
        report.skippedRevoked += 1;
        continue;
      }
      if (!row.accessTokenEnc && !row.refreshTokenEnc) {
        report.skippedEmpty += 1;
        continue;
      }
      report.eligible += 1;

      let accessPlain: string | null = null;
      let refreshPlain: string | null = null;
      try {
        if (row.accessTokenEnc) {
          accessPlain = decryptWithKeyring(row.accessTokenEnc, keyring, TOKEN_CONTEXT);
        }
        if (row.refreshTokenEnc) {
          refreshPlain = decryptWithKeyring(row.refreshTokenEnc, keyring, TOKEN_CONTEXT);
        }
      } catch (error) {
        report.failed += 1;
        report.failures.push({ accountId: row.id, reason: safeReason(error) });
        continue;
      }

      const accessActive =
        !row.accessTokenEnc || storedTokenKeyId(row.accessTokenEnc) === keyring.activeKeyId;
      const refreshActive =
        !row.refreshTokenEnc || storedTokenKeyId(row.refreshTokenEnc) === keyring.activeKeyId;
      if (accessActive && refreshActive) {
        report.alreadyActive += 1;
        continue;
      }
      if (dryRun) {
        report.wouldRotate += 1;
        continue;
      }

      let newAccessEnc: string;
      let newRefreshEnc: string;
      try {
        newAccessEnc = accessPlain
          ? encryptWithKeyring(accessPlain, keyring, TOKEN_CONTEXT)
          : row.accessTokenEnc;
        newRefreshEnc = refreshPlain
          ? encryptWithKeyring(refreshPlain, keyring, TOKEN_CONTEXT)
          : row.refreshTokenEnc;
      } catch (error) {
        report.failed += 1;
        report.failures.push({ accountId: row.id, reason: safeReason(error) });
        continue;
      }

      // Hooks run outside the per-account failure handling so an interruption
      // (crash/abort) stops the run while already-completed rows stay valid.
      await options.onBeforeUpdate?.(row.id);

      try {
        const updated = await prisma.youTubeAccount.updateMany({
          where: {
            id: row.id,
            status: { not: "REVOKED" },
            accessTokenEnc: row.accessTokenEnc,
            refreshTokenEnc: row.refreshTokenEnc,
          },
          data: { accessTokenEnc: newAccessEnc, refreshTokenEnc: newRefreshEnc },
        });
        if (updated.count === 0) {
          report.failed += 1;
          report.failures.push({
            accountId: row.id,
            reason: "Account changed while rotating; run the rotation again.",
          });
          continue;
        }
        report.rotated += 1;
      } catch (error) {
        report.failed += 1;
        report.failures.push({ accountId: row.id, reason: safeReason(error) });
      }
    }

    if (rows.length < batchSize) {
      break;
    }
  }
  return report;
}
