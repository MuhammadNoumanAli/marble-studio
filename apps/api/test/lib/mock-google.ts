import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

/**
 * Deterministic in-process mock of the Google OAuth 2.0 and YouTube Data API v3
 * endpoints used by Phase 10. It is only imported by tests and the Playwright
 * mock server script; production uses the real Google endpoints.
 */
export interface MockGoogleChannel {
  channelId: string;
  channelTitle: string;
  avatarUrl: string | null;
}

export interface MockGoogleConfig {
  clientId: string;
  clientSecret: string;
  channel: MockGoogleChannel | null;
  expiresInSec: number;
  omitRefreshToken: boolean;
  force401Once: boolean;
  invalidGrant: boolean;
  quotaExceeded: boolean;
  failChunkOnce: "status500" | "dropAfterStore" | "dropBeforeStore" | null;
  /** Zero-based index of the stored chunk that failChunkOnce applies to; null = any. */
  failChunkOnceAt: number | null;
  /** Respond 308 without Range and without storing bytes for one chunk request. */
  returnNoRangeOnce: boolean;
  /** Respond 308 with a malformed Range header once without storing bytes. */
  malformedRangeOnce: boolean;
  /** Respond 429 rateLimitExceeded once for a chunk PUT without storing bytes. */
  rateLimitOnce: boolean;
  /** Delete the upload session once it has stored this many chunks. */
  expireSessionAfterChunks: number | null;
  /** Fail the next resumable session init with a retryable error. */
  initFailureOnce: "rateLimit" | "server" | null;
  /** Return an invalid resumable session Location header once. */
  invalidSessionLocationOnce: boolean;
  uploadDelayMs: number;
  /** Delay after storing/completing a chunk before the response is written. */
  completeResponseDelayMs: number;
  /** Delay after creating a resumable session before returning its Location. */
  initResponseDelayMs: number;
  /** Delay after storing a non-final chunk before returning 308. */
  chunkResponseDelayMs: number;
  /** Zero-based stored-chunk index that chunkResponseDelayMs applies to; null = any. */
  chunkResponseDelayAt: number | null;
  /** Delay after storing a thumbnail before responding. */
  thumbnailResponseDelayMs: number;
  /** Delay after inserting a playlist item before responding. */
  playlistResponseDelayMs: number;
  /** Delay after validating a refresh token before returning new tokens. */
  refreshDelayMs: number;
  /** Echo the resumable session URL in a non-retryable error once. */
  echoSessionUrlOnce: "chunk" | "status" | null;
  /** Fault the next resumable upload status query once without mutating the session. */
  statusQueryFailureOnce: "server" | "notFound" | "malformedRange" | "completionNoId" | null;
  thumbnailFailure: "quota" | "serverOnce" | "forbidden" | null;
  playlistFailure: "notFoundOnce" | "quota" | null;
  revokeFailure: boolean;
  rotateRefreshToken: boolean;
  videoIdPrefix: string;
}

export interface MockGoogleState {
  authRequests: Array<{
    state: string;
    codeChallenge: string;
    codeChallengeMethod: string;
    scope: string;
    redirectUri: string;
    clientId: string;
    accessType: string;
    prompt: string;
  }>;
  tokenRequests: Array<{ grantType: string; pkceVerified: boolean; clientId: string }>;
  refreshRequests: Array<{ refreshToken: string; clientId: string }>;
  revokeRequests: string[];
  channelRequests: number;
  resumableInits: Array<{
    uploadId: string;
    metadata: Record<string, unknown>;
    totalBytes: number;
    contentType: string;
  }>;
  uploadChunks: Array<{
    uploadId: string;
    start: number;
    end: number;
    totalBytes: number;
    bytes: number;
  }>;
  uploads: Array<{
    uploadId: string;
    videoId: string;
    metadata: Record<string, unknown>;
    totalBytes: number;
    checksum: string;
    contentType: string;
  }>;
  statusQueries: number;
  thumbnails: Array<{
    videoId: string;
    contentType: string;
    bytes: number;
    checksum: string;
  }>;
  playlistItems: Array<{ playlistId: string; videoId: string; kind: string }>;
  playlistListQueries: number;
  issuedAccessTokens: string[];
  issuedRefreshTokens: string[];
}

