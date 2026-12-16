import { createHash, randomBytes } from "node:crypto";
import { open, readFile, stat, type FileHandle } from "node:fs/promises";
import path from "node:path";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  YOUTUBE_THUMBNAIL_MAX_BYTES,
  type YoutubeUploadCreate,
  type YoutubeUploadUpdate,
} from "@marble-studio/shared-types";
import type { Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { RealtimeGateway } from "../realtime/realtime.gateway.js";
import {
  GoogleApiError,
  GoogleCancelledError,
  GoogleCompletionError,
  GoogleNetworkError,
  GoogleProtocolError,
} from "./google-errors.js";
import {
  GoogleYoutubeClient,
  YOUTUBE_OAUTH_SCOPES,
  type ChunkUploadResult,
} from "./google-youtube.client.js";
import {
  TokenCryptoError,
  decryptWithKeyring,
  encryptWithKeyring,
  parseTokenKeyring,
  type TokenKeyring,
} from "./token-crypto.js";

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const TOKEN_REFRESH_BUFFER_MS = 60 * 1000;
const RECOVERY_QUERY_TIMEOUT_MS = 15_000;
const STARTUP_QUERY_TIMEOUT_MS = 30_000;
const ACTIVE_UPLOAD_STATUSES = ["AWAITING_APPROVAL", "UPLOADING", "PROCESSING"] as const;
const EDITABLE_UPLOAD_STATUSES = ["DRAFT", "FAILED", "CANCELLED"] as const;
const REAUTH_UPLOAD_MESSAGE =
  "YouTube account needs re-authorization. Reconnect the channel, then approve the upload again.";

const SESSION_CLEAR = {
  sessionUriEnc: null,
  sessionApprovedAt: null,
  sessionAccountId: null,
  sessionChecksum: null,
  sessionTotalBytes: null,
  sessionConfirmedOffset: null,
  sessionLastRequestEnd: null,
} as const;

const accountSelect = {
  id: true,
  channelId: true,
  channelTitle: true,
  avatarUrl: true,
  status: true,
  scopes: true,
  tokenExpiresAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const uploadInclude = {
  account: {
    select: { id: true, channelId: true, channelTitle: true, avatarUrl: true, status: true },
  },
  videoExport: {
    include: {
      race: {
        select: {
          id: true,
          name: true,
          projectId: true,
          project: { select: { id: true, name: true } },
        },
      },
    },
  },
  thumbnail: {
    select: {
      id: true,
      name: true,
      projectId: true,
      exportPath: true,
      exportFormat: true,
      exportBytes: true,
      exportChecksum: true,
      exportedAt: true,
    },
  },
} as const;

type UploadRow = Prisma.YouTubeUploadGetPayload<{ include: typeof uploadInclude }>;
type AccountPublicRow = Prisma.YouTubeAccountGetPayload<{ select: typeof accountSelect }>;

interface PendingOAuth {
  codeVerifier: string;
  expiresAt: number;
}

interface SessionFields {
  sessionApprovedAt: Date | null;
  sessionAccountId: string | null;
  sessionChecksum: string | null;
  sessionTotalBytes: number | null;
  sessionConfirmedOffset: number | null;
  sessionLastRequestEnd: number | null;
}

interface InterruptedUploadRow extends SessionFields {
  id: string;
  accountId: string;
  videoExportId: string | null;
  youtubeVideoId: string | null;
  status: string;
  progress: number;
  approvedAt: Date | null;
  publishAt: Date | null;
  sessionUriEnc: string | null;
  videoExport: {
    id: string;
    relativePath: string;
    checksum: string;
    bytes: number;
  } | null;
}

class ReauthRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReauthRequiredError";
  }
}

class UploadStageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UploadStageError";
  }
}

class ManualReconciliationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManualReconciliationError";
  }
}

function normalizeChecksum(value: string | null | undefined): string {
  return value?.trim().toLowerCase() ?? "";
}

/**
 * Removes resumable upload session URLs from any message persisted or logged.
 * Google occasionally echoes the request URL in error details; those URLs are
 * bearer credentials for the upload session and must never be exposed.
 */
