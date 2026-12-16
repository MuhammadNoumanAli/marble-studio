import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  GoogleApiError,
  GoogleCancelledError,
  GoogleCompletionError,
  GoogleNetworkError,
  GoogleProtocolError,
} from "./google-errors.js";

export const YOUTUBE_OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/youtube",
] as const;

export const DEFAULT_GOOGLE_URLS = {
  auth: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  api: "https://www.googleapis.com/youtube/v3",
  upload: "https://www.googleapis.com/upload/youtube/v3",
} as const;

export interface OAuthTokenResponse {
  accessToken: string;
  expiresInSec: number;
  refreshToken: string | null;
  scopes: string[];
  tokenType: string;
}

export interface GoogleChannel {
  channelId: string;
  channelTitle: string;
  avatarUrl: string | null;
}

export interface ResumableUploadMetadata {
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  privacyStatus: string;
  publishAt: string | null;
}

export type ChunkUploadResult =
  { done: false; nextOffset: number } | { done: true; videoId: string };

function readOptional(config: ConfigService, key: string): string | undefined {
  const value = config.get<string>(key)?.trim();
  return value ? value : undefined;
}

@Injectable()
export class GoogleYoutubeClient {
  private readonly clientId: string | undefined;
  private readonly clientSecret: string | undefined;
  private readonly redirectUri: string | undefined;
  private readonly authUrl: string;
  private readonly tokenUrl: string;
  private readonly revokeUrl: string;
  private readonly apiBase: string;
  private readonly uploadBase: string;
  private readonly requestTimeoutMs: number;

  constructor(config: ConfigService) {
    this.clientId = readOptional(config, "GOOGLE_CLIENT_ID");
    this.clientSecret = readOptional(config, "GOOGLE_CLIENT_SECRET");
    this.redirectUri = readOptional(config, "GOOGLE_REDIRECT_URI");
    this.authUrl = readOptional(config, "GOOGLE_AUTH_URL") ?? DEFAULT_GOOGLE_URLS.auth;
    this.tokenUrl = readOptional(config, "GOOGLE_TOKEN_URL") ?? DEFAULT_GOOGLE_URLS.token;
    this.revokeUrl = readOptional(config, "GOOGLE_REVOKE_URL") ?? DEFAULT_GOOGLE_URLS.revoke;
    this.apiBase = (
      readOptional(config, "GOOGLE_YOUTUBE_API_URL") ?? DEFAULT_GOOGLE_URLS.api
    ).replace(/\/+$/, "");
    this.uploadBase = (
      readOptional(config, "GOOGLE_YOUTUBE_UPLOAD_URL") ?? DEFAULT_GOOGLE_URLS.upload
    ).replace(/\/+$/, "");
    this.requestTimeoutMs = config.get<number>("YOUTUBE_REQUEST_TIMEOUT_MS") ?? 120_000;
  }

  isOAuthConfigured(): boolean {
    return Boolean(this.clientId && this.clientSecret && this.redirectUri);
  }

  buildAuthorizationUrl(input: {
    state: string;
    codeChallenge: string;
    scopes: readonly string[];
  }): string {
    const { clientId, redirectUri, clientSecret } = this.requireOAuthConfig();
    void clientSecret;
    const url = new URL(this.authUrl);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", input.scopes.join(" "));
    url.searchParams.set("access_type", "offline");
    // Force a refresh token even when the channel was previously authorized.
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("include_granted_scopes", "true");
    url.searchParams.set("state", input.state);
    url.searchParams.set("code_challenge", input.codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    return url.toString();
  }

  async exchangeAuthorizationCode(input: {
    code: string;
    codeVerifier: string;
  }): Promise<OAuthTokenResponse> {
    const { clientId, clientSecret, redirectUri } = this.requireOAuthConfig();
    const body = new URLSearchParams({
      code: input.code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code_verifier: input.codeVerifier,
    });
    const response = await this.request(
      this.tokenUrl,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body,
      },
      undefined,
      30_000,
    );
    if (!response.ok) {
      throw new GoogleApiError(response.status, await safeText(response));
    }
    return parseTokenResponse(await response.json());
  }