export interface MockGoogleServer {
  port: number;
  baseUrl: string;
  urls: {
    auth: string;
    token: string;
    revoke: string;
    api: string;
    upload: string;
  };
  config: MockGoogleConfig;
  state: MockGoogleState;
  reset(): void;
  revokeAllTokens(): void;
  expireAllSessions(): void;
  close(): Promise<void>;
}

interface PendingCode {
  codeChallenge: string;
  redirectUri: string;
  scope: string;
  clientId: string;
  used: boolean;
  expiresAt: number;
}

interface UploadSession {
  id: string;
  metadata: Record<string, unknown>;
  totalBytes: number;
  contentType: string;
  data: Buffer;
  received: number;
  storedChunks: number;
  completed: boolean;
  videoId: string | null;
}

const MAX_BODY_BYTES = 128 * 1024 * 1024;

export function defaultMockGoogleConfig(): MockGoogleConfig {
  return {
    clientId: "test-google-client-id",
    clientSecret: "test-google-client-secret",
    channel: {
      channelId: "UCmockChannel123",
      channelTitle: "Marble Arena Test Channel",
      avatarUrl: "https://example.invalid/avatar.png",
    },
    expiresInSec: 3600,
    omitRefreshToken: false,
    force401Once: false,
    invalidGrant: false,
    quotaExceeded: false,
    failChunkOnce: null,
    failChunkOnceAt: null,
    returnNoRangeOnce: false,
    malformedRangeOnce: false,
    rateLimitOnce: false,
    expireSessionAfterChunks: null,
    initFailureOnce: null,
    invalidSessionLocationOnce: false,
    uploadDelayMs: 0,
    completeResponseDelayMs: 0,
    initResponseDelayMs: 0,
    chunkResponseDelayMs: 0,
    chunkResponseDelayAt: null,
    thumbnailResponseDelayMs: 0,
    playlistResponseDelayMs: 0,
    refreshDelayMs: 0,
    echoSessionUrlOnce: null,
    statusQueryFailureOnce: null,
    thumbnailFailure: null,
    playlistFailure: null,
    revokeFailure: false,
    rotateRefreshToken: false,
    videoIdPrefix: "mockVideo",
  };
}

function emptyState(): MockGoogleState {
  return {
    authRequests: [],
    tokenRequests: [],
    refreshRequests: [],
    revokeRequests: [],
    channelRequests: 0,
    resumableInits: [],
    uploadChunks: [],
    uploads: [],
    statusQueries: 0,
    thumbnails: [],
    playlistItems: [],
    playlistListQueries: 0,
    issuedAccessTokens: [],
    issuedRefreshTokens: [],
  };
}

function sha256Base64Url(value: string): string {
  return createHash("sha256").update(value).digest("base64url");
}

function sha256Hex(value: Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.destroyed) {
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=UTF-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendEmpty(
  res: ServerResponse,
  status: number,
  headers: Record<string, string> = {},
): void {
  if (res.destroyed) {
    return;
  }
  res.writeHead(status, headers);
  res.end();
}

function googleErrorPayload(code: number, message: string, reason?: string): unknown {
  return {
    error: {
      code,
      message,
      errors: reason ? [{ reason, message }] : [],
    },
  };
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("Mock Google request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
    req.on("aborted", () => reject(new Error("Mock Google request aborted")));
  });
}

async function readText(req: IncomingMessage): Promise<string> {
  return (await readBody(req)).toString("utf8");
}