export function sanitizeUploadErrorMessage(
  message: string,
  knownSessionUris: readonly string[] = [],
): string {
  let safe = message;
  for (const uri of knownSessionUris) {
    if (uri) {
      safe = safe.split(uri).join("[upload-session]");
    }
  }
  safe = safe.replace(
    /https?:\/\/[^\s"'<>]*(?:uploadType=resumable|uploadId=|\/upload\/youtube\/v3)[^\s"'<>]*/gi,
    "[upload-session]",
  );
  safe = safe.replace(/\s+/g, " ").trim();
  if (!safe) {
    return "Upload failed";
  }
  return safe.slice(0, 500);
}

@Injectable()
export class YoutubeService implements OnApplicationBootstrap {
  private readonly logger = new Logger(YoutubeService.name);
  private readonly storageRoot: string;
  private readonly webOrigin: string;
  private readonly tokenEncryptionKeyRaw: string | undefined;
  private readonly tokenEncryptionKeysRaw: string | undefined;
  private readonly tokenActiveKeyIdRaw: string | undefined;
  private readonly chunkBytes: number;
  private readonly retryAttempts: number;
  private readonly retryBaseMs: number;
  private readonly pendingOAuth = new Map<string, PendingOAuth>();
  private readonly activeControllers = new Map<string, AbortController>();

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
    private readonly client: GoogleYoutubeClient,
    private readonly realtime: RealtimeGateway,
  ) {
    this.storageRoot = path.resolve(config.getOrThrow<string>("STORAGE_ROOT"));
    this.webOrigin = config.getOrThrow<string>("WEB_ORIGIN").replace(/\/+$/, "");
    this.tokenEncryptionKeyRaw = config.get<string>("TOKEN_ENCRYPTION_KEY");
    this.tokenEncryptionKeysRaw = config.get<string>("TOKEN_ENCRYPTION_KEYS");
    this.tokenActiveKeyIdRaw = config.get<string>("TOKEN_ENCRYPTION_ACTIVE_KEY_ID");
    this.chunkBytes = config.get<number>("YOUTUBE_CHUNK_BYTES") ?? 4_194_304;
    this.retryAttempts = config.get<number>("YOUTUBE_RETRY_ATTEMPTS") ?? 3;
    this.retryBaseMs = config.get<number>("YOUTUBE_RETRY_BASE_MS") ?? 1_000;
  }

  /**
   * Uploads run inside the API process, so an in-flight upload cannot survive a
   * restart. Recover each non-terminal record from persisted resumable session
   * state by asking YouTube what it actually received before deciding whether
   * the session can resume, whether the video id can be recovered, or whether
   * manual reconciliation is required. Retrying (or finishing) always requires
   * a fresh explicit approval.
   */
  async onApplicationBootstrap(): Promise<void> {
    try {
      const rows = await this.prisma.youTubeUpload.findMany({
        where: { status: { in: [...ACTIVE_UPLOAD_STATUSES] } },
        select: {
          id: true,
          accountId: true,
          videoExportId: true,
          youtubeVideoId: true,
          status: true,
          progress: true,
          approvedAt: true,
          publishAt: true,
          sessionUriEnc: true,
          sessionApprovedAt: true,
          sessionAccountId: true,
          sessionChecksum: true,
          sessionTotalBytes: true,
          sessionConfirmedOffset: true,
          sessionLastRequestEnd: true,
          videoExport: {
            select: { id: true, relativePath: true, checksum: true, bytes: true },
          },
        },
      });
      let recovered = 0;
      for (const row of rows) {
        try {
          await this.recoverInterruptedUpload(row);
          recovered += 1;
        } catch (error) {
          this.logger.error(
            `Failed to recover interrupted YouTube upload ${row.id}: ${error instanceof Error ? error.name : "unknown error"}`,
          );
        }
      }
      if (rows.length > 0) {
        this.logger.warn(
          `Recovered ${recovered} of ${rows.length} interrupted YouTube upload(s) after API restart; approval is required again`,
        );
      }
    } catch (error) {
      this.logger.error(
        `Failed to reconcile interrupted YouTube uploads: ${error instanceof Error ? error.name : "unknown error"}`,
      );
    }
  }

  private sessionFinalAttempted(row: {
    sessionLastRequestEnd: number | null;
    sessionTotalBytes: number | null;
  }): boolean {
    if (row.sessionLastRequestEnd === null) {
      return false;
    }
    if (row.sessionTotalBytes === null) {
      return true;
    }
    return row.sessionLastRequestEnd >= row.sessionTotalBytes - 1;
  }

  private sessionHasTracking(row: InterruptedUploadRow): boolean {
    return (
      row.sessionUriEnc !== null ||
      row.sessionApprovedAt !== null ||
      row.sessionAccountId !== null ||
      row.sessionChecksum !== null ||
      row.sessionTotalBytes !== null ||
      row.sessionConfirmedOffset !== null ||
      row.sessionLastRequestEnd !== null
    );
  }

  private progressForOffset(offset: number, totalBytes: number): number {
    if (totalBytes <= 0) {
      return 0;
    }
    return Math.max(0, Math.min(90, Math.round((offset / totalBytes) * 90)));
  }

  private async updateRecoveryRow(
    row: Pick<InterruptedUploadRow, "id" | "status" | "approvedAt">,
    data: Prisma.YouTubeUploadUpdateManyMutationInput,
  ): Promise<boolean> {
    const updated = await this.prisma.youTubeUpload.updateMany({
      where: { id: row.id, status: row.status, approvedAt: row.approvedAt },
      data,
    });
    if (updated.count === 0) {
      return false;
    }
    await this.emitUploadSnapshot(row.id).catch(() => undefined);
    return true;
  }

  private async markReconciliation(
    row: Pick<InterruptedUploadRow, "id" | "status" | "approvedAt">,
    message: string,
  ): Promise<void> {
    await this.updateRecoveryRow(row, {
      status: "RECONCILIATION_REQUIRED",
      approvedAt: null,
      errorMessage: sanitizeUploadErrorMessage(message),
      ...SESSION_CLEAR,
    });
  }

  private async recoverInterruptedUpload(row: InterruptedUploadRow): Promise<void> {
    if (row.status === "AWAITING_APPROVAL") {
      if (row.youtubeVideoId) {
        await this.updateRecoveryRow(row, {
          status: "FAILED",
          approvedAt: null,
          progress: Math.max(row.progress, 90),
          errorMessage:
            "The API restarted before the remaining upload steps finished. The YouTube video already exists; approve the upload again to retry only the remaining steps without creating a duplicate video.",
          ...SESSION_CLEAR,
        });
      } else {
        await this.updateRecoveryRow(row, {
          status: "FAILED",
          approvedAt: null,
          errorMessage:
            "Approval was interrupted when the API restarted before the upload started. Approve the upload again to retry.",
        });
      }
      return;
    }

    if (row.status === "PROCESSING") {
      if (row.youtubeVideoId) {
        await this.updateRecoveryRow(row, {
          status: "FAILED",
          approvedAt: null,
          progress: Math.max(row.progress, 90),
          errorMessage:
            "The API restarted while finishing the upload. The YouTube video already exists; approve the upload again to retry only the remaining steps without creating a duplicate video.",
          ...SESSION_CLEAR,
        });
      } else {
        await this.markReconciliation(
          row,
          "The API restarted while processing the upload and no YouTube video id was persisted. Check YouTube Studio before retrying.",
        );
      }
      return;
    }

    if (row.youtubeVideoId) {
      await this.updateRecoveryRow(row, {
        status: "FAILED",
        approvedAt: null,
        progress: Math.max(row.progress, 90),
        errorMessage:
          "The API restarted after YouTube created the video. The video id was kept; approve the upload again to retry only the remaining steps without creating a duplicate video.",
        ...SESSION_CLEAR,
      });
      return;
    }

    if (!this.sessionHasTracking(row)) {
      await this.markReconciliation(
        row,
        "The API restarted during an upload created by an older version that did not persist resumable upload recovery state. Check YouTube Studio before retrying.",
      );
      return;
    }

    const finalAttempted = this.sessionFinalAttempted(row);
    if (!row.sessionUriEnc) {
      if (finalAttempted) {
        await this.markReconciliation(
          row,
          "The API restarted while the final upload request was in flight and the resumable session was not persisted. Check YouTube Studio before retrying.",
        );
      } else {
        await this.updateRecoveryRow(row, {
          status: "FAILED",
          approvedAt: null,
          progress: 0,
          errorMessage:
            "The API restarted before any video bytes were sent. Approve the upload again to retry.",
          ...SESSION_CLEAR,
        });
      }
      return;
    }

    const exportRow = row.videoExport;
    let bindingIssue: string | null = null;
    if (!exportRow) {
      bindingIssue = "The source video export no longer exists.";
    } else if (
      !row.sessionApprovedAt ||
      !row.approvedAt ||
      row.sessionApprovedAt.getTime() !== row.approvedAt.getTime()
    ) {
      bindingIssue = "The stored upload session does not match the current approval.";
    } else if (row.sessionAccountId !== row.accountId) {
      bindingIssue = "The stored upload session does not match the YouTube account.";
    } else if (
      !row.sessionChecksum ||
      normalizeChecksum(row.sessionChecksum) !== normalizeChecksum(exportRow.checksum)
    ) {
      bindingIssue = "The stored upload session does not match the source video export checksum.";
    } else if (!row.sessionTotalBytes || row.sessionTotalBytes <= 0) {
      bindingIssue = "The stored upload session is missing its total size.";
    } else if (exportRow.bytes > 0 && row.sessionTotalBytes !== exportRow.bytes) {
      bindingIssue = "The stored upload session size does not match the source video export.";
    }
    if (bindingIssue !== null) {
      if (finalAttempted) {
        await this.markReconciliation(
          row,
          `${bindingIssue} The API restarted while the final upload request was in flight. Check YouTube Studio before retrying.`,
        );
      } else {
        await this.updateRecoveryRow(row, {
          status: "FAILED",
          approvedAt: null,
          progress: 0,
          errorMessage: `${bindingIssue} The resumable session was discarded; approve the upload again to start a new upload.`,
          ...SESSION_CLEAR,
        });
      }
      return;
    }
    const totalBytes = row.sessionTotalBytes!;

    let keyring: TokenKeyring;
    try {
      keyring = this.buildKeyring();
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Token encryption is not configured.";
      if (finalAttempted) {
        await this.markReconciliation(
          row,
          `${detail} The API restarted while the final upload request was in flight. Check YouTube Studio before retrying.`,
        );
      } else {
        await this.updateRecoveryRow(row, {
          status: "FAILED",
          approvedAt: null,
          errorMessage: `${detail} The resumable upload session was kept; fix the key configuration and approve the upload again.`,
        });
      }
      return;
    }

    let sessionUri: string;
    try {
      sessionUri = decryptWithKeyring(row.sessionUriEnc, keyring, "youtube-upload-session");
    } catch {
      if (finalAttempted) {
        await this.markReconciliation(
          row,
          "The stored upload session could not be decrypted and the final upload request may have completed. Check YouTube Studio before retrying.",
        );
      } else {
        await this.updateRecoveryRow(row, {
          status: "FAILED",
          approvedAt: null,
          errorMessage:
            "The stored upload session could not be decrypted. Approve the upload again to start a new upload.",
          ...SESSION_CLEAR,
        });
      }
      return;
    }
    const knownSessionUris = [sessionUri];

    try {
      const status = await this.withAccessToken(row.accountId, (accessToken) =>
        this.client.queryUploadStatus({
          accessToken,
          sessionUri,
          totalBytes,
          timeoutMs: RECOVERY_QUERY_TIMEOUT_MS,
        }),
      );
      if (status.done) {
        await this.updateRecoveryRow(row, {
          status: "FAILED",
          approvedAt: null,
          progress: 90,
          youtubeVideoId: status.videoId,
          errorMessage:
            "The API restarted after YouTube completed the upload. The video id was recovered from YouTube; approve the upload again to finish the remaining steps without uploading a duplicate video.",
          ...SESSION_CLEAR,
        });
        return;
      }
      if (status.nextOffset >= totalBytes) {
        await this.markReconciliation(
          row,
          "YouTube confirmed all bytes were received but did not return a video id. Check YouTube Studio before retrying.",
        );
        return;
      }
      const progress = this.progressForOffset(status.nextOffset, totalBytes);
      const message = `Upload was interrupted when the API restarted. YouTube confirmed ${status.nextOffset} of ${totalBytes} bytes; approve the upload again to resume without creating a new video.`;
      await this.updateRecoveryRow(row, {
        status: "FAILED",
        approvedAt: null,
        progress,
        sessionConfirmedOffset: status.nextOffset,
        sessionLastRequestEnd: null,
        errorMessage: sanitizeUploadErrorMessage(message, knownSessionUris),
      });
    } catch (error) {
      await this.handleRecoveryQueryError(row, error, knownSessionUris, finalAttempted);
    }
  }

  private async handleRecoveryQueryError(
    row: InterruptedUploadRow,
    error: unknown,
    knownSessionUris: readonly string[],
    finalAttempted: boolean,
  ): Promise<void> {
    if (error instanceof GoogleCancelledError) {
      throw error;
    }
    if (error instanceof GoogleCompletionError) {
      await this.markReconciliation(row, `${error.message} Check YouTube Studio before retrying.`);
      return;
    }
    if (error instanceof GoogleProtocolError) {
      const message = `YouTube returned an invalid resumable upload status: ${error.message}`;
      if (finalAttempted) {
        await this.markReconciliation(row, `${message} Check YouTube Studio before retrying.`);
      } else {
        await this.updateRecoveryRow(row, {
          status: "FAILED",
          approvedAt: null,
          sessionLastRequestEnd: null,
          errorMessage: sanitizeUploadErrorMessage(
            `${message} Approve the upload again to re-check the upload status.`,
            knownSessionUris,
          ),
        });
      }
      return;
    }
    if (error instanceof ReauthRequiredError) {
      await this.prisma.youTubeAccount
        .updateMany({
          where: { id: row.accountId, status: { not: "REVOKED" } },
          data: { status: "REAUTH_REQUIRED" },
        })
        .catch(() => undefined);
      if (finalAttempted) {
        await this.markReconciliation(
          row,
          `${error.message} Check YouTube Studio before retrying.`,
        );
      } else {
        await this.updateRecoveryRow(row, {
          status: "FAILED",
          approvedAt: null,
          errorMessage: sanitizeUploadErrorMessage(
            `${error.message} Reconnect the channel, then approve the upload again to resume checking the upload.`,
            knownSessionUris,
          ),
        });
      }
      return;
    }
    if (error instanceof TokenCryptoError) {
      if (finalAttempted) {
        await this.markReconciliation(
          row,
          `${error.message} Check YouTube Studio before retrying.`,
        );
      } else {
        await this.updateRecoveryRow(row, {
          status: "FAILED",
          approvedAt: null,
          errorMessage: sanitizeUploadErrorMessage(
            `${error.message} Fix the encryption key configuration, then approve the upload again.`,
            knownSessionUris,
          ),
        });
      }
      return;
    }
    if (error instanceof GoogleApiError) {
      if (error.requiresReauth) {
        await this.handleRecoveryQueryError(
          row,
          new ReauthRequiredError(error.safeMessage),
          knownSessionUris,
          finalAttempted,
        );
        return;
      }
      if (error.status === 404 || error.status === 410 || error.status === 400) {
        if (finalAttempted) {
          await this.markReconciliation(
            row,
            "YouTube no longer recognizes the resumable upload session and the final upload request may have completed. Check YouTube Studio before retrying.",
          );
        } else {
          await this.updateRecoveryRow(row, {
            status: "FAILED",
            approvedAt: null,
            progress: 0,
            errorMessage:
              "The YouTube upload session expired or was not found. Approve the upload again to start a new upload.",
            ...SESSION_CLEAR,
          });
        }
        return;
      }
      if (error.retryable) {
        if (finalAttempted) {
          await this.markReconciliation(
            row,
            `YouTube could not be reached to confirm the resumable upload state (${error.safeMessage}). Check YouTube Studio before retrying.`,
          );
        } else {
          await this.updateRecoveryRow(row, {
            status: "FAILED",
            approvedAt: null,
            errorMessage: sanitizeUploadErrorMessage(
              `YouTube could not be reached to confirm the resumable upload state: ${error.safeMessage} Approve the upload again to resume checking the upload.`,
              knownSessionUris,
            ),
          });
        }
        return;
      }
      if (finalAttempted) {
        await this.markReconciliation(
          row,
          `YouTube rejected the resumable upload status check (${error.safeMessage}). Check YouTube Studio before retrying.`,
        );
      } else {
        await this.updateRecoveryRow(row, {
          status: "FAILED",
          approvedAt: null,
          errorMessage: sanitizeUploadErrorMessage(
            `YouTube rejected the resumable upload status check: ${error.safeMessage}`,
            knownSessionUris,
          ),
        });
      }
      return;
    }
    if (error instanceof GoogleNetworkError) {
      if (finalAttempted) {
        await this.markReconciliation(
          row,
          "YouTube could not be reached to confirm the resumable upload state. Check YouTube Studio before retrying.",
        );
      } else {
        await this.updateRecoveryRow(row, {
          status: "FAILED",
          approvedAt: null,
          errorMessage: sanitizeUploadErrorMessage(
            "YouTube could not be reached to confirm the resumable upload state. Approve the upload again to resume checking the upload.",
            knownSessionUris,
          ),
        });
      }
      return;
    }
    if (error instanceof UploadStageError) {
      if (finalAttempted) {
        await this.markReconciliation(
          row,
          `${error.message} Check YouTube Studio before retrying.`,
        );
      } else {
        await this.updateRecoveryRow(row, {
          status: "FAILED",
          approvedAt: null,
          errorMessage: sanitizeUploadErrorMessage(error.message, knownSessionUris),
        });
      }
      return;
    }
    if (finalAttempted) {
      await this.markReconciliation(
        row,
        "The resumable upload state could not be confirmed after restart. Check YouTube Studio before retrying.",
      );
    } else {
      await this.updateRecoveryRow(row, {
        status: "FAILED",
        approvedAt: null,
        errorMessage:
          "The resumable upload state could not be confirmed after restart. Approve the upload again to retry.",
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Accounts and OAuth
  // ---------------------------------------------------------------------------

  private buildKeyring(): TokenKeyring {
    return parseTokenKeyring({
      legacyKey: this.tokenEncryptionKeyRaw,
      keys: this.tokenEncryptionKeysRaw,
      activeKeyId: this.tokenActiveKeyIdRaw,
    });
  }

  private requireKeyring(): TokenKeyring {
    try {
      return this.buildKeyring();
    } catch (error) {
      throw new ServiceUnavailableException(
        error instanceof Error ? error.message : "YouTube token encryption is not configured.",
      );
    }
  }

  private prunePendingOAuth(now = Date.now()): void {
    for (const [state, pending] of this.pendingOAuth) {
      if (pending.expiresAt <= now) {
        this.pendingOAuth.delete(state);
      }
    }
  }

  connect(): {
    authorizationUrl: string;
    state: string;
    expiresAt: string;
    scopes: string[];
  } {
    if (!this.client.isOAuthConfigured()) {
      throw new ServiceUnavailableException(
        "YouTube OAuth is not configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI.",
      );
    }
    this.requireKeyring();
    const now = Date.now();
    this.prunePendingOAuth(now);
    const state = randomBytes(32).toString("base64url");
    const codeVerifier = randomBytes(48).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
    const expiresAt = now + OAUTH_STATE_TTL_MS;
    this.pendingOAuth.set(state, { codeVerifier, expiresAt });
    const authorizationUrl = this.client.buildAuthorizationUrl({
      state,
      codeChallenge,
      scopes: YOUTUBE_OAUTH_SCOPES,
    });
    return {
      authorizationUrl,
      state,
      expiresAt: new Date(expiresAt).toISOString(),
      scopes: [...YOUTUBE_OAUTH_SCOPES],
    };
  }

  private webRedirect(params: Record<string, string>): string {
    const url = new URL(`${this.webOrigin}/youtube`);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    return url.toString();
  }

  async handleOAuthCallback(params: {
    code?: string;
    state?: string;
    error?: string;
  }): Promise<string> {
    const state = params.state?.trim();
    if (params.error) {
      // A denied or failed authorization consumes its state too.
      if (state) {
        this.pendingOAuth.delete(state);
      }
      this.prunePendingOAuth();
      return this.webRedirect({
        error: params.error === "access_denied" ? "access_denied" : "oauth_failed",
      });
    }
    const pending = state ? this.pendingOAuth.get(state) : undefined;
    if (state) {
      // State is single-use regardless of the exchange result.
      this.pendingOAuth.delete(state);
    }
    this.prunePendingOAuth();
    if (!pending) {
      return this.webRedirect({ error: "invalid_state" });
    }
    if (pending.expiresAt <= Date.now()) {
      return this.webRedirect({ error: "expired_state" });
    }
    const code = params.code?.trim();
    if (!code) {
      return this.webRedirect({ error: "missing_code" });
    }
    try {
      const keyring = this.requireKeyring();
      const tokens = await this.client.exchangeAuthorizationCode({
        code,
        codeVerifier: pending.codeVerifier,
      });
      const channel = await this.client.fetchChannel(tokens.accessToken);
      const existing = await this.prisma.youTubeAccount.findUnique({
        where: { channelId: channel.channelId },
        select: { id: true, refreshTokenEnc: true },
      });
      let refreshTokenEnc: string | null = null;
      if (tokens.refreshToken) {
        refreshTokenEnc = encryptWithKeyring(tokens.refreshToken, keyring, "youtube-token");
      } else if (existing) {
        refreshTokenEnc = existing.refreshTokenEnc;
      }
      if (!refreshTokenEnc) {
        return this.webRedirect({ error: "missing_refresh_token" });
      }
      const accessTokenEnc = encryptWithKeyring(tokens.accessToken, keyring, "youtube-token");
      const scopes =
        tokens.scopes.length > 0 ? tokens.scopes.join(" ") : YOUTUBE_OAUTH_SCOPES.join(" ");
      const tokenExpiresAt = new Date(Date.now() + tokens.expiresInSec * 1000);
      const account = await this.prisma.youTubeAccount.upsert({
        where: { channelId: channel.channelId },
        create: {
          channelId: channel.channelId,
          channelTitle: channel.channelTitle,
          avatarUrl: channel.avatarUrl,
          accessTokenEnc,
          refreshTokenEnc,
          tokenExpiresAt,
          scopes,
          status: "CONNECTED",
        },
        update: {
          channelTitle: channel.channelTitle,
          avatarUrl: channel.avatarUrl,
          accessTokenEnc,
          refreshTokenEnc,
          tokenExpiresAt,
          scopes,
          status: "CONNECTED",
        },
        select: { id: true },
      });
      return this.webRedirect({ connected: "1", accountId: account.id });
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        this.logger.warn("YouTube OAuth callback failed: token encryption is not configured");
        return this.webRedirect({ error: "encryption_unavailable" });
      }
      if (error instanceof TokenCryptoError) {
        this.logger.warn("YouTube OAuth callback failed: token encryption error");
        return this.webRedirect({ error: "encryption_unavailable" });
      }
      if (error instanceof GoogleApiError) {
        this.logger.warn(
          `YouTube OAuth callback failed: Google HTTP ${error.status} (${error.reason ?? error.category})`,
        );
        if (error.reason === "channelNotFound") {
          return this.webRedirect({ error: "channel_not_found" });
        }
        return this.webRedirect({ error: "oauth_exchange_failed" });
      }
      if (error instanceof GoogleNetworkError) {
        this.logger.warn("YouTube OAuth callback failed: Google is unreachable");
        return this.webRedirect({ error: "google_unreachable" });
      }
      this.logger.error(
        `YouTube OAuth callback failed: ${error instanceof Error ? error.name : "unknown error"}`,
      );
      return this.webRedirect({ error: "oauth_failed" });
    }
  }

  private toAccountRecord(row: AccountPublicRow) {
    return {
      id: row.id,
      channelId: row.channelId,
      channelTitle: row.channelTitle,
      avatarUrl: row.avatarUrl,
      status: row.status,
      scopes: row.scopes.split(/\s+/).filter((scope) => scope.length > 0),
      tokenExpiresAt: row.tokenExpiresAt,
      channelUrl: `https://www.youtube.com/channel/${row.channelId}`,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async listAccounts() {
    const rows = await this.prisma.youTubeAccount.findMany({
      select: accountSelect,
      orderBy: { createdAt: "asc" },
    });
    return rows.map((row) => this.toAccountRecord(row));
  }

  async disconnectAccount(id: string) {
    const existing = await this.prisma.youTubeAccount.findUnique({
      where: { id },
      select: { id: true, status: true, accessTokenEnc: true, refreshTokenEnc: true },
    });
    if (!existing) {
      throw new NotFoundException(`YouTube account ${id} was not found`);
    }

    // Stop in-flight uploads before waiting on remote revocation so no video
    // bytes keep flowing to Google while the account is being disconnected.
    const activeUploads = await this.prisma.youTubeUpload.findMany({
      where: { accountId: id, status: { in: [...ACTIVE_UPLOAD_STATUSES] } },
      select: { id: true },
    });
    for (const upload of activeUploads) {
      this.activeControllers.get(upload.id)?.abort();
    }
    if (activeUploads.length > 0) {
      await this.prisma.youTubeUpload.updateMany({
        where: {
          id: { in: activeUploads.map((upload) => upload.id) },
          status: { in: [...ACTIVE_UPLOAD_STATUSES] },
        },
        data: {
          status: "CANCELLED",
          errorMessage: "Cancelled because the YouTube account was disconnected.",
        },
      });
      for (const upload of activeUploads) {
        await this.emitUploadSnapshot(upload.id);
      }
    }

    // Capture the token to revoke, then revoke locally first so no concurrent
    // approval, token refresh or runner can use the account while the remote
    // revocation is in flight.
    let revokeTarget: string | null = null;
    try {
      const keyring = this.buildKeyring();
      if (existing.refreshTokenEnc) {
        revokeTarget = decryptWithKeyring(existing.refreshTokenEnc, keyring, "youtube-token");
      } else if (existing.accessTokenEnc) {
        revokeTarget = decryptWithKeyring(existing.accessTokenEnc, keyring, "youtube-token");
      }
    } catch {
      this.logger.warn(
        `Could not decrypt tokens for account ${id} during disconnect; skipping remote revoke`,
      );
    }

    await this.prisma.youTubeAccount.update({
      where: { id },
      data: {
        status: "REVOKED",
        accessTokenEnc: "",
        refreshTokenEnc: "",
        tokenExpiresAt: new Date(0),
      },
    });

    if (revokeTarget) {
      const revoked = await this.client.revokeToken(revokeTarget);
      if (!revoked) {
        this.logger.warn(`Google token revocation for account ${id} did not succeed`);
      }
    }

    const account = await this.prisma.youTubeAccount.findUniqueOrThrow({
      where: { id },
      select: accountSelect,
    });
    return { ok: true, account: this.toAccountRecord(account) };
  }

  // ---------------------------------------------------------------------------
  // Upload records
  // ---------------------------------------------------------------------------

  private parseTags(tagsJson: string): string[] {
    try {
      const value: unknown = JSON.parse(tagsJson);
      if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) {
        return value;
      }
    } catch {
      // Fall through to empty tags.
    }
    return [];
  }

  private toUploadRecord(row: UploadRow) {
    const videoExport = row.videoExport;
    return {
      id: row.id,
      accountId: row.accountId,
      account: {
        id: row.account.id,
        channelId: row.account.channelId,
        channelTitle: row.account.channelTitle,
        avatarUrl: row.account.avatarUrl,
        status: row.account.status,
      },
      videoExportId: row.videoExportId,
      videoExport: videoExport
        ? {
            id: videoExport.id,
            renderJobId: videoExport.renderJobId,
            raceId: videoExport.raceId,
            raceName: videoExport.race.name,
            projectId: videoExport.race.projectId,
            projectName: videoExport.race.project.name,
            relativePath: videoExport.relativePath,
            format: videoExport.format,
            width: videoExport.width,
            height: videoExport.height,
            fps: videoExport.fps,
            durationSec: videoExport.durationSec,
            bytes: videoExport.bytes,
            checksum: videoExport.checksum,
            createdAt: videoExport.createdAt,
            downloadUrl: `/api/render-jobs/${videoExport.renderJobId}/download`,
          }
        : null,
      thumbnailId: row.thumbnailId,
      thumbnail: row.thumbnail
        ? {
            id: row.thumbnail.id,
            name: row.thumbnail.name,
            projectId: row.thumbnail.projectId,
            exportFormat: row.thumbnail.exportFormat,
            exportBytes: row.thumbnail.exportBytes,
            exportChecksum: row.thumbnail.exportChecksum,
            exportedAt: row.thumbnail.exportedAt,
            exportUrl:
              row.thumbnail.exportPath && row.thumbnail.exportFormat
                ? `/api/thumbnails/${row.thumbnail.id}/file`
                : null,
          }
        : null,
      youtubeVideoId: row.youtubeVideoId,
      youtubeUrl: row.youtubeVideoId ? `https://youtu.be/${row.youtubeVideoId}` : null,
      status: row.status,
      title: row.title,
      description: row.description,
      tags: this.parseTags(row.tagsJson),
      categoryId: row.categoryId,
      playlistId: row.playlistId,
      privacyStatus: row.privacyStatus,
      publishAt: row.publishAt,
      progress: row.progress,
      errorMessage: row.errorMessage,
      approvedAt: row.approvedAt,
      uploadedAt: row.uploadedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private async ensureAccountForDraft(accountId: string): Promise<{ id: string }> {
    const account = await this.prisma.youTubeAccount.findUnique({
      where: { id: accountId },
      select: { id: true, status: true },
    });
    if (!account) {
      throw new NotFoundException(`YouTube account ${accountId} was not found`);
    }
    if (account.status === "REVOKED") {
      throw new ConflictException(
        "YouTube account is disconnected. Connect the channel again before preparing uploads.",
      );
    }
    return { id: account.id };
  }

  private async ensureVideoExport(videoExportId: string) {
    const row = await this.prisma.videoExport.findUnique({
      where: { id: videoExportId },
      include: {
        race: {
          select: {
            id: true,
            name: true,
            projectId: true,
            project: { select: { id: true, name: true } },
          },
        },
      },
    });
    if (!row) {
      throw new NotFoundException(`Video export ${videoExportId} was not found`);
    }
    return row;
  }

  private validateSchedule(
    publishAt: string | Date | null | undefined,
    privacyStatus: string,
    options: { requireFuture?: boolean } = {},
  ): void {
    if (!publishAt) {
      return;
    }
    if (privacyStatus !== "private") {
      throw new BadRequestException(
        "Scheduled uploads must remain private until their publish time",
      );
    }
    const time = publishAt instanceof Date ? publishAt.getTime() : new Date(publishAt).getTime();
    if (!Number.isFinite(time)) {
      throw new BadRequestException("publishAt must be an ISO-8601 timestamp with a timezone");
    }
    if (options.requireFuture !== false && time <= Date.now()) {
      throw new BadRequestException("Scheduled publish time must be in the future");
    }
  }

  private async ensureThumbnailRecord(thumbnailId: string, projectId: string) {
    const row = await this.prisma.thumbnail.findUnique({
      where: { id: thumbnailId },
      select: {
        id: true,
        name: true,
        projectId: true,
        exportPath: true,
        exportFormat: true,
        exportBytes: true,
        exportChecksum: true,
        exportedAt: true,
      },
    });
    if (!row) {
      throw new NotFoundException(`Thumbnail ${thumbnailId} was not found`);
    }
    if (row.projectId !== projectId) {
      throw new BadRequestException(
        "Thumbnail must belong to the same project as the video export",
      );
    }
    if (!row.exportPath || !row.exportFormat || !row.exportChecksum) {
      throw new BadRequestException(
        "Thumbnail has not been exported yet. Export it from the Thumbnail Studio first.",
      );
    }
    if (row.exportBytes !== null && row.exportBytes > YOUTUBE_THUMBNAIL_MAX_BYTES) {
      throw new BadRequestException(
        `Thumbnail is ${row.exportBytes} bytes; YouTube requires thumbnails of at most ${YOUTUBE_THUMBNAIL_MAX_BYTES} bytes (2 MB).`,
      );
    }
    return row;
  }

  async listUploads() {
    const rows = await this.prisma.youTubeUpload.findMany({
      orderBy: { createdAt: "desc" },
      take: 200,
      include: uploadInclude,
    });
    return rows.map((row) => this.toUploadRecord(row));
  }

  async getUpload(id: string) {
    const row = await this.prisma.youTubeUpload.findUnique({
      where: { id },
      include: uploadInclude,
    });
    if (!row) {
      throw new NotFoundException(`Upload ${id} was not found`);
    }
    return this.toUploadRecord(row);
  }

  async createUpload(input: YoutubeUploadCreate) {
    const account = await this.ensureAccountForDraft(input.accountId);
    const exportRow = await this.ensureVideoExport(input.videoExportId);
    this.validateSchedule(input.publishAt ?? null, input.privacyStatus);
    if (input.thumbnailId) {
      await this.ensureThumbnailRecord(input.thumbnailId, exportRow.race.projectId);
    }
    const row = await this.prisma.youTubeUpload.create({
      data: {
        accountId: account.id,
        videoExportId: exportRow.id,
        thumbnailId: input.thumbnailId ?? null,
        status: "DRAFT",
        title: input.title,
        description: input.description,
        tagsJson: JSON.stringify(input.tags),
        categoryId: input.categoryId,
        playlistId: input.playlistId ?? null,
        privacyStatus: input.privacyStatus,
        publishAt: input.publishAt ? new Date(input.publishAt) : null,
        progress: 0,
      },
      include: uploadInclude,
    });
    return this.toUploadRecord(row);
  }

  async updateUpload(id: string, input: YoutubeUploadUpdate) {
    const existing = await this.prisma.youTubeUpload.findUnique({
      where: { id },
      include: uploadInclude,
    });
    if (!existing) {
      throw new NotFoundException(`Upload ${id} was not found`);
    }
    if ((ACTIVE_UPLOAD_STATUSES as readonly string[]).includes(existing.status)) {
      throw new ConflictException(
        "This upload is currently in progress and cannot be edited. Wait for it to finish or cancel it first.",
      );
    }
    if (existing.status === "PUBLISHED" || existing.status === "SCHEDULED") {
      throw new ConflictException("This upload has already been published and cannot be edited.");
    }
    if (existing.status === "RECONCILIATION_REQUIRED") {
      throw new ConflictException(
        "This upload requires manual reconciliation before it can be edited or retried. Check YouTube Studio first.",
      );
    }
    if (!(EDITABLE_UPLOAD_STATUSES as readonly string[]).includes(existing.status)) {
      throw new ConflictException(`Upload ${id} cannot be edited from status ${existing.status}.`);
    }
    const unresolvedFinalAttempt =
      existing.sessionLastRequestEnd !== null &&
      (existing.sessionTotalBytes === null ||
        existing.sessionLastRequestEnd >= existing.sessionTotalBytes - 1);
    if (unresolvedFinalAttempt) {
      throw new ConflictException(
        "The final upload request for this upload has not been confirmed. Approve the upload again so the API can check YouTube before editing metadata.",
      );
    }

    const videoCreated = Boolean(existing.youtubeVideoId);
    const nextPublishAt =
      input.publishAt !== undefined
        ? input.publishAt
          ? new Date(input.publishAt)
          : null
        : existing.publishAt;
    if (videoCreated) {
      const changed: string[] = [];
      if (input.accountId !== undefined && input.accountId !== existing.accountId) {
        changed.push("channel");
      }
      if (input.title !== undefined && input.title !== existing.title) {
        changed.push("title");
      }
      if (input.description !== undefined && input.description !== existing.description) {
        changed.push("description");
      }
      if (
        input.tags !== undefined &&
        JSON.stringify(input.tags) !== JSON.stringify(this.parseTags(existing.tagsJson))
      ) {
        changed.push("tags");
      }
      if (input.categoryId !== undefined && input.categoryId !== existing.categoryId) {
        changed.push("category");
      }
      if (input.privacyStatus !== undefined && input.privacyStatus !== existing.privacyStatus) {
        changed.push("privacy");
      }
      if (
        input.publishAt !== undefined &&
        (nextPublishAt?.getTime() ?? null) !== (existing.publishAt?.getTime() ?? null)
      ) {
        changed.push("schedule");
      }
      if (changed.length > 0) {
        throw new ConflictException(
          `The YouTube video already exists, so ${changed.join(", ")} cannot be changed. Only the thumbnail and playlist can be updated; create a new upload for other changes.`,
        );
      }
    }

    if (input.accountId !== undefined) {
      await this.ensureAccountForDraft(input.accountId);
    }
    if (input.thumbnailId) {
      if (!existing.videoExport) {
        throw new BadRequestException(
          "The video export for this upload no longer exists. Create a new draft with another export.",
        );
      }
      await this.ensureThumbnailRecord(input.thumbnailId, existing.videoExport.race.projectId);
    }
    const finalPrivacy = input.privacyStatus ?? existing.privacyStatus;
    const finalPublishAt = nextPublishAt ? nextPublishAt.toISOString() : null;
    this.validateSchedule(finalPublishAt, finalPrivacy, { requireFuture: !videoCreated });

    const thumbnailChanged =
      input.thumbnailId !== undefined && (input.thumbnailId ?? null) !== existing.thumbnailId;
    const playlistChanged =
      input.playlistId !== undefined && (input.playlistId ?? null) !== existing.playlistId;

    const data: Prisma.YouTubeUploadUncheckedUpdateManyInput = {
      status: "DRAFT",
      approvedAt: null,
      errorMessage: null,
      progress: videoCreated ? Math.max(existing.progress, 90) : 0,
      thumbnailAppliedChecksum:
        videoCreated && !thumbnailChanged ? existing.thumbnailAppliedChecksum : null,
      playlistAppliedId: videoCreated && !playlistChanged ? existing.playlistAppliedId : null,
      ...SESSION_CLEAR,
    };
    if (input.accountId !== undefined) {
      data.accountId = input.accountId;
    }
    if (input.thumbnailId !== undefined) {
      data.thumbnailId = input.thumbnailId ?? null;
    }
    if (input.title !== undefined) {
      data.title = input.title;
    }
    if (input.description !== undefined) {
      data.description = input.description;
    }
    if (input.tags !== undefined) {
      data.tagsJson = JSON.stringify(input.tags);
    }
    if (input.categoryId !== undefined) {
      data.categoryId = input.categoryId;
    }
    if (input.playlistId !== undefined) {
      data.playlistId = input.playlistId;
    }
    if (input.privacyStatus !== undefined) {
      data.privacyStatus = input.privacyStatus;
    }
    if (input.publishAt !== undefined) {
      data.publishAt = nextPublishAt;
    }
    const updated = await this.prisma.youTubeUpload.updateMany({
      where: { id, status: existing.status, approvedAt: existing.approvedAt },
      data,
    });
    if (updated.count === 0) {
      throw new ConflictException("Upload changed state while editing; refresh and try again.");
    }
    await this.emitUploadSnapshot(id);
    const row = await this.prisma.youTubeUpload.findUniqueOrThrow({
      where: { id },
      include: uploadInclude,
    });
    return this.toUploadRecord(row);
  }

  async reconcileUpload(id: string) {
    const existing = await this.prisma.youTubeUpload.findUnique({
      where: { id },
      select: { id: true, status: true, youtubeVideoId: true },
    });
    if (!existing) {
      throw new NotFoundException(`Upload ${id} was not found`);
    }
    if (existing.youtubeVideoId) {
      throw new ConflictException(
        "A YouTube video already exists for this upload. Approve the upload again to finish the remaining steps instead of reconciling.",
      );
    }
    if (existing.status !== "RECONCILIATION_REQUIRED") {
      throw new ConflictException(
        `Upload ${id} does not require reconciliation (status ${existing.status}).`,
      );
    }
    const updated = await this.prisma.youTubeUpload.updateMany({
      where: { id, status: "RECONCILIATION_REQUIRED", youtubeVideoId: null },
      data: {
        status: "FAILED",
        approvedAt: null,
        progress: 0,
        errorMessage:
          "Manual reconciliation confirmed that no video was kept on YouTube. Review the upload and approve it again to retry.",
        thumbnailAppliedChecksum: null,
        playlistAppliedId: null,
        ...SESSION_CLEAR,
      },
    });
    if (updated.count === 0) {
      throw new ConflictException("Upload changed state while reconciling; refresh and try again.");
    }
    await this.emitUploadSnapshot(id);
    const row = await this.prisma.youTubeUpload.findUniqueOrThrow({
      where: { id },
      include: uploadInclude,
    });
    return this.toUploadRecord(row);
  }

  // ---------------------------------------------------------------------------
  // Approval gate, cancellation and upload execution
  // ---------------------------------------------------------------------------

  private resolveStoragePath(relativePath: string, subdir: "exports" | "thumbnails"): string {
    const target = path.resolve(this.storageRoot, ...relativePath.split("/"));
    const expectedRoot = path.join(this.storageRoot, subdir);
    if (!target.startsWith(expectedRoot + path.sep)) {
      throw new BadRequestException(`Stored file path is outside the ${subdir} directory`);
    }
    return target;
  }

  private async resolveThumbnailFile(row: {
    id: string;
    projectId: string;
    exportPath: string | null;
    exportFormat: string | null;
    exportChecksum: string | null;
  }): Promise<{ path: string; bytes: number; contentType: string; checksum: string }> {
    if (!row.exportPath || !row.exportFormat || !row.exportChecksum) {
      throw new BadRequestException(
        "Thumbnail has not been exported yet. Export it from the Thumbnail Studio first.",
      );
    }
    const filePath = this.resolveStoragePath(row.exportPath, "thumbnails");
    let info;
    try {
      info = await stat(filePath);
    } catch {
      throw new BadRequestException(
        `Thumbnail export file for ${row.id} is missing from storage. Export the thumbnail again.`,
      );
    }
    if (!info.isFile()) {
      throw new BadRequestException(`Thumbnail export file for ${row.id} is not a file`);
    }
    if (info.size <= 0) {
      throw new BadRequestException("Thumbnail export file is empty");
    }
    if (info.size > YOUTUBE_THUMBNAIL_MAX_BYTES) {
      throw new BadRequestException(
        `Thumbnail is ${info.size} bytes; YouTube requires thumbnails of at most ${YOUTUBE_THUMBNAIL_MAX_BYTES} bytes (2 MB).`,
      );
    }
    let bytes: Buffer;
    try {
      bytes = await readFile(filePath);
    } catch {
      throw new BadRequestException(
        `Thumbnail export file for ${row.id} is missing from storage. Export the thumbnail again.`,
      );
    }
    if (bytes.length !== info.size) {
      throw new BadRequestException(
        "Thumbnail export file changed while it was being read. Export the thumbnail again.",
      );
    }
    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== row.exportChecksum.trim().toLowerCase()) {
      throw new BadRequestException(
        "Thumbnail export file does not match its stored checksum. Export the thumbnail again.",
      );
    }
    const contentType =
      row.exportFormat === "png"
        ? "image/png"
        : row.exportFormat === "jpeg" || row.exportFormat === "jpg"
          ? "image/jpeg"
          : null;
    if (!contentType) {
      throw new BadRequestException(
        `Thumbnail export format ${row.exportFormat} is not supported by YouTube`,
      );
    }
    return { path: filePath, bytes: bytes.length, contentType, checksum };
  }

  private async hashFileSha256(filePath: string): Promise<{ bytes: number; checksum: string }> {
    let handle: FileHandle;
    try {
      handle = await open(filePath, "r");
    } catch {
      throw new UploadStageError(
        "The video export file is missing from storage. Re-render the race and retry the upload.",
      );
    }
    try {
      const hash = createHash("sha256");
      const buffer = Buffer.alloc(1024 * 1024);
      let total = 0;
      for (;;) {
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, total);
        if (bytesRead <= 0) {
          break;
        }
        hash.update(buffer.subarray(0, bytesRead));
        total += bytesRead;
      }
      return { bytes: total, checksum: hash.digest("hex") };
    } catch (error) {
      if (error instanceof UploadStageError) {
        throw error;
      }
      throw new UploadStageError(
        "The video export file could not be read from storage. Re-render the race and retry the upload.",
      );
    } finally {
      await handle.close();
    }
  }

  async approveUpload(id: string) {
    const existing = await this.prisma.youTubeUpload.findUnique({
      where: { id },
      include: uploadInclude,
    });
    if (!existing) {
      throw new NotFoundException(`Upload ${id} was not found`);
    }
    if ((ACTIVE_UPLOAD_STATUSES as readonly string[]).includes(existing.status)) {
      throw new ConflictException(`Upload ${id} is already in progress (${existing.status})`);
    }
    if (existing.status === "PUBLISHED" || existing.status === "SCHEDULED") {
      throw new ConflictException(`Upload ${id} has already been published`);
    }
    if (existing.status === "RECONCILIATION_REQUIRED") {
      throw new ConflictException(
        "This upload requires manual reconciliation before it can be retried. Check YouTube Studio first.",
      );
    }
    if (existing.account.status === "REAUTH_REQUIRED") {
      throw new ConflictException(
        "YouTube account needs re-authorization. Reconnect the channel, then approve the upload again.",
      );
    }
    if (existing.account.status === "REVOKED") {
      throw new ConflictException(
        "YouTube account is disconnected. Connect the channel before uploading.",
      );
    }
    if (existing.account.status !== "CONNECTED") {
      throw new ConflictException("YouTube account is not connected");
    }
    this.requireKeyring();

    const videoCreated = Boolean(existing.youtubeVideoId);
    if (!videoCreated) {
      if (!existing.videoExport) {
        throw new BadRequestException(
          "The video export for this upload no longer exists. Create a new draft with another export.",
        );
      }
      const exportPath = this.resolveStoragePath(existing.videoExport.relativePath, "exports");
      let exportInfo;
      try {
        exportInfo = await stat(exportPath);
      } catch {
        throw new ConflictException(
          "The video export file is missing from storage. Re-render the race or choose another export.",
        );
      }
      if (!exportInfo.isFile() || exportInfo.size <= 0) {
        throw new BadRequestException("The video export file is empty or invalid");
      }
      let fileDigest: { bytes: number; checksum: string };
      try {
        fileDigest = await this.hashFileSha256(exportPath);
      } catch (error) {
        throw new ConflictException(
          error instanceof Error
            ? error.message
            : "The video export file could not be read from storage.",
        );
      }
      const expectedBytes = existing.videoExport.bytes;
      if (
        fileDigest.bytes !== exportInfo.size ||
        (expectedBytes > 0 && exportInfo.size !== expectedBytes) ||
        fileDigest.checksum !== existing.videoExport.checksum.trim().toLowerCase()
      ) {
        throw new BadRequestException(
          "The video export file does not match its stored checksum or size. Re-render the race or choose another export.",
        );
      }
    }

    if (existing.thumbnailId) {
      if (!existing.thumbnail) {
        throw new BadRequestException(
          "The selected thumbnail was deleted. Edit the upload to choose another thumbnail or clear the selection.",
        );
      }
      if (
        existing.videoExport &&
        existing.thumbnail.projectId !== existing.videoExport.race.projectId
      ) {
        throw new BadRequestException(
          "Thumbnail must belong to the same project as the video export",
        );
      }
      await this.resolveThumbnailFile(existing.thumbnail);
    }

    this.validateSchedule(existing.publishAt, existing.privacyStatus, {
      requireFuture: !videoCreated,
    });

    // A monotonically increasing approval stamp identifies this approval run so
    // a late runner from an earlier approval cannot overwrite a newer attempt.
    const approvedAt = new Date(Math.max(Date.now(), (existing.approvedAt?.getTime() ?? 0) + 1));
    const claimed = await this.prisma.youTubeUpload.updateMany({
      // Bind the transition to the exact state that was validated above so a
      // concurrent cancel/edit cannot be overwritten by this approval, and an
      // approval cannot revive a newer state change.
      where: { id, status: existing.status, approvedAt: existing.approvedAt },
      data: {
        status: "AWAITING_APPROVAL",
        approvedAt,
        errorMessage: null,
        progress: videoCreated ? Math.max(existing.progress, 90) : 0,
      },
    });
    if (claimed.count === 0) {
      throw new ConflictException("Upload changed state while approving; refresh and try again.");
    }
    await this.emitUploadSnapshot(id);
    const row = await this.prisma.youTubeUpload.findUniqueOrThrow({
      where: { id },
      include: uploadInclude,
    });
    const record = this.toUploadRecord(row);
    setImmediate(() => {
      void this.runUpload(id);
    });
    return record;
  }

  async cancelUpload(id: string) {
    const existing = await this.prisma.youTubeUpload.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        youtubeVideoId: true,
        sessionLastRequestEnd: true,
        sessionTotalBytes: true,
      },
    });
    if (!existing) {
      throw new NotFoundException(`Upload ${id} was not found`);
    }
    if (existing.status === "RECONCILIATION_REQUIRED") {
      throw new ConflictException(
        "This upload requires manual reconciliation and cannot be cancelled. Check YouTube Studio first.",
      );
    }
    if (
      existing.status === "PUBLISHED" ||
      existing.status === "SCHEDULED" ||
      existing.status === "FAILED" ||
      existing.status === "CANCELLED"
    ) {
      throw new ConflictException(
        `Upload ${id} cannot be cancelled from status ${existing.status}`,
      );
    }
    const updated = await this.prisma.youTubeUpload.updateMany({
      where: { id, status: { in: ["DRAFT", ...ACTIVE_UPLOAD_STATUSES] } },
      data: { status: "CANCELLED", errorMessage: "Cancelled by user" },
    });
    if (updated.count === 0) {
      throw new ConflictException("Upload changed state while cancelling; refresh and try again.");
    }
    this.activeControllers.get(id)?.abort();
    const cancelled = await this.prisma.youTubeUpload.findUnique({
      where: { id },
      select: {
        youtubeVideoId: true,
        sessionLastRequestEnd: true,
        sessionTotalBytes: true,
      },
    });
    if (cancelled && !cancelled.youtubeVideoId && !this.sessionFinalAttempted(cancelled)) {
      // No final chunk request was in flight, so YouTube cannot have created a
      // video from this session. Discard the partial session so the next
      // approval starts from a clean resumable upload.
      await this.prisma.youTubeUpload.updateMany({
        where: { id, status: "CANCELLED" },
        data: { ...SESSION_CLEAR },
      });
    }
    await this.emitUploadSnapshot(id);
    const row = await this.prisma.youTubeUpload.findUniqueOrThrow({
      where: { id },
      include: uploadInclude,
    });
    return this.toUploadRecord(row);
  }

  private async emitUploadSnapshot(id: string): Promise<void> {
    const row = await this.prisma.youTubeUpload.findUnique({
      where: { id },
      select: {
        id: true,
        accountId: true,
        status: true,
        progress: true,
        youtubeVideoId: true,
        errorMessage: true,
      },
    });
    if (row) {
      this.realtime.emitUploadUpdate(row);
    }
  }

  private async persistAndEmit(params: {
    id: string;
    approvedAt: Date;
    signal: AbortSignal;
    data: Prisma.YouTubeUploadUpdateManyMutationInput;
  }): Promise<void> {
    if (params.signal.aborted) {
      throw new GoogleCancelledError();
    }
    const updated = await this.prisma.youTubeUpload.updateMany({
      where: {
        id: params.id,
        status: { in: [...ACTIVE_UPLOAD_STATUSES] },
        approvedAt: params.approvedAt,
      },
      data: params.data,
    });
    if (updated.count === 0) {
      throw new GoogleCancelledError();
    }
    await this.emitUploadSnapshot(params.id);
  }

  private sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      return Promise.reject(new GoogleCancelledError());
    }
    if (ms <= 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        reject(new GoogleCancelledError());
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private async ensureAccessToken(accountId: string, forceRefresh: boolean): Promise<string> {
    const account = await this.prisma.youTubeAccount.findUnique({
      where: { id: accountId },
      select: {
        id: true,
        status: true,
        accessTokenEnc: true,
        refreshTokenEnc: true,
        tokenExpiresAt: true,
        scopes: true,
      },
    });
    if (!account) {
      throw new UploadStageError(`YouTube account ${accountId} no longer exists.`);
    }
    if (account.status === "REVOKED") {
      throw new UploadStageError("The YouTube account is disconnected.");
    }
    if (account.status === "REAUTH_REQUIRED") {
      throw new ReauthRequiredError(REAUTH_UPLOAD_MESSAGE);
    }
    if (account.status !== "CONNECTED") {
      throw new ReauthRequiredError(REAUTH_UPLOAD_MESSAGE);
    }
    const keyring = this.buildKeyring();
    const needsRefresh =
      forceRefresh || account.tokenExpiresAt.getTime() <= Date.now() + TOKEN_REFRESH_BUFFER_MS;
    if (!needsRefresh) {
      try {
        return decryptWithKeyring(account.accessTokenEnc, keyring, "youtube-token");
      } catch (error) {
        if (!(error instanceof TokenCryptoError)) {
          throw error;
        }
        // Fall through and try to refresh using the stored refresh token.
      }
    }
    if (!account.refreshTokenEnc) {
      throw new ReauthRequiredError(
        "YouTube account is missing a refresh token. Reconnect the channel and approve the upload again.",
      );
    }
    let refreshToken: string;
    try {
      refreshToken = decryptWithKeyring(account.refreshTokenEnc, keyring, "youtube-token");
    } catch (error) {
      if (error instanceof TokenCryptoError) {
        throw new TokenCryptoError(
          `${error.message} Fix the encryption key configuration, then rotate or approve again.`,
        );
      }
      throw error;
    }
    let tokens;
    try {
      tokens = await this.client.refreshAccessToken(refreshToken);
    } catch (error) {
      if (error instanceof GoogleApiError) {
        if (error.reason === "invalid_grant" || error.category === "auth") {
          throw new ReauthRequiredError(error.safeMessage);
        }
        throw new UploadStageError(error.safeMessage);
      }
      throw error;
    }
    let accessTokenEnc: string;
    let refreshTokenEnc: string;
    try {
      accessTokenEnc = encryptWithKeyring(tokens.accessToken, keyring, "youtube-token");
      refreshTokenEnc = encryptWithKeyring(
        tokens.refreshToken ?? refreshToken,
        keyring,
        "youtube-token",
      );
    } catch (error) {
      if (error instanceof TokenCryptoError) {
        throw new TokenCryptoError(
          `${error.message} Fix the encryption key configuration, then approve the upload again.`,
        );
      }
      throw error;
    }
    const tokenExpiresAt = new Date(Date.now() + tokens.expiresInSec * 1000);
    const scopes = tokens.scopes.length > 0 ? tokens.scopes.join(" ") : account.scopes;
    // Guard against a refresh that finishes after the account was disconnected:
    // never resurrect a REVOKED account or persist tokens for it.
    const updated = await this.prisma.youTubeAccount.updateMany({
      where: { id: accountId, status: { not: "REVOKED" } },
      data: { accessTokenEnc, refreshTokenEnc, tokenExpiresAt, scopes, status: "CONNECTED" },
    });
    if (updated.count === 0) {
      throw new UploadStageError("The YouTube account is disconnected.");
    }
    return tokens.accessToken;
  }

  private async withAccessToken<T>(
    accountId: string,
    fn: (accessToken: string) => Promise<T>,
  ): Promise<T> {
    const token = await this.ensureAccessToken(accountId, false);
    try {
      return await fn(token);
    } catch (error) {
      if (error instanceof GoogleApiError && error.requiresReauth) {
        const refreshed = await this.ensureAccessToken(accountId, true);
        try {
          return await fn(refreshed);
        } catch (retryError) {
          if (retryError instanceof GoogleApiError && retryError.requiresReauth) {
            throw new ReauthRequiredError(retryError.safeMessage);
          }
          throw retryError;
        }
      }
      throw error;
    }
  }

  private async withTransientRetry<T>(
    label: string,
    controller: AbortController,
    fn: () => Promise<T>,
  ): Promise<T> {
    let failures = 0;
    for (;;) {
      try {
        return await fn();
      } catch (error) {
        if (error instanceof GoogleCancelledError || controller.signal.aborted) {
          throw new GoogleCancelledError();
        }
        if (error instanceof ReauthRequiredError || error instanceof TokenCryptoError) {
          throw error;
        }
        const retryable =
          error instanceof GoogleNetworkError ||
          (error instanceof GoogleApiError && error.retryable);
        if (!retryable) {
          throw error;
        }
        failures += 1;
        if (failures > this.retryAttempts) {
          const detail = error instanceof Error ? error.message : "unknown error";
          throw new UploadStageError(
            `${label} failed after ${this.retryAttempts} retries: ${detail}`,
          );
        }
        await this.sleepWithAbort(this.retryBaseMs * 2 ** (failures - 1), controller.signal);
      }
    }
  }

  private async readChunk(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
    const buffer = Buffer.alloc(length);
    let totalRead = 0;
    while (totalRead < length) {
      const { bytesRead } = await handle.read(
        buffer,
        totalRead,
        length - totalRead,
        offset + totalRead,
      );
      if (bytesRead <= 0) {
        throw new UploadStageError("Video export file ended before the expected size.");
      }
      totalRead += bytesRead;
    }
    return buffer;
  }

  private async runUpload(id: string): Promise<void> {
    const controller = new AbortController();
    this.activeControllers.set(id, controller);
    let accountId = "";
    let approvalStamp: Date | null = null;
    try {
      const candidate = await this.prisma.youTubeUpload.findUnique({
        where: { id },
        select: {
          id: true,
          status: true,
          approvedAt: true,
          accountId: true,
          youtubeVideoId: true,
          progress: true,
        },
      });
      if (!candidate || candidate.status !== "AWAITING_APPROVAL" || !candidate.approvedAt) {
        return;
      }
      const hasVideo = Boolean(candidate.youtubeVideoId);
      const started = await this.prisma.youTubeUpload.updateMany({
        where: { id, status: "AWAITING_APPROVAL", approvedAt: candidate.approvedAt },
        data: {
          status: "UPLOADING",
          progress: hasVideo ? Math.max(candidate.progress, 90) : 0,
          errorMessage: null,
          ...(hasVideo
            ? {}
            : {
                // Mark the upload as owned by this approval run before any
                // network call. A crash before the resumable session exists
                // can then be distinguished from legacy non-tracked rows.
                sessionApprovedAt: candidate.approvedAt,
                sessionAccountId: candidate.accountId,
                thumbnailAppliedChecksum: null,
                playlistAppliedId: null,
              }),
        },
      });
      if (started.count === 0) {
        return;
      }
      const row = await this.prisma.youTubeUpload.findUnique({ where: { id } });
      if (!row || row.status !== "UPLOADING" || !row.approvedAt) {
        return;
      }
      approvalStamp = row.approvedAt;
      const approvedAt = approvalStamp;
      accountId = row.accountId;
      await this.emitUploadSnapshot(id);

      let youtubeVideoId = row.youtubeVideoId;
      let progress = Math.max(row.progress, hasVideo ? 90 : 0);
      const knownSessionUris: string[] = [];

      if (!youtubeVideoId) {
        if (!row.videoExportId) {
          throw new UploadStageError(
            "The video export for this upload no longer exists. Create a new draft with another export.",
          );
        }
        const exportRow = await this.prisma.videoExport.findUnique({
          where: { id: row.videoExportId },
        });
        if (!exportRow) {
          throw new UploadStageError(
            "The video export for this upload no longer exists. Create a new draft with another export.",
          );
        }
        const filePath = this.resolveStoragePath(exportRow.relativePath, "exports");
        let totalBytes: number;
        try {
          const info = await stat(filePath);
          if (!info.isFile() || info.size <= 0) {
            throw new UploadStageError("The video export file is empty or invalid.");
          }
          totalBytes = info.size;
        } catch (error) {
          if (error instanceof UploadStageError) {
            throw error;
          }
          throw new UploadStageError(
            "The video export file is missing from storage. Re-render the race and retry the upload.",
          );
        }
        const expectedChecksum = normalizeChecksum(exportRow.checksum);
        const fileDigest = await this.hashFileSha256(filePath);
        if (
          fileDigest.bytes !== totalBytes ||
          (exportRow.bytes > 0 && totalBytes !== exportRow.bytes) ||
          fileDigest.checksum !== expectedChecksum
        ) {
          throw new UploadStageError(
            "The video export file does not match its stored checksum or size. Re-render the race and retry the upload.",
          );
        }
        let keyring: TokenKeyring;
        try {
          keyring = this.buildKeyring();
        } catch (error) {
          if (error instanceof TokenCryptoError) {
            throw error;
          }
          throw new TokenCryptoError(
            error instanceof Error ? error.message : "YouTube token encryption is not configured.",
          );
        }

        let hasValidSession = false;
        let sessionUri = "";
        let startOffset = 0;

        if (row.sessionUriEnc) {
          const bindingMatches =
            row.sessionApprovedAt !== null &&
            row.sessionApprovedAt.getTime() <= approvedAt.getTime() &&
            row.sessionAccountId === row.accountId &&
            normalizeChecksum(row.sessionChecksum) === expectedChecksum &&
            row.sessionTotalBytes === totalBytes;
          const finalAttempted = this.sessionFinalAttempted(row);
          if (!bindingMatches) {
            if (finalAttempted) {
              throw new ManualReconciliationError(
                "The stored resumable upload session no longer matches this upload and the final upload request may have completed. Check YouTube Studio before retrying.",
              );
            }
            await this.persistAndEmit({
              id: row.id,
              approvedAt,
              signal: controller.signal,
              data: { status: "UPLOADING", progress: 0, errorMessage: null, ...SESSION_CLEAR },
            });
            progress = 0;
          } else {
            try {
              sessionUri = decryptWithKeyring(row.sessionUriEnc, keyring, "youtube-upload-session");
              knownSessionUris.push(sessionUri);
              hasValidSession = true;
            } catch (error) {
              if (!(error instanceof TokenCryptoError)) {
                throw error;
              }
              if (finalAttempted) {
                throw new ManualReconciliationError(
                  `${error.message} The final upload request may have completed. Check YouTube Studio before retrying.`,
                );
              }
              await this.persistAndEmit({
                id: row.id,
                approvedAt,
                signal: controller.signal,
                data: { status: "UPLOADING", progress: 0, errorMessage: null, ...SESSION_CLEAR },
              });
              progress = 0;
            }
          }
        } else if (row.sessionLastRequestEnd !== null) {
          throw new ManualReconciliationError(
            "The upload session was not persisted and the final upload request may have completed. Check YouTube Studio before retrying.",
          );
        }

        if (hasValidSession) {
          let statusResult: ChunkUploadResult | null = null;
          try {
            statusResult = await this.withTransientRetry(
              "Checking the resumable upload status",
              controller,
              () =>
                this.withAccessToken(row.accountId, (accessToken) =>
                  this.client.queryUploadStatus({
                    accessToken,
                    sessionUri,
                    totalBytes,
                    timeoutMs: STARTUP_QUERY_TIMEOUT_MS,
                  }),
                ),
            );
          } catch (error) {
            if (error instanceof GoogleCancelledError || controller.signal.aborted) {
              throw new GoogleCancelledError();
            }
            if (error instanceof ReauthRequiredError || error instanceof TokenCryptoError) {
              throw error;
            }
            if (error instanceof GoogleCompletionError) {
              throw new ManualReconciliationError(error.message);
            }
            const finalAttempted = this.sessionFinalAttempted(row);
            if (error instanceof GoogleProtocolError) {
              if (finalAttempted) {
                throw new ManualReconciliationError(
                  `${error.message} Check YouTube Studio before retrying.`,
                );
              }
              throw new UploadStageError(
                sanitizeUploadErrorMessage(
                  `${error.message} Approve the upload again to re-check the upload status.`,
                  knownSessionUris,
                ),
              );
            }
            if (
              error instanceof GoogleApiError &&
              (error.status === 404 || error.status === 410 || error.status === 400)
            ) {
              if (finalAttempted) {
                throw new ManualReconciliationError(
                  "YouTube no longer recognizes the resumable upload session and the final upload request may have completed. Check YouTube Studio before retrying.",
                );
              }
              await this.persistAndEmit({
                id: row.id,
                approvedAt,
                signal: controller.signal,
                data: { status: "UPLOADING", progress: 0, errorMessage: null, ...SESSION_CLEAR },
              });
              hasValidSession = false;
              sessionUri = "";
              progress = 0;
            } else {
              const detail =
                error instanceof UploadStageError
                  ? error.message
                  : error instanceof GoogleApiError
                    ? error.safeMessage
                    : error instanceof GoogleNetworkError
                      ? error.message
                      : "The resumable upload status could not be confirmed.";
              if (finalAttempted) {
                throw new ManualReconciliationError(
                  sanitizeUploadErrorMessage(
                    `${detail} Check YouTube Studio before retrying.`,
                    knownSessionUris,
                  ),
                );
              }
              throw new UploadStageError(sanitizeUploadErrorMessage(detail, knownSessionUris));
            }
          }
          if (hasValidSession) {
            if (!statusResult) {
              throw new UploadStageError("The resumable upload status could not be confirmed.");
            }
            if (statusResult.done) {
              youtubeVideoId = statusResult.videoId;
              progress = 90;
              await this.persistAndEmit({
                id: row.id,
                approvedAt,
                signal: controller.signal,
                data: {
                  status: "UPLOADING",
                  progress,
                  youtubeVideoId,
                  errorMessage: null,
                  ...SESSION_CLEAR,
                },
              });
            } else if (statusResult.nextOffset >= totalBytes) {
              throw new ManualReconciliationError(
                "YouTube confirmed all bytes were received but did not return a video id. Check YouTube Studio before retrying.",
              );
            } else {
              startOffset = statusResult.nextOffset;
              progress = this.progressForOffset(startOffset, totalBytes);
              await this.persistAndEmit({
                id: row.id,
                approvedAt,
                signal: controller.signal,
                data: {
                  status: "UPLOADING",
                  progress,
                  sessionConfirmedOffset: startOffset,
                  sessionLastRequestEnd: null,
                  errorMessage: null,
                },
              });
            }
          }
        }

        if (!youtubeVideoId) {
          if (!hasValidSession) {
            await this.persistAndEmit({
              id: row.id,
              approvedAt,
              signal: controller.signal,
              data: {
                status: "UPLOADING",
                progress: 0,
                errorMessage: null,
                sessionUriEnc: null,
                sessionApprovedAt: approvedAt,
                sessionAccountId: row.accountId,
                sessionChecksum: expectedChecksum,
                sessionTotalBytes: totalBytes,
                sessionConfirmedOffset: 0,
                sessionLastRequestEnd: null,
                thumbnailAppliedChecksum: null,
                playlistAppliedId: null,
              },
            });
            const metadata = {
              title: row.title,
              description: row.description,
              tags: this.parseTags(row.tagsJson),
              categoryId: row.categoryId,
              privacyStatus: row.privacyStatus,
              publishAt: row.publishAt ? row.publishAt.toISOString() : null,
            };
            sessionUri = await this.withTransientRetry(
              "Starting the resumable upload",
              controller,
              () =>
                this.withAccessToken(row.accountId, (accessToken) =>
                  this.client.createResumableUpload({
                    accessToken,
                    metadata,
                    totalBytes,
                    contentType: "video/mp4",
                    signal: controller.signal,
                  }),
                ),
            );
            knownSessionUris.push(sessionUri);
            const sessionUriEnc = encryptWithKeyring(sessionUri, keyring, "youtube-upload-session");
            await this.persistAndEmit({
              id: row.id,
              approvedAt,
              signal: controller.signal,
              data: {
                status: "UPLOADING",
                progress: 0,
                errorMessage: null,
                sessionUriEnc,
                sessionApprovedAt: approvedAt,
                sessionAccountId: row.accountId,
                sessionChecksum: expectedChecksum,
                sessionTotalBytes: totalBytes,
                sessionConfirmedOffset: 0,
                sessionLastRequestEnd: null,
              },
            });
            startOffset = 0;
            progress = 0;
          }

          const handle = await open(filePath, "r");
          try {
            let offset = startOffset;
            let failures = 0;
            while (offset < totalBytes) {
              if (controller.signal.aborted) {
                throw new GoogleCancelledError();
              }
              const length = Math.min(this.chunkBytes, totalBytes - offset);
              const chunk = await this.readChunk(handle, offset, length);
              const requestEnd = offset + length - 1;
              const chunkIsFinal = requestEnd >= totalBytes - 1;
              progress = Math.max(progress, this.progressForOffset(offset, totalBytes));
              await this.persistAndEmit({
                id: row.id,
                approvedAt,
                signal: controller.signal,
                data: {
                  status: "UPLOADING",
                  progress,
                  sessionLastRequestEnd: requestEnd,
                  sessionTotalBytes: totalBytes,
                  errorMessage: null,
                },
              });
              let result: ChunkUploadResult | null = null;
              try {
                result = await this.withAccessToken(row.accountId, (accessToken) =>
                  this.client.uploadChunk({
                    accessToken,
                    sessionUri,
                    chunk,
                    start: offset,
                    totalBytes,
                    signal: controller.signal,
                  }),
                );
                failures = 0;
              } catch (error) {
                if (error instanceof GoogleCancelledError || controller.signal.aborted) {
                  throw new GoogleCancelledError();
                }
                if (error instanceof ReauthRequiredError || error instanceof TokenCryptoError) {
                  throw error;
                }
                if (error instanceof GoogleCompletionError) {
                  throw new ManualReconciliationError(error.message);
                }
                if (error instanceof GoogleProtocolError) {
                  if (chunkIsFinal) {
                    throw new ManualReconciliationError(
                      `${error.message} Check YouTube Studio before retrying.`,
                    );
                  }
                  await this.persistAndEmit({
                    id: row.id,
                    approvedAt,
                    signal: controller.signal,
                    data: { sessionLastRequestEnd: null, errorMessage: null },
                  });
                  throw new UploadStageError(error.message);
                }
                if (
                  error instanceof GoogleApiError &&
                  (error.status === 404 || error.status === 410 || error.status === 400)
                ) {
                  if (chunkIsFinal) {
                    throw new ManualReconciliationError(
                      "YouTube no longer recognizes the resumable upload session and the final upload request may have completed. Check YouTube Studio before retrying.",
                    );
                  }
                  await this.persistAndEmit({
                    id: row.id,
                    approvedAt,
                    signal: controller.signal,
                    data: {
                      status: "UPLOADING",
                      progress: 0,
                      errorMessage: null,
                      ...SESSION_CLEAR,
                    },
                  });
                  throw new UploadStageError(
                    "The YouTube upload session expired or was not found. Approve the upload again to start a new upload.",
                  );
                }
                const retryable =
                  error instanceof GoogleNetworkError ||
                  (error instanceof GoogleApiError && error.retryable);
                if (!retryable) {
                  await this.persistAndEmit({
                    id: row.id,
                    approvedAt,
                    signal: controller.signal,
                    data: { sessionLastRequestEnd: null, errorMessage: null },
                  });
                  const detail =
                    error instanceof GoogleApiError
                      ? error.safeMessage
                      : error instanceof Error
                        ? error.message
                        : "unknown error";
                  throw new UploadStageError(sanitizeUploadErrorMessage(detail, knownSessionUris));
                }
                failures += 1;
                let statusResult: ChunkUploadResult | null = null;
                try {
                  statusResult = await this.withAccessToken(row.accountId, (accessToken) =>
                    this.client.queryUploadStatus({
                      accessToken,
                      sessionUri,
                      totalBytes,
                      signal: controller.signal,
                    }),
                  );
                } catch (queryError) {
                  if (queryError instanceof GoogleCancelledError || controller.signal.aborted) {
                    throw new GoogleCancelledError();
                  }
                  if (
                    queryError instanceof ReauthRequiredError ||
                    queryError instanceof TokenCryptoError
                  ) {
                    throw queryError;
                  }
                  if (queryError instanceof GoogleCompletionError) {
                    throw new ManualReconciliationError(queryError.message);
                  }
                  if (queryError instanceof GoogleProtocolError) {
                    if (chunkIsFinal) {
                      throw new ManualReconciliationError(
                        `${queryError.message} Check YouTube Studio before retrying.`,
                      );
                    }
                    await this.persistAndEmit({
                      id: row.id,
                      approvedAt,
                      signal: controller.signal,
                      data: { sessionLastRequestEnd: null, errorMessage: null },
                    });
                    throw new UploadStageError(queryError.message);
                  }
                  if (
                    queryError instanceof GoogleApiError &&
                    (queryError.status === 404 ||
                      queryError.status === 410 ||
                      queryError.status === 400)
                  ) {
                    if (chunkIsFinal) {
                      throw new ManualReconciliationError(
                        "YouTube no longer recognizes the resumable upload session and the final upload request may have completed. Check YouTube Studio before retrying.",
                      );
                    }
                    await this.persistAndEmit({
                      id: row.id,
                      approvedAt,
                      signal: controller.signal,
                      data: {
                        status: "UPLOADING",
                        progress: 0,
                        errorMessage: null,
                        ...SESSION_CLEAR,
                      },
                    });
                    throw new UploadStageError(
                      "The YouTube upload session expired or was not found. Approve the upload again to start a new upload.",
                    );
                  }
                  if (queryError instanceof GoogleApiError && !queryError.retryable) {
                    if (chunkIsFinal) {
                      throw new ManualReconciliationError(
                        `${queryError.safeMessage} Check YouTube Studio before retrying.`,
                      );
                    }
                    await this.persistAndEmit({
                      id: row.id,
                      approvedAt,
                      signal: controller.signal,
                      data: { sessionLastRequestEnd: null, errorMessage: null },
                    });
                    throw new UploadStageError(
                      sanitizeUploadErrorMessage(queryError.safeMessage, knownSessionUris),
                    );
                  }
                  // Network or retryable API error while querying: keep the
                  // marker set and retry confirmation.
                  statusResult = null;
                }
                if (statusResult) {
                  if (statusResult.done) {
                    youtubeVideoId = statusResult.videoId;
                    progress = 90;
                    await this.persistAndEmit({
                      id: row.id,
                      approvedAt,
                      signal: controller.signal,
                      data: {
                        status: "UPLOADING",
                        progress,
                        youtubeVideoId,
                        errorMessage: null,
                        ...SESSION_CLEAR,
                      },
                    });
                    break;
                  }
                  if (statusResult.nextOffset >= totalBytes) {
                    throw new ManualReconciliationError(
                      "YouTube confirmed all bytes were received but did not return a video id. Check YouTube Studio before retrying.",
                    );
                  }
                  offset = statusResult.nextOffset;
                  progress = Math.max(progress, this.progressForOffset(offset, totalBytes));
                  await this.persistAndEmit({
                    id: row.id,
                    approvedAt,
                    signal: controller.signal,
                    data: {
                      status: "UPLOADING",
                      progress,
                      sessionConfirmedOffset: offset,
                      sessionLastRequestEnd: null,
                      errorMessage: null,
                    },
                  });
                  if (failures > this.retryAttempts) {
                    throw new UploadStageError(
                      `Video upload failed after ${this.retryAttempts} retries. Approve the upload again to resume from the confirmed byte offset.`,
                    );
                  }
                  await this.sleepWithAbort(
                    this.retryBaseMs * 2 ** (failures - 1),
                    controller.signal,
                  );
                  continue;
                }
                if (failures > this.retryAttempts) {
                  if (chunkIsFinal) {
                    throw new ManualReconciliationError(
                      `The final video upload request failed after ${this.retryAttempts} retries and its outcome could not be confirmed. Check YouTube Studio before retrying.`,
                    );
                  }
                  throw new UploadStageError(
                    `Video upload failed after ${this.retryAttempts} retries. Approve the upload again to resume the upload.`,
                  );
                }
                await this.sleepWithAbort(
                  this.retryBaseMs * 2 ** (failures - 1),
                  controller.signal,
                );
                continue;
              }
              if (!result) {
                throw new UploadStageError("Video upload failed without a response.");
              }
              if (result.done) {
                youtubeVideoId = result.videoId;
                progress = 90;
                await this.persistAndEmit({
                  id: row.id,
                  approvedAt,
                  signal: controller.signal,
                  data: {
                    status: "UPLOADING",
                    progress,
                    youtubeVideoId,
                    errorMessage: null,
                    ...SESSION_CLEAR,
                  },
                });
                break;
              }
              if (result.nextOffset < 0 || result.nextOffset > requestEnd + 1) {
                if (chunkIsFinal) {
                  throw new ManualReconciliationError(
                    "YouTube returned an invalid resumable upload offset for the final chunk. Check YouTube Studio before retrying.",
                  );
                }
                await this.persistAndEmit({
                  id: row.id,
                  approvedAt,
                  signal: controller.signal,
                  data: { sessionLastRequestEnd: null, errorMessage: null },
                });
                throw new UploadStageError("YouTube returned an invalid resumable upload offset.");
              }
              offset = result.nextOffset;
              progress = Math.max(progress, this.progressForOffset(offset, totalBytes));
              await this.persistAndEmit({
                id: row.id,
                approvedAt,
                signal: controller.signal,
                data: {
                  status: "UPLOADING",
                  progress,
                  sessionConfirmedOffset: offset,
                  sessionLastRequestEnd: null,
                  errorMessage: null,
                },
              });
            }
          } finally {
            await handle.close();
          }
          if (!youtubeVideoId) {
            throw new UploadStageError("YouTube did not return a video id for the uploaded video.");
          }
        }
      } else {
        progress = Math.max(row.progress, 90);
        await this.persistAndEmit({
          id: row.id,
          approvedAt,
          signal: controller.signal,
          data: {
            status: "UPLOADING",
            progress,
            youtubeVideoId,
            errorMessage: null,
            ...SESSION_CLEAR,
          },
        });
      }

      const videoId = youtubeVideoId;
      if (!videoId) {
        throw new UploadStageError("YouTube did not return a video id for the uploaded video.");
      }
      progress = Math.max(progress, 92);
      await this.persistAndEmit({
        id: row.id,
        approvedAt,
        signal: controller.signal,
        data: {
          status: "PROCESSING",
          progress,
          youtubeVideoId: videoId,
          errorMessage: null,
          ...SESSION_CLEAR,
        },
      });

      if (row.thumbnailId) {
        const thumbnail = await this.prisma.thumbnail.findUnique({
          where: { id: row.thumbnailId },
          select: {
            id: true,
            projectId: true,
            exportPath: true,
            exportFormat: true,
            exportChecksum: true,
          },
        });
        if (!thumbnail) {
          throw new UploadStageError(
            "The selected thumbnail was deleted before it could be uploaded.",
          );
        }
        const markerMatches =
          row.thumbnailAppliedChecksum !== null &&
          normalizeChecksum(row.thumbnailAppliedChecksum) ===
            normalizeChecksum(thumbnail.exportChecksum);
        if (markerMatches) {
          progress = Math.max(progress, 95);
          await this.persistAndEmit({
            id: row.id,
            approvedAt,
            signal: controller.signal,
            data: {
              status: "PROCESSING",
              progress,
              youtubeVideoId: videoId,
              errorMessage: null,
              ...SESSION_CLEAR,
            },
          });
        } else {
          let thumbFile: Awaited<ReturnType<YoutubeService["resolveThumbnailFile"]>>;
          try {
            thumbFile = await this.resolveThumbnailFile(thumbnail);
          } catch (error) {
            if (error instanceof BadRequestException) {
              throw new UploadStageError(error.message);
            }
            throw error;
          }
          const thumbChecksum = normalizeChecksum(thumbFile.checksum);
          const thumbBytes = await this.readWholeFile(thumbFile.path, YOUTUBE_THUMBNAIL_MAX_BYTES);
          const uploadedChecksum = createHash("sha256").update(thumbBytes).digest("hex");
          if (uploadedChecksum !== thumbFile.checksum) {
            throw new UploadStageError(
              "Thumbnail export file changed before upload and no longer matches its stored checksum. Export the thumbnail again and retry the upload.",
            );
          }
          await this.withTransientRetry("Setting the thumbnail", controller, () =>
            this.withAccessToken(row.accountId, (accessToken) =>
              this.client.setThumbnail({
                accessToken,
                videoId,
                bytes: thumbBytes,
                contentType: thumbFile.contentType,
              }),
            ),
          );
          progress = Math.max(progress, 95);
          await this.persistAndEmit({
            id: row.id,
            approvedAt,
            signal: controller.signal,
            data: {
              status: "PROCESSING",
              progress,
              youtubeVideoId: videoId,
              errorMessage: null,
              thumbnailAppliedChecksum: thumbChecksum,
              ...SESSION_CLEAR,
            },
          });
        }
      }

      if (row.playlistId && row.playlistAppliedId !== row.playlistId) {
        const playlistId = row.playlistId;
        await this.withTransientRetry("Adding the video to the playlist", controller, () =>
          this.withAccessToken(row.accountId, async (accessToken) => {
            // A crash or timeout can happen after YouTube inserted the item but
            // before the marker was persisted. Check first so recovery never
            // inserts the same video into the playlist twice.
            const alreadyAdded = await this.client.playlistContainsVideo({
              accessToken,
              playlistId,
              videoId,
            });
            if (!alreadyAdded) {
              await this.client.insertPlaylistItem({ accessToken, playlistId, videoId });
            }
          }),
        );
        progress = Math.max(progress, 98);
        await this.persistAndEmit({
          id: row.id,
          approvedAt,
          signal: controller.signal,
          data: {
            status: "PROCESSING",
            progress,
            youtubeVideoId: videoId,
            errorMessage: null,
            playlistAppliedId: playlistId,
            ...SESSION_CLEAR,
          },
        });
      }

      const finalStatus = row.publishAt ? "SCHEDULED" : "PUBLISHED";
      const finalized = await this.prisma.youTubeUpload.updateMany({
        where: { id, status: "PROCESSING", approvedAt },
        data: {
          status: finalStatus,
          progress: 100,
          uploadedAt: new Date(),
          errorMessage: null,
          youtubeVideoId: videoId,
          ...SESSION_CLEAR,
        },
      });
      if (finalized.count > 0) {
        await this.emitUploadSnapshot(id);
        this.logger.log(`Upload ${id} completed with status ${finalStatus}`);
      }
    } catch (error) {
      if (error instanceof GoogleCancelledError || controller.signal.aborted) {
        // Cancel/disconnect paths already persisted CANCELLED; make sure the
        // record cannot stay UPLOADING if the abort raced with a transition.
        if (approvalStamp) {
          const updated = await this.prisma.youTubeUpload
            .updateMany({
              where: {
                id,
                status: { in: [...ACTIVE_UPLOAD_STATUSES] },
                approvedAt: approvalStamp,
              },
              data: { status: "CANCELLED", errorMessage: "Cancelled before completion" },
            })
            .catch(() => ({ count: 0 }));
          if (updated.count > 0) {
            await this.emitUploadSnapshot(id).catch(() => undefined);
          }
        }
      } else if (
        error instanceof ManualReconciliationError ||
        error instanceof GoogleCompletionError
      ) {
        const safeMessage = sanitizeUploadErrorMessage(error.message);
        if (approvalStamp) {
          const updated = await this.prisma.youTubeUpload
            .updateMany({
              where: {
                id,
                status: { in: [...ACTIVE_UPLOAD_STATUSES] },
                approvedAt: approvalStamp,
              },
              data: {
                status: "RECONCILIATION_REQUIRED",
                approvedAt: null,
                errorMessage: safeMessage,
                ...SESSION_CLEAR,
              },
            })
            .catch(() => ({ count: 0 }));
          if (updated.count > 0) {
            await this.emitUploadSnapshot(id).catch(() => undefined);
            this.logger.warn(`Upload ${id} requires manual reconciliation`);
          }
        }
      } else if (error instanceof ReauthRequiredError) {
        const safeMessage = sanitizeUploadErrorMessage(error.message);
        if (approvalStamp) {
          const updated = await this.prisma.youTubeUpload
            .updateMany({
              where: {
                id,
                status: { in: [...ACTIVE_UPLOAD_STATUSES] },
                approvedAt: approvalStamp,
              },
              data: {
                status: "DRAFT",
                approvedAt: null,
                errorMessage: safeMessage,
              },
            })
            .catch(() => ({ count: 0 }));
          if (updated.count > 0) {
            if (accountId) {
              await this.prisma.youTubeAccount
                .updateMany({
                  where: { id: accountId, status: { not: "REVOKED" } },
                  data: { status: "REAUTH_REQUIRED" },
                })
                .catch(() => undefined);
            }
            await this.emitUploadSnapshot(id).catch(() => undefined);
            this.logger.warn(`Upload ${id} paused as draft; account ${accountId} requires reauth`);
          }
        }
      } else if (error instanceof TokenCryptoError) {
        const safeMessage = sanitizeUploadErrorMessage(
          `${error.message} Fix the encryption key configuration, then approve the upload again.`,
        );
        if (approvalStamp) {
          const updated = await this.prisma.youTubeUpload
            .updateMany({
              where: {
                id,
                status: { in: [...ACTIVE_UPLOAD_STATUSES] },
                approvedAt: approvalStamp,
              },
              data: {
                status: "FAILED",
                approvedAt: null,
                errorMessage: safeMessage,
              },
            })
            .catch(() => ({ count: 0 }));
          if (updated.count > 0) {
            await this.emitUploadSnapshot(id).catch(() => undefined);
            this.logger.warn(`Upload ${id} failed due to token encryption configuration`);
          }
        }
      } else {
        const rawMessage =
          error instanceof UploadStageError
            ? error.message
            : error instanceof GoogleApiError
              ? error.safeMessage
              : error instanceof GoogleNetworkError
                ? error.message
                : error instanceof GoogleProtocolError
                  ? error.message
                  : "Upload failed due to an unexpected server error. Retry the upload.";
        const safeMessage = sanitizeUploadErrorMessage(rawMessage);
        if (approvalStamp) {
          const updated = await this.prisma.youTubeUpload
            .updateMany({
              where: {
                id,
                status: { in: [...ACTIVE_UPLOAD_STATUSES] },
                approvedAt: approvalStamp,
              },
              data: { status: "FAILED", errorMessage: safeMessage },
            })
            .catch(() => ({ count: 0 }));
          if (updated.count > 0) {
            await this.emitUploadSnapshot(id).catch(() => undefined);
            this.logger.warn(`Upload ${id} failed: ${safeMessage}`);
          }
        }
      }
    } finally {
      if (this.activeControllers.get(id) === controller) {
        this.activeControllers.delete(id);
      }
    }
  }

  private async readWholeFile(filePath: string, maxBytes: number): Promise<Buffer> {
    let info;
    try {
      info = await stat(filePath);
    } catch {
      throw new UploadStageError(
        "Thumbnail export file is missing from storage. Export the thumbnail again.",
      );
    }
    if (!info.isFile() || info.size <= 0) {
      throw new UploadStageError("Thumbnail export file is empty or invalid.");
    }
    if (info.size > maxBytes) {
      throw new UploadStageError(
        `Thumbnail is ${info.size} bytes; YouTube requires thumbnails of at most ${maxBytes} bytes (2 MB).`,
      );
    }
    let handle: FileHandle;
    try {
      handle = await open(filePath, "r");
    } catch {
      throw new UploadStageError(
        "Thumbnail export file could not be opened. Export the thumbnail again.",
      );
    }
    try {
      const buffer = Buffer.alloc(info.size);
      let totalRead = 0;
      while (totalRead < info.size) {
        const { bytesRead } = await handle.read(
          buffer,
          totalRead,
          info.size - totalRead,
          totalRead,
        );
        if (bytesRead <= 0) {
          throw new UploadStageError("Thumbnail export file ended before the expected size.");
        }
        totalRead += bytesRead;
      }
      return buffer;
    } finally {
      await handle.close();
    }
  }
}