  async refreshAccessToken(refreshToken: string): Promise<OAuthTokenResponse> {
    const { clientId, clientSecret } = this.requireOAuthConfig();
    const body = new URLSearchParams({
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
    });
    const response = await this.request(
      this.tokenUrl,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body,
      },
      undefined,
      30_000,
    );
    if (!response.ok) {
      throw new GoogleApiError(response.status, await safeText(response));
    }
    return parseTokenResponse(await response.json());
  }

  /** Best-effort token revocation; failures never block local disconnection. */
  async revokeToken(token: string): Promise<boolean> {
    if (!this.isOAuthConfigured() || !token) {
      return false;
    }
    try {
      const response = await this.request(
        this.revokeUrl,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
          },
          body: new URLSearchParams({ token }),
        },
        undefined,
        15_000,
      );
      await response.arrayBuffer().catch(() => undefined);
      return response.ok;
    } catch {
      return false;
    }
  }

  async fetchChannel(accessToken: string): Promise<GoogleChannel> {
    const url = `${this.apiBase}/channels?part=snippet&mine=true`;
    const response = await this.request(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    });
    if (!response.ok) {
      throw new GoogleApiError(response.status, await safeText(response));
    }
    const payload = (await response.json()) as {
      items?: Array<{
        id?: unknown;
        snippet?: {
          title?: unknown;
          thumbnails?: Record<string, { url?: unknown } | undefined>;
        };
      }>;
    };
    const item = Array.isArray(payload.items) ? payload.items[0] : undefined;
    if (!item || typeof item.id !== "string" || item.id.length === 0) {
      throw new GoogleApiError(
        404,
        JSON.stringify({
          error: {
            code: 404,
            message: "No YouTube channel is attached to this Google account",
            errors: [{ reason: "channelNotFound" }],
          },
        }),
      );
    }
    const title =
      typeof item.snippet?.title === "string" && item.snippet.title.trim()
        ? item.snippet.title.trim()
        : item.id;
    const thumbnails = item.snippet?.thumbnails ?? {};
    const avatarCandidate =
      thumbnails.high?.url ?? thumbnails.medium?.url ?? thumbnails.default?.url ?? null;
    const avatarUrl = typeof avatarCandidate === "string" ? avatarCandidate : null;
    return { channelId: item.id, channelTitle: title, avatarUrl };
  }

  async createResumableUpload(input: {
    accessToken: string;
    metadata: ResumableUploadMetadata;
    totalBytes: number;
    contentType: string;
    signal?: AbortSignal;
  }): Promise<string> {
    const snippet: Record<string, unknown> = {
      title: input.metadata.title,
      description: input.metadata.description,
      categoryId: input.metadata.categoryId,
    };
    if (input.metadata.tags.length > 0) {
      snippet.tags = input.metadata.tags;
    }
    const status: Record<string, unknown> = {
      privacyStatus: input.metadata.privacyStatus,
      selfDeclaredMadeForKids: false,
    };
    if (input.metadata.publishAt) {
      status.publishAt = input.metadata.publishAt;
    }
    const url = `${this.uploadBase}/videos?uploadType=resumable&part=snippet,status`;
    const response = await this.request(
      url,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Length": String(input.totalBytes),
          "X-Upload-Content-Type": input.contentType,
        },
        body: JSON.stringify({ snippet, status }),
      },
      input.signal,
    );
    if (!response.ok) {
      throw new GoogleApiError(response.status, await safeText(response));
    }
    await response.arrayBuffer().catch(() => undefined);
    const location = response.headers.get("location");
    if (!location) {
      throw new GoogleNetworkError("YouTube did not return a resumable upload session URL.");
    }
    try {
      return new URL(location, this.uploadBase).toString();
    } catch {
      throw new GoogleNetworkError("YouTube returned an invalid resumable upload session URL.");
    }
  }

  async uploadChunk(input: {
    accessToken: string;
    sessionUri: string;
    chunk: Buffer;
    start: number;
    totalBytes: number;
    signal?: AbortSignal;
  }): Promise<ChunkUploadResult> {
    const end = input.start + input.chunk.length - 1;
    const response = await this.request(
      input.sessionUri,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${input.accessToken}`,
          "Content-Type": "video/mp4",
          "Content-Length": String(input.chunk.length),
          "Content-Range": `bytes ${input.start}-${end}/${input.totalBytes}`,
        },
        body: input.chunk,
      },
      input.signal,
    );
    // A 308 without a Range header means zero bytes of this request were
    // committed, so the next attempt must resume from the request's start,
    // not after its end (which would silently skip uncommitted bytes).
    return this.parseChunkResponse(response, input.start, input.totalBytes);
  }

  async queryUploadStatus(input: {
    accessToken: string;
    sessionUri: string;
    totalBytes: number;
    signal?: AbortSignal;
    timeoutMs?: number;
  }): Promise<ChunkUploadResult> {
    const response = await this.request(
      input.sessionUri,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${input.accessToken}`,
          "Content-Length": "0",
          "Content-Range": `bytes */${input.totalBytes}`,
        },
      },
      input.signal,
      input.timeoutMs,
    );
    return this.parseChunkResponse(response, 0, input.totalBytes);
  }

  async setThumbnail(input: {
    accessToken: string;
    videoId: string;
    bytes: Buffer;
    contentType: string;
  }): Promise<void> {
    const url = `${this.uploadBase}/thumbnails/set?videoId=${encodeURIComponent(input.videoId)}`;
    const response = await this.request(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": input.contentType,
        "Content-Length": String(input.bytes.length),
      },
      body: input.bytes,
    });
    if (!response.ok) {
      throw new GoogleApiError(response.status, await safeText(response));
    }
    await response.arrayBuffer().catch(() => undefined);
  }

  async insertPlaylistItem(input: {
    accessToken: string;
    playlistId: string;
    videoId: string;
  }): Promise<void> {
    const url = `${this.apiBase}/playlistItems?part=snippet`;
    const response = await this.request(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
      },
      body: JSON.stringify({
        snippet: {
          playlistId: input.playlistId,
          resourceId: { kind: "youtube#video", videoId: input.videoId },
        },
      }),
    });
    if (!response.ok) {
      throw new GoogleApiError(response.status, await safeText(response));
    }
    await response.arrayBuffer().catch(() => undefined);
  }

  async playlistContainsVideo(input: {
    accessToken: string;
    playlistId: string;
    videoId: string;
  }): Promise<boolean> {
    const params = new URLSearchParams({
      part: "snippet",
      playlistId: input.playlistId,
      videoId: input.videoId,
    });
    const response = await this.request(`${this.apiBase}/playlistItems?${params.toString()}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        Accept: "application/json",
      },
    });
    if (!response.ok) {
      throw new GoogleApiError(response.status, await safeText(response));
    }
    const text = await safeText(response);
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new GoogleProtocolError("YouTube returned an invalid playlist item list response.");
    }
    if (typeof payload !== "object" || payload === null) {
      throw new GoogleProtocolError("YouTube returned an invalid playlist item list response.");
    }
    const items = (payload as { items?: unknown }).items;
    if (!Array.isArray(items)) {
      throw new GoogleProtocolError("YouTube returned an invalid playlist item list response.");
    }
    return items.some((item) => {
      if (typeof item !== "object" || item === null) {
        return false;
      }
      const snippet = (item as { snippet?: unknown }).snippet;
      if (typeof snippet !== "object" || snippet === null) {
        return false;
      }
      const record = snippet as {
        playlistId?: unknown;
        resourceId?: { videoId?: unknown } | null;
      };
      const matchesVideo = record.resourceId?.videoId === input.videoId;
      const matchesPlaylist =
        record.playlistId === undefined || record.playlistId === input.playlistId;
      return matchesVideo && matchesPlaylist;
    });
  }

  private async parseChunkResponse(
    response: Response,
    fallbackNextOffset: number,
    totalBytes?: number,
  ): Promise<ChunkUploadResult> {
    if (response.status === 308) {
      const range = response.headers.get("range");
      await response.arrayBuffer().catch(() => undefined);
      if (range) {
        const match = /^bytes=0-(\d+)$/i.exec(range.trim());
        if (!match?.[1]) {
          throw new GoogleProtocolError(
            "YouTube returned a malformed resumable upload Range header.",
          );
        }
        const nextOffset = Number(match[1]) + 1;
        if (!Number.isSafeInteger(nextOffset) || nextOffset < 0) {
          throw new GoogleProtocolError("YouTube returned an invalid resumable upload offset.");
        }
        if (totalBytes !== undefined && nextOffset > totalBytes) {
          throw new GoogleProtocolError(
            "YouTube reported a committed offset beyond the end of the file.",
          );
        }
        return { done: false, nextOffset };
      }
      return { done: false, nextOffset: fallbackNextOffset };
    }
    if (response.ok) {
      const text = await safeText(response);
      let videoId = "";
      try {
        const parsed = JSON.parse(text) as { id?: unknown };
        if (typeof parsed.id === "string") {
          videoId = parsed.id;
        }
      } catch {
        // Handled below.
      }
      if (!videoId) {
        throw new GoogleCompletionError(
          "YouTube completed the upload without returning a video id.",
        );
      }
      return { done: true, videoId };
    }
    throw new GoogleApiError(response.status, await safeText(response));
  }

  private requireOAuthConfig(): {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  } {
    if (!this.clientId || !this.clientSecret || !this.redirectUri) {
      throw new GoogleNetworkError(
        "YouTube OAuth is not configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI.",
      );
    }
    return {
      clientId: this.clientId,
      clientSecret: this.clientSecret,
      redirectUri: this.redirectUri,
    };
  }

  private async request(
    url: string,
    init: RequestInit,
    externalSignal?: AbortSignal,
    timeoutMs: number = this.requestTimeoutMs,
  ): Promise<Response> {
    if (externalSignal?.aborted) {
      throw new GoogleCancelledError();
    }
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = externalSignal
      ? AbortSignal.any([externalSignal, timeoutSignal])
      : timeoutSignal;
    try {
      return await fetch(url, { ...init, signal });
    } catch (error) {
      if (externalSignal?.aborted) {
        throw new GoogleCancelledError();
      }
      if (timeoutSignal.aborted) {
        throw new GoogleNetworkError(
          "Google request timed out. Check the network connection and retry.",
        );
      }
      void error;
      throw new GoogleNetworkError(
        "Could not reach Google. Check the network connection and retry.",
      );
    }
  }
}

async function safeText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

function parseTokenResponse(payload: unknown): OAuthTokenResponse {
  if (!payload || typeof payload !== "object") {
    throw new GoogleNetworkError("Google returned an unexpected token response.");
  }
  const record = payload as Record<string, unknown>;
  const accessToken = typeof record.access_token === "string" ? record.access_token : "";
  if (!accessToken) {
    throw new GoogleNetworkError("Google token response did not include an access token.");
  }
  const expiresInRaw = record.expires_in;
  const expiresInSec =
    typeof expiresInRaw === "number" && Number.isFinite(expiresInRaw) && expiresInRaw > 0
      ? Math.floor(expiresInRaw)
      : typeof expiresInRaw === "string" && Number(expiresInRaw) > 0
        ? Math.floor(Number(expiresInRaw))
        : 3600;
  const refreshToken =
    typeof record.refresh_token === "string" && record.refresh_token.length > 0
      ? record.refresh_token
      : null;
  const scopeText = typeof record.scope === "string" ? record.scope : "";
  const scopes = scopeText
    .split(/\s+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return {
    accessToken,
    expiresInSec,
    refreshToken,
    scopes,
    tokenType: typeof record.token_type === "string" ? record.token_type : "Bearer",
  };
}