export async function startMockGoogle(options?: {
  port?: number;
  host?: string;
  config?: Partial<MockGoogleConfig>;
}): Promise<MockGoogleServer> {
  const host = options?.host ?? "127.0.0.1";
  const config: MockGoogleConfig = {
    ...defaultMockGoogleConfig(),
    ...(options?.config ?? {}),
  };
  let state = emptyState();
  const codes = new Map<string, PendingCode>();
  const accessTokens = new Map<string, { expiresAt: number; refreshToken: string | null }>();
  const refreshTokens = new Map<string, { revoked: boolean }>();
  const sessions = new Map<string, UploadSession>();
  const uploadedVideoIds = new Set<string>();
  let codeSeq = 0;
  let tokenSeq = 0;
  let sessionSeq = 0;
  let videoSeq = 0;

  function reset(): void {
    state = emptyState();
    codes.clear();
    accessTokens.clear();
    refreshTokens.clear();
    sessions.clear();
    uploadedVideoIds.clear();
    // Restore one-shot failure flags but keep endpoint credentials and channel.
    config.force401Once = false;
    config.invalidGrant = false;
    config.quotaExceeded = false;
    config.failChunkOnce = null;
    config.failChunkOnceAt = null;
    config.returnNoRangeOnce = false;
    config.malformedRangeOnce = false;
    config.rateLimitOnce = false;
    config.expireSessionAfterChunks = null;
    config.initFailureOnce = null;
    config.invalidSessionLocationOnce = false;
    config.uploadDelayMs = 0;
    config.completeResponseDelayMs = 0;
    config.initResponseDelayMs = 0;
    config.chunkResponseDelayMs = 0;
    config.chunkResponseDelayAt = null;
    config.thumbnailResponseDelayMs = 0;
    config.playlistResponseDelayMs = 0;
    config.refreshDelayMs = 0;
    config.echoSessionUrlOnce = null;
    config.statusQueryFailureOnce = null;
    config.thumbnailFailure = null;
    config.playlistFailure = null;
    config.revokeFailure = false;
    config.omitRefreshToken = false;
    config.rotateRefreshToken = false;
    config.expiresInSec = 3600;
  }

  function revokeAllTokens(): void {
    accessTokens.clear();
    for (const key of refreshTokens.keys()) {
      refreshTokens.set(key, { revoked: true });
    }
  }

  function expireAllSessions(): void {
    sessions.clear();
  }

  function authorize(req: IncomingMessage, res: ServerResponse, url: URL): void {
    const query = url.searchParams;
    const clientId = query.get("client_id") ?? "";
    const redirectUri = query.get("redirect_uri") ?? "";
    const stateValue = query.get("state") ?? "";
    const codeChallenge = query.get("code_challenge") ?? "";
    const codeChallengeMethod = query.get("code_challenge_method") ?? "";
    const scope = query.get("scope") ?? "";
    state.authRequests.push({
      state: stateValue,
      codeChallenge,
      codeChallengeMethod,
      scope,
      redirectUri,
      clientId,
      accessType: query.get("access_type") ?? "",
      prompt: query.get("prompt") ?? "",
    });
    if (
      clientId !== config.clientId ||
      !redirectUri ||
      query.get("response_type") !== "code" ||
      !stateValue ||
      !codeChallenge ||
      codeChallengeMethod !== "S256"
    ) {
      sendJson(res, 400, {
        error: "invalid_request",
        error_description: "Malformed authorization request",
      });
      return;
    }
    const code = `mock-code-${++codeSeq}-${randomBytes(6).toString("hex")}`;
    codes.set(code, {
      codeChallenge,
      redirectUri,
      scope,
      clientId,
      used: false,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
    const target = new URL(redirectUri);
    target.searchParams.set("code", code);
    target.searchParams.set("state", stateValue);
    res.writeHead(302, { Location: target.toString() });
    res.end();
  }

  async function tokenEndpoint(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const bodyText = await readText(req);
    const contentType = String(req.headers["content-type"] ?? "");
    let params: URLSearchParams;
    if (contentType.includes("application/json")) {
      const parsed = JSON.parse(bodyText || "{}") as Record<string, unknown>;
      params = new URLSearchParams();
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === "string") {
          params.set(key, value);
        }
      }
    } else {
      params = new URLSearchParams(bodyText);
    }
    const clientId = params.get("client_id") ?? "";
    const clientSecret = params.get("client_secret") ?? "";
    if (clientId !== config.clientId || clientSecret !== config.clientSecret) {
      sendJson(res, 401, {
        error: "invalid_client",
        error_description: "Invalid client credentials",
      });
      return;
    }
    const grantType = params.get("grant_type") ?? "";
    function issueTokens(input: { scope: string; includeRefresh: boolean }): {
      access_token: string;
      expires_in: number;
      token_type: string;
      scope?: string;
      refresh_token?: string;
    } {
      const seq = ++tokenSeq;
      const accessToken = `mock-access-token-${seq}-${randomBytes(6).toString("hex")}`;
      const refreshToken = `mock-refresh-token-${seq}-${randomBytes(6).toString("hex")}`;
      state.issuedAccessTokens.push(accessToken);
      accessTokens.set(accessToken, {
        expiresAt: Date.now() + config.expiresInSec * 1000,
        refreshToken: input.includeRefresh ? refreshToken : null,
      });
      const payload: {
        access_token: string;
        expires_in: number;
        token_type: string;
        scope?: string;
        refresh_token?: string;
      } = {
        access_token: accessToken,
        expires_in: config.expiresInSec,
        token_type: "Bearer",
        scope: input.scope,
      };
      if (input.includeRefresh) {
        refreshTokens.set(refreshToken, { revoked: false });
        state.issuedRefreshTokens.push(refreshToken);
        payload.refresh_token = refreshToken;
      }
      return payload;
    }

    if (grantType === "authorization_code") {
      const code = params.get("code") ?? "";
      const redirectUri = params.get("redirect_uri") ?? "";
      const codeVerifier = params.get("code_verifier") ?? "";
      const pending = codes.get(code);
      const pkceVerified =
        Boolean(pending) &&
        !pending!.used &&
        pending!.expiresAt > Date.now() &&
        pending!.clientId === clientId &&
        pending!.redirectUri === redirectUri &&
        codeVerifier.length > 0 &&
        sha256Base64Url(codeVerifier) === pending!.codeChallenge;
      if (!pkceVerified || !pending) {
        sendJson(res, 400, {
          error: "invalid_grant",
          error_description: "Invalid authorization code or PKCE verifier",
        });
        return;
      }
      if (config.invalidGrant) {
        sendJson(res, 400, {
          error: "invalid_grant",
          error_description: "Token has been revoked.",
        });
        return;
      }
      pending.used = true;
      state.tokenRequests.push({ grantType, pkceVerified: true, clientId });
      sendJson(
        res,
        200,
        issueTokens({
          scope: pending.scope,
          includeRefresh: !config.omitRefreshToken,
        }),
      );
      return;
    }

    if (grantType === "refresh_token") {
      const refreshToken = params.get("refresh_token") ?? "";
      const stored = refreshTokens.get(refreshToken);
      state.refreshRequests.push({ refreshToken, clientId });
      if (!stored || stored.revoked || config.invalidGrant) {
        sendJson(res, 400, {
          error: "invalid_grant",
          error_description: "Token has been expired or revoked.",
        });
        return;
      }
      if (config.rotateRefreshToken) {
        stored.revoked = true;
      }
      if (config.refreshDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, config.refreshDelayMs));
        if (res.destroyed || req.socket.destroyed) {
          return;
        }
      }
      const payload = issueTokens({
        scope:
          "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube",
        includeRefresh: config.rotateRefreshToken,
      });
      sendJson(res, 200, payload);
      return;
    }

    sendJson(res, 400, {
      error: "unsupported_grant_type",
      error_description: "Unsupported grant type",
    });
  }

  async function revokeEndpoint(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    const bodyText = await readText(req);
    const params = new URLSearchParams(bodyText);
    const token = params.get("token") ?? url.searchParams.get("token") ?? "";
    state.revokeRequests.push(token);
    if (config.revokeFailure) {
      sendJson(res, 500, googleErrorPayload(500, "Revocation temporarily unavailable"));
      return;
    }
    if (!token) {
      sendJson(res, 400, { error: "invalid_request", error_description: "Missing token" });
      return;
    }
    accessTokens.delete(token);
    const refresh = refreshTokens.get(token);
    if (refresh) {
      refresh.revoked = true;
    }
    sendJson(res, 200, {});
  }

  function checkAuth(req: IncomingMessage, res: ServerResponse): string | null {
    const header = String(req.headers.authorization ?? "");
    const match = /^Bearer\s+(.+)$/i.exec(header);
    const token = match?.[1]?.trim() ?? "";
    if (config.force401Once) {
      config.force401Once = false;
      sendJson(res, 401, googleErrorPayload(401, "Invalid Credentials", "authError"));
      return null;
    }
    const record = token ? accessTokens.get(token) : undefined;
    if (!token || !record || record.expiresAt <= Date.now()) {
      sendJson(res, 401, googleErrorPayload(401, "Invalid Credentials", "authError"));
      return null;
    }
    return token;
  }

  function sendQuotaExceeded(res: ServerResponse): void {
    sendJson(
      res,
      403,
      googleErrorPayload(
        403,
        "The request cannot be completed because you have exceeded your quota.",
        "quotaExceeded",
      ),
    );
  }

  async function channelsEndpoint(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    if (!checkAuth(req, res)) {
      return;
    }
    state.channelRequests += 1;
    if (url.searchParams.get("mine") !== "true") {
      sendJson(res, 400, googleErrorPayload(400, "mine=true is required", "invalidParameter"));
      return;
    }
    if (!config.channel) {
      sendJson(res, 200, { items: [] });
      return;
    }
    sendJson(res, 200, {
      items: [
        {
          id: config.channel.channelId,
          snippet: {
            title: config.channel.channelTitle,
            thumbnails: config.channel.avatarUrl ? { high: { url: config.channel.avatarUrl } } : {},
          },
        },
      ],
    });
  }

  async function videosUploadEndpoint(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    if (req.method === "POST") {
      if (!checkAuth(req, res)) {
        return;
      }
      if (url.searchParams.get("uploadType") !== "resumable") {
        sendJson(
          res,
          400,
          googleErrorPayload(400, "Only resumable uploads are supported", "invalidParameter"),
        );
        return;
      }
      if (config.quotaExceeded) {
        sendQuotaExceeded(res);
        return;
      }
      if (config.initFailureOnce === "rateLimit") {
        config.initFailureOnce = null;
        sendJson(res, 429, googleErrorPayload(429, "Rate limit exceeded", "rateLimitExceeded"));
        return;
      }
      if (config.initFailureOnce === "server") {
        config.initFailureOnce = null;
        sendJson(res, 503, googleErrorPayload(503, "Backend unavailable", "backendError"));
        return;
      }
      const bodyText = await readText(req);
      let metadata: Record<string, unknown> = {};
      try {
        metadata = JSON.parse(bodyText || "{}") as Record<string, unknown>;
      } catch {
        sendJson(res, 400, googleErrorPayload(400, "Invalid metadata JSON", "invalid"));
        return;
      }
      const totalBytes = Number(req.headers["x-upload-content-length"] ?? "0");
      const contentType = String(req.headers["x-upload-content-type"] ?? "");
      if (!Number.isInteger(totalBytes) || totalBytes <= 0 || !contentType) {
        sendJson(
          res,
          400,
          googleErrorPayload(
            400,
            "X-Upload-Content-Length and X-Upload-Content-Type are required",
            "invalid",
          ),
        );
        return;
      }
      const uploadId = `mock-upload-${++sessionSeq}`;
      sessions.set(uploadId, {
        id: uploadId,
        metadata,
        totalBytes,
        contentType,
        data: Buffer.alloc(0),
        received: 0,
        storedChunks: 0,
        completed: false,
        videoId: null,
      });
      state.resumableInits.push({ uploadId, metadata, totalBytes, contentType });
      let location = `${baseUrl}/upload/youtube/v3/videos?uploadType=resumable&uploadId=${encodeURIComponent(uploadId)}`;
      if (config.invalidSessionLocationOnce) {
        config.invalidSessionLocationOnce = false;
        location = "http://[invalid-session";
      }
      if (config.initResponseDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, config.initResponseDelayMs));
        if (res.destroyed || req.socket.destroyed) {
          return;
        }
      }
      sendEmpty(res, 200, { Location: location, "Content-Length": "0" });
      return;
    }

    if (req.method === "PUT") {
      if (!checkAuth(req, res)) {
        return;
      }
      const uploadId = url.searchParams.get("uploadId") ?? "";
      const session = sessions.get(uploadId);
      if (!session) {
        sendJson(res, 404, googleErrorPayload(404, "Upload session not found", "notFound"));
        return;
      }
      const contentRange = String(req.headers["content-range"] ?? "");
      const body = await readBody(req);
      if (config.uploadDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, config.uploadDelayMs));
      }
      // IncomingMessage auto-destroys after its body ends, so only check the
      // response and underlying socket for a client disconnect during delay.
      if (res.destroyed || req.socket.destroyed) {
        return;
      }
      if (config.quotaExceeded) {
        sendQuotaExceeded(res);
        return;
      }
      const statusMatch = /^bytes \*\/(\d+)$/.exec(contentRange);
      if (statusMatch) {
        state.statusQueries += 1;
        if (config.echoSessionUrlOnce === "status") {
          config.echoSessionUrlOnce = null;
          sendJson(
            res,
            403,
            googleErrorPayload(
              403,
              `Upload session rejected: ${baseUrl}/upload/youtube/v3/videos?uploadType=resumable&uploadId=${encodeURIComponent(uploadId)}`,
              "forbidden",
            ),
          );
          return;
        }
        if (config.statusQueryFailureOnce) {
          const failure = config.statusQueryFailureOnce;
          config.statusQueryFailureOnce = null;
          if (failure === "server") {
            sendJson(res, 503, googleErrorPayload(503, "Backend unavailable", "backendError"));
            return;
          }
          if (failure === "notFound") {
            sendJson(res, 404, googleErrorPayload(404, "Upload session not found", "notFound"));
            return;
          }
          if (failure === "malformedRange") {
            sendEmpty(res, 308, { Range: "bytes=invalid" });
            return;
          }
          sendJson(res, 200, {});
          return;
        }
        if (session.completed && session.videoId) {
          sendJson(res, 200, { id: session.videoId, snippet: session.metadata.snippet ?? {} });
          return;
        }
        if (session.received > 0) {
          sendEmpty(res, 308, { Range: `bytes=0-${session.received - 1}` });
        } else {
          sendEmpty(res, 308);
        }
        return;
      }
      const rangeMatch = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange);
      if (!rangeMatch) {
        sendJson(res, 400, googleErrorPayload(400, "Invalid Content-Range", "invalid"));
        return;
      }
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      const total = Number(rangeMatch[3]);
      if (
        total !== session.totalBytes ||
        end < start ||
        end - start + 1 !== body.length ||
        start > session.received
      ) {
        sendJson(
          res,
          400,
          googleErrorPayload(400, "Content-Range does not match the upload session", "invalid"),
        );
        return;
      }
      if (session.completed && session.videoId) {
        sendJson(res, 200, { id: session.videoId, snippet: session.metadata.snippet ?? {} });
        return;
      }
      if (start < session.received) {
        // Duplicate retransmission: report the current offset instead of appending.
        sendEmpty(res, 308, { Range: `bytes=0-${session.received - 1}` });
        return;
      }
      if (config.echoSessionUrlOnce === "chunk") {
        config.echoSessionUrlOnce = null;
        sendJson(
          res,
          403,
          googleErrorPayload(
            403,
            `Upload session rejected: ${baseUrl}/upload/youtube/v3/videos?uploadType=resumable&uploadId=${encodeURIComponent(uploadId)}`,
            "forbidden",
          ),
        );
        return;
      }
      if (config.returnNoRangeOnce) {
        // Simulate a 308 where zero bytes of the request were committed and
        // Google omitted the Range header.
        config.returnNoRangeOnce = false;
        sendEmpty(res, 308);
        return;
      }
      if (config.malformedRangeOnce) {
        config.malformedRangeOnce = false;
        sendEmpty(res, 308, { Range: "bytes=not-a-range" });
        return;
      }
      if (config.rateLimitOnce) {
        config.rateLimitOnce = false;
        sendJson(res, 429, googleErrorPayload(429, "Rate limit exceeded", "rateLimitExceeded"));
        return;
      }
      const shouldFailChunk =
        config.failChunkOnce !== null &&
        (config.failChunkOnceAt === null || session.storedChunks === config.failChunkOnceAt);
      if (shouldFailChunk && config.failChunkOnce === "dropBeforeStore") {
        config.failChunkOnce = null;
        config.failChunkOnceAt = null;
        req.socket.destroy();
        return;
      }
      session.data = Buffer.concat([session.data, body]);
      session.received += body.length;
      session.storedChunks += 1;
      state.uploadChunks.push({
        uploadId,
        start,
        end,
        totalBytes: total,
        bytes: body.length,
      });
      if (shouldFailChunk && config.failChunkOnce === "status500") {
        config.failChunkOnce = null;
        config.failChunkOnceAt = null;
        sendJson(res, 500, googleErrorPayload(500, "Backend Error", "backendError"));
        return;
      }
      if (shouldFailChunk && config.failChunkOnce === "dropAfterStore") {
        config.failChunkOnce = null;
        config.failChunkOnceAt = null;
        req.socket.destroy();
        return;
      }
      if (
        session.received < session.totalBytes &&
        config.expireSessionAfterChunks !== null &&
        session.storedChunks >= config.expireSessionAfterChunks
      ) {
        config.expireSessionAfterChunks = null;
        sessions.delete(uploadId);
      }
      if (session.received >= session.totalBytes) {
        session.completed = true;
        const videoId = `${config.videoIdPrefix}-${++videoSeq}`;
        session.videoId = videoId;
        uploadedVideoIds.add(videoId);
        state.uploads.push({
          uploadId,
          videoId,
          metadata: session.metadata,
          totalBytes: session.totalBytes,
          checksum: sha256Hex(session.data),
          contentType: session.contentType,
        });
        if (config.completeResponseDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, config.completeResponseDelayMs));
          if (res.destroyed || req.socket.destroyed) {
            return;
          }
        }
        sendJson(res, 200, {
          id: videoId,
          snippet: session.metadata.snippet ?? {},
          status: session.metadata.status ?? {},
        });
        return;
      }
      const chunkIndex = session.storedChunks - 1;
      if (
        config.chunkResponseDelayMs > 0 &&
        (config.chunkResponseDelayAt === null || config.chunkResponseDelayAt === chunkIndex)
      ) {
        await new Promise((resolve) => setTimeout(resolve, config.chunkResponseDelayMs));
        if (res.destroyed || req.socket.destroyed) {
          return;
        }
      }
      sendEmpty(res, 308, { Range: `bytes=0-${session.received - 1}` });
      return;
    }

    sendJson(res, 405, googleErrorPayload(405, "Method not allowed"));
  }

  async function thumbnailsEndpoint(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    if (req.method !== "POST") {
      sendJson(res, 405, googleErrorPayload(405, "Method not allowed"));
      return;
    }
    if (!checkAuth(req, res)) {
      return;
    }
    if (config.quotaExceeded || config.thumbnailFailure === "quota") {
      sendQuotaExceeded(res);
      return;
    }
    const videoId = url.searchParams.get("videoId") ?? "";
    if (!uploadedVideoIds.has(videoId)) {
      sendJson(res, 404, googleErrorPayload(404, "Video not found", "videoNotFound"));
      return;
    }
    const body = await readBody(req);
    if (config.thumbnailFailure === "serverOnce") {
      config.thumbnailFailure = null;
      sendJson(res, 500, googleErrorPayload(500, "Backend Error", "backendError"));
      return;
    }
    if (config.thumbnailFailure === "forbidden") {
      sendJson(res, 403, googleErrorPayload(403, "Forbidden", "forbidden"));
      return;
    }
    state.thumbnails.push({
      videoId,
      contentType: String(req.headers["content-type"] ?? ""),
      bytes: body.length,
      checksum: sha256Hex(body),
    });
    if (config.thumbnailResponseDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, config.thumbnailResponseDelayMs));
      if (res.destroyed || req.socket.destroyed) {
        return;
      }
    }
    sendJson(res, 200, {
      items: [
        {
          default: { url: `https://example.invalid/thumb/${videoId}/default.jpg` },
          maxres: { url: `https://example.invalid/thumb/${videoId}/maxres.jpg` },
        },
      ],
    });
  }

  async function playlistItemsEndpoint(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    if (req.method !== "POST" && req.method !== "GET") {
      sendJson(res, 405, googleErrorPayload(405, "Method not allowed"));
      return;
    }
    if (!checkAuth(req, res)) {
      return;
    }
    if (config.quotaExceeded || config.playlistFailure === "quota") {
      sendQuotaExceeded(res);
      return;
    }
    if (req.method === "GET") {
      const part = url.searchParams.get("part");
      const playlistId = url.searchParams.get("playlistId");
      const videoId = url.searchParams.get("videoId");
      if (part !== "snippet" || !playlistId || !videoId) {
        sendJson(res, 400, googleErrorPayload(400, "Invalid playlist list query", "invalid"));
        return;
      }
      const matches = state.playlistItems
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => item.playlistId === playlistId && item.videoId === videoId);
      state.playlistListQueries = (state.playlistListQueries ?? 0) + 1;
      sendJson(res, 200, {
        items: matches.map(({ item, index }) => ({
          id: `mock-playlist-item-${index + 1}`,
          snippet: {
            playlistId: item.playlistId,
            resourceId: { kind: item.kind, videoId: item.videoId },
          },
        })),
      });
      return;
    }
    const bodyText = await readText(req);
    let payload: {
      snippet?: {
        playlistId?: unknown;
        resourceId?: { kind?: unknown; videoId?: unknown };
      };
    } = {};
    try {
      payload = JSON.parse(bodyText || "{}") as typeof payload;
    } catch {
      sendJson(res, 400, googleErrorPayload(400, "Invalid JSON", "invalid"));
      return;
    }
    const playlistId = payload.snippet?.playlistId;
    const videoId = payload.snippet?.resourceId?.videoId;
    const kind = payload.snippet?.resourceId?.kind;
    if (
      typeof playlistId !== "string" ||
      typeof videoId !== "string" ||
      typeof kind !== "string" ||
      !uploadedVideoIds.has(videoId)
    ) {
      sendJson(res, 404, googleErrorPayload(404, "Playlist or video not found", "notFound"));
      return;
    }
    if (config.playlistFailure === "notFoundOnce") {
      config.playlistFailure = null;
      sendJson(res, 404, googleErrorPayload(404, "Playlist not found", "playlistNotFound"));
      return;
    }
    state.playlistItems.push({ playlistId, videoId, kind });
    if (config.playlistResponseDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, config.playlistResponseDelayMs));
      if (res.destroyed || req.socket.destroyed) {
        return;
      }
    }
    sendJson(res, 200, {
      id: `mock-playlist-item-${state.playlistItems.length}`,
      snippet: {
        playlistId,
        resourceId: { kind, videoId },
      },
    });
  }

  const server: Server = createServer((req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      if (!res.destroyed) {
        const message = error instanceof Error ? error.message : "Mock Google failure";
        sendJson(res, 500, googleErrorPayload(500, message));
      }
    });
  });

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.on("error", () => undefined);
    const url = new URL(req.url ?? "/", `http://${host}`);
    const pathname = url.pathname;

    if (pathname === "/health" && req.method === "GET") {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (pathname === "/mock/state" && req.method === "GET") {
      // Never expose issued token strings over HTTP; tests inspect state in-process.
      sendJson(res, 200, {
        ...state,
        issuedAccessTokens: state.issuedAccessTokens.map(() => "[redacted]"),
        issuedRefreshTokens: state.issuedRefreshTokens.map(() => "[redacted]"),
        tokenCounts: {
          access: state.issuedAccessTokens.length,
          refresh: state.issuedRefreshTokens.length,
        },
      });
      return;
    }
    if (pathname === "/mock/reset" && req.method === "POST") {
      reset();
      sendJson(res, 200, { ok: true });
      return;
    }
    if (pathname === "/mock/config" && req.method === "POST") {
      const text = await readText(req);
      try {
        const patch = JSON.parse(text || "{}") as Partial<MockGoogleConfig>;
        Object.assign(config, patch);
      } catch {
        sendJson(res, 400, { error: "invalid_json" });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }
    if (pathname === "/o/oauth2/auth" && req.method === "GET") {
      authorize(req, res, url);
      return;
    }
    if (pathname === "/token" && req.method === "POST") {
      await tokenEndpoint(req, res);
      return;
    }
    if (pathname === "/revoke" && req.method === "POST") {
      await revokeEndpoint(req, res, url);
      return;
    }
    if (pathname === "/youtube/v3/channels" && req.method === "GET") {
      await channelsEndpoint(req, res, url);
      return;
    }
    if (pathname === "/upload/youtube/v3/videos") {
      await videosUploadEndpoint(req, res, url);
      return;
    }
    if (pathname === "/upload/youtube/v3/thumbnails/set") {
      await thumbnailsEndpoint(req, res, url);
      return;
    }
    if (pathname === "/youtube/v3/playlistItems") {
      await playlistItemsEndpoint(req, res, url);
      return;
    }
    sendJson(
      res,
      404,
      googleErrorPayload(404, `Unknown mock Google endpoint ${req.method} ${pathname}`),
    );
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options?.port ?? 0, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Mock Google server did not bind to a TCP port");
  }
  const port = address.port;
  const baseUrl = `http://${host}:${port}`;

  return {
    port,
    baseUrl,
    urls: {
      auth: `${baseUrl}/o/oauth2/auth`,
      token: `${baseUrl}/token`,
      revoke: `${baseUrl}/revoke`,
      api: `${baseUrl}/youtube/v3`,
      upload: `${baseUrl}/upload/youtube/v3`,
    },
    config,
    get state() {
      return state;
    },
    reset,
    revokeAllTokens,
    expireAllSessions,
    async close(): Promise<void> {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
