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
import { GoogleApiError, GoogleCancelledError, GoogleNetworkError } from "./google-errors.js";
import {
  GoogleYoutubeClient,
  YOUTUBE_OAUTH_SCOPES,
  type ChunkUploadResult,
} from "./google-youtube.client.js";
import {
  TokenCryptoError,
  decryptToken,
  encryptToken,
  parseTokenEncryptionKey,
} from "./token-crypto.js";

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const TOKEN_REFRESH_BUFFER_MS = 60 * 1000;
const ACTIVE_UPLOAD_STATUSES = ["AWAITING_APPROVAL", "UPLOADING", "PROCESSING"] as const;
const REAUTH_UPLOAD_MESSAGE =
  "YouTube account needs re-authorization. Reconnect the channel, then approve the upload again.";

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

@Injectable()
export class YoutubeService implements OnApplicationBootstrap {
  private readonly logger = new Logger(YoutubeService.name);
  private readonly storageRoot: string;
  private readonly webOrigin: string;
  private readonly tokenEncryptionKeyRaw: string | undefined;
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
    this.chunkBytes = config.get<number>("YOUTUBE_CHUNK_BYTES") ?? 4_194_304;
    this.retryAttempts = config.get<number>("YOUTUBE_RETRY_ATTEMPTS") ?? 3;
    this.retryBaseMs = config.get<number>("YOUTUBE_RETRY_BASE_MS") ?? 1_000;
  }

  /**
   * Uploads run inside the API process, so an in-flight upload cannot survive a
   * restart. Reconcile any non-terminal records left behind into an explicit
   * failed state instead of showing a phantom active upload forever; retrying
   * always requires a fresh explicit approval.
   */
  async onApplicationBootstrap(): Promise<void> {
    try {
      const recovered = await this.prisma.youTubeUpload.updateMany({
        where: { status: { in: [...ACTIVE_UPLOAD_STATUSES] } },
        data: {
          status: "FAILED",
          approvedAt: null,
          errorMessage:
            "Upload was interrupted when the API restarted before it finished. Approve the upload again to retry.",
        },
      });
      if (recovered.count > 0) {
        this.logger.warn(
          `Recovered ${recovered.count} interrupted YouTube upload(s) after API restart; approval is required again`,
        );
      }
    } catch (error) {
      this.logger.error(
        `Failed to reconcile interrupted YouTube uploads: ${error instanceof Error ? error.name : "unknown error"}`,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Accounts and OAuth
  // ---------------------------------------------------------------------------

  private requireEncryptionKey(): Buffer {
    try {
      return parseTokenEncryptionKey(this.tokenEncryptionKeyRaw);
    } catch (error) {
      throw new ServiceUnavailableException(
        error instanceof Error ? error.message : "TOKEN_ENCRYPTION_KEY is not configured.",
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
    this.requireEncryptionKey();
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
      const key = this.requireEncryptionKey();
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
        refreshTokenEnc = encryptToken(tokens.refreshToken, key);
      } else if (existing) {
        refreshTokenEnc = existing.refreshTokenEnc;
      }
      if (!refreshTokenEnc) {
        return this.webRedirect({ error: "missing_refresh_token" });
      }
      const accessTokenEnc = encryptToken(tokens.accessToken, key);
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

    let revokeTarget: string | null = null;
    try {
      const key = parseTokenEncryptionKey(this.tokenEncryptionKeyRaw);
      if (existing.refreshTokenEnc) {
        revokeTarget = decryptToken(existing.refreshTokenEnc, key);
      } else if (existing.accessTokenEnc) {
        revokeTarget = decryptToken(existing.accessTokenEnc, key);
      }
    } catch (error) {
      this.logger.warn(
        `Could not decrypt tokens for account ${id} during disconnect; skipping remote revoke`,
      );
      void error;
    }
    if (revokeTarget) {
      const revoked = await this.client.revokeToken(revokeTarget);
      if (!revoked) {
        this.logger.warn(`Google token revocation for account ${id} did not succeed`);
      }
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
    if (time <= Date.now()) {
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
    if (existing.status !== "DRAFT") {
      throw new ConflictException(
        "Only draft uploads can be edited. Wait for the upload to finish or cancel it first.",
      );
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
    const finalPublishAt =
      input.publishAt !== undefined
        ? input.publishAt
        : existing.publishAt
          ? existing.publishAt.toISOString()
          : null;
    this.validateSchedule(finalPublishAt, finalPrivacy);

    const data: Prisma.YouTubeUploadUpdateInput = {};
    if (input.accountId !== undefined) {
      data.account = { connect: { id: input.accountId } };
    }
    if (input.thumbnailId !== undefined) {
      data.thumbnail = input.thumbnailId
        ? { connect: { id: input.thumbnailId } }
        : { disconnect: true };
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
      data.publishAt = input.publishAt ? new Date(input.publishAt) : null;
    }
    const row = await this.prisma.youTubeUpload.update({
      where: { id },
      data,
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
    this.requireEncryptionKey();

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

    if (existing.thumbnailId) {
      if (!existing.thumbnail) {
        throw new BadRequestException(
          "The selected thumbnail was deleted. Edit the upload to choose another thumbnail or clear the selection.",
        );
      }
      if (existing.thumbnail.projectId !== existing.videoExport.race.projectId) {
        throw new BadRequestException(
          "Thumbnail must belong to the same project as the video export",
        );
      }
      await this.resolveThumbnailFile(existing.thumbnail);
    }

    this.validateSchedule(existing.publishAt, existing.privacyStatus);

    // A monotonically increasing approval stamp identifies this approval run so
    // a late runner from an earlier approval cannot overwrite a newer attempt.
    const approvedAt = new Date(Math.max(Date.now(), (existing.approvedAt?.getTime() ?? 0) + 1));
    const claimed = await this.prisma.youTubeUpload.updateMany({
      where: { id, status: { in: ["DRAFT", "FAILED", "CANCELLED"] } },
      data: {
        status: "AWAITING_APPROVAL",
        approvedAt,
        errorMessage: null,
        progress: 0,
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
      select: { id: true, status: true },
    });
    if (!existing) {
      throw new NotFoundException(`Upload ${id} was not found`);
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
    status?: string;
    progress: number;
    youtubeVideoId?: string | null;
    errorMessage?: string | null;
    signal: AbortSignal;
  }): Promise<void> {
    if (params.signal.aborted) {
      throw new GoogleCancelledError();
    }
    const data: Prisma.YouTubeUploadUpdateManyMutationInput = { progress: params.progress };
    if (params.status) {
      data.status = params.status;
    }
    if (params.youtubeVideoId) {
      data.youtubeVideoId = params.youtubeVideoId;
    }
    if (params.errorMessage !== undefined) {
      data.errorMessage = params.errorMessage;
    }
    const updated = await this.prisma.youTubeUpload.updateMany({
      where: {
        id: params.id,
        status: { in: [...ACTIVE_UPLOAD_STATUSES] },
        approvedAt: params.approvedAt,
      },
      data,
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
    let key: Buffer;
    try {
      key = parseTokenEncryptionKey(this.tokenEncryptionKeyRaw);
    } catch (error) {
      throw new ReauthRequiredError(
        error instanceof Error
          ? `${error.message} Reconnect the channel after fixing the key.`
          : "TOKEN_ENCRYPTION_KEY is not configured.",
      );
    }
    const needsRefresh =
      forceRefresh || account.tokenExpiresAt.getTime() <= Date.now() + TOKEN_REFRESH_BUFFER_MS;
    if (!needsRefresh) {
      try {
        return decryptToken(account.accessTokenEnc, key);
      } catch {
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
      refreshToken = decryptToken(account.refreshTokenEnc, key);
    } catch {
      throw new ReauthRequiredError(
        "Stored YouTube credentials could not be decrypted. Reconnect the channel and approve the upload again.",
      );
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
      accessTokenEnc = encryptToken(tokens.accessToken, key);
      refreshTokenEnc = tokens.refreshToken
        ? encryptToken(tokens.refreshToken, key)
        : account.refreshTokenEnc;
    } catch {
      throw new ReauthRequiredError(
        "YouTube tokens could not be encrypted. Check TOKEN_ENCRYPTION_KEY and reconnect the channel.",
      );
    }
    const tokenExpiresAt = new Date(Date.now() + tokens.expiresInSec * 1000);
    const scopes = tokens.scopes.length > 0 ? tokens.scopes.join(" ") : account.scopes;
    await this.prisma.youTubeAccount.update({
      where: { id: accountId },
      data: { accessTokenEnc, refreshTokenEnc, tokenExpiresAt, scopes, status: "CONNECTED" },
    });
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
      const started = await this.prisma.youTubeUpload.updateMany({
        where: { id, status: "AWAITING_APPROVAL", approvedAt: { not: null } },
        data: { status: "UPLOADING", progress: 0, errorMessage: null },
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
      let progress = 0;
      let status = "UPLOADING";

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
        const metadata = {
          title: row.title,
          description: row.description,
          tags: this.parseTags(row.tagsJson),
          categoryId: row.categoryId,
          privacyStatus: row.privacyStatus,
          publishAt: row.publishAt ? row.publishAt.toISOString() : null,
        };
        const sessionUri = await this.withTransientRetry(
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
        await this.persistAndEmit({
          id: row.id,
          approvedAt,
          status: "UPLOADING",
          progress: 0,
          youtubeVideoId,
          errorMessage: null,
          signal: controller.signal,
        });
        const handle = await open(filePath, "r");
        try {
          let offset = 0;
          let failures = 0;
          while (offset < totalBytes) {
            if (controller.signal.aborted) {
              throw new GoogleCancelledError();
            }
            const length = Math.min(this.chunkBytes, totalBytes - offset);
            const chunk = await this.readChunk(handle, offset, length);
            let result: ChunkUploadResult;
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
                  `Video upload failed after ${this.retryAttempts} retries: ${detail}`,
                );
              }
              await this.sleepWithAbort(this.retryBaseMs * 2 ** (failures - 1), controller.signal);
              // Ask YouTube how much it actually received before resuming.
              try {
                const statusResult = await this.withAccessToken(row.accountId, (accessToken) =>
                  this.client.queryUploadStatus({
                    accessToken,
                    sessionUri,
                    totalBytes,
                    signal: controller.signal,
                  }),
                );
                if (statusResult.done) {
                  youtubeVideoId = statusResult.videoId;
                  offset = totalBytes;
                  progress = 90;
                  await this.persistAndEmit({
                    id: row.id,
                    approvedAt,
                    status: "UPLOADING",
                    progress,
                    youtubeVideoId,
                    errorMessage: null,
                    signal: controller.signal,
                  });
                  break;
                }
                offset = statusResult.nextOffset;
                progress = Math.max(progress, Math.min(90, Math.round((offset / totalBytes) * 90)));
                await this.persistAndEmit({
                  id: row.id,
                  approvedAt,
                  status: "UPLOADING",
                  progress,
                  youtubeVideoId,
                  errorMessage: null,
                  signal: controller.signal,
                });
              } catch (queryError) {
                if (queryError instanceof GoogleCancelledError || controller.signal.aborted) {
                  throw new GoogleCancelledError();
                }
                if (queryError instanceof ReauthRequiredError) {
                  throw queryError;
                }
                if (queryError instanceof TokenCryptoError) {
                  throw queryError;
                }
                if (queryError instanceof GoogleApiError && !queryError.retryable) {
                  throw queryError;
                }
                // Keep the last confirmed offset and retry the same chunk.
              }
              continue;
            }
            if (result.done) {
              youtubeVideoId = result.videoId;
              offset = totalBytes;
              progress = 90;
              await this.persistAndEmit({
                id: row.id,
                approvedAt,
                status: "UPLOADING",
                progress,
                youtubeVideoId,
                errorMessage: null,
                signal: controller.signal,
              });
              break;
            }
            offset = result.nextOffset;
            progress = Math.max(progress, Math.min(90, Math.round((offset / totalBytes) * 90)));
            await this.persistAndEmit({
              id: row.id,
              approvedAt,
              status: "UPLOADING",
              progress,
              youtubeVideoId,
              errorMessage: null,
              signal: controller.signal,
            });
          }
        } finally {
          await handle.close();
        }
        if (!youtubeVideoId) {
          throw new UploadStageError("YouTube did not return a video id for the uploaded video.");
        }
      } else {
        progress = Math.max(row.progress, 90);
        await this.persistAndEmit({
          id: row.id,
          approvedAt,
          status: "UPLOADING",
          progress,
          youtubeVideoId,
          errorMessage: null,
          signal: controller.signal,
        });
      }

      const videoId = youtubeVideoId;
      status = "PROCESSING";
      progress = Math.max(progress, 92);
      await this.persistAndEmit({
        id: row.id,
        approvedAt,
        status: "PROCESSING",
        progress,
        youtubeVideoId: videoId,
        errorMessage: null,
        signal: controller.signal,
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
        let thumbFile: Awaited<ReturnType<YoutubeService["resolveThumbnailFile"]>>;
        try {
          thumbFile = await this.resolveThumbnailFile(thumbnail);
        } catch (error) {
          if (error instanceof BadRequestException) {
            throw new UploadStageError(error.message);
          }
          throw error;
        }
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
        progress = 95;
        await this.persistAndEmit({
          id: row.id,
          approvedAt,
          status: "PROCESSING",
          progress,
          youtubeVideoId: videoId,
          errorMessage: null,
          signal: controller.signal,
        });
      }

      if (row.playlistId) {
        const playlistId = row.playlistId;
        await this.withTransientRetry("Adding the video to the playlist", controller, () =>
          this.withAccessToken(row.accountId, (accessToken) =>
            this.client.insertPlaylistItem({ accessToken, playlistId, videoId }),
          ),
        );
        progress = 98;
        await this.persistAndEmit({
          id: row.id,
          approvedAt,
          status: "PROCESSING",
          progress,
          youtubeVideoId: videoId,
          errorMessage: null,
          signal: controller.signal,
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
        },
      });
      if (finalized.count > 0) {
        await this.emitUploadSnapshot(id);
        this.logger.log(`Upload ${id} completed with status ${finalStatus} (${status})`);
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
      } else if (error instanceof ReauthRequiredError || error instanceof TokenCryptoError) {
        const message =
          error instanceof ReauthRequiredError
            ? error.message
            : `${error.message} Reconnect the channel and approve the upload again.`;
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
                errorMessage: message.slice(0, 500),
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
      } else {
        const rawMessage =
          error instanceof UploadStageError
            ? error.message
            : error instanceof GoogleApiError
              ? error.safeMessage
              : error instanceof GoogleNetworkError
                ? error.message
                : "Upload failed due to an unexpected server error. Retry the upload.";
        const safeMessage = rawMessage.replace(/\s+/g, " ").trim().slice(0, 500) || "Upload failed";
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
