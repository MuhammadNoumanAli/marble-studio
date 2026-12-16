import { spawn, execSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../src/generated/prisma/client.js";
import {
  COUNTRIES,
  THUMBNAIL_HEIGHT,
  THUMBNAIL_WIDTH,
  createTrackSegment,
  type TrackSegment,
} from "@marble-studio/shared-types";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMockGoogle, type MockGoogleServer } from "./lib/mock-google.js";
import { decryptToken, parseTokenEncryptionKey } from "../src/modules/youtube/token-crypto.js";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(testDirectory, "..");
const port = 4900 + Math.floor(Math.random() * 90);
const baseUrl = `http://127.0.0.1:${port}`;
const workerToken = "test-worker-token-youtube-phase10-9a4c";
const encryptionKeyRaw = Buffer.alloc(32, 0x5a).toString("base64");
const encryptionKey = parseTokenEncryptionKey(encryptionKeyRaw);
const CHUNK_BYTES = 262_144;

let tempDir: string;
let storageRoot: string;
let databaseFsPath: string;
let server: ChildProcess;
let apiEnv: NodeJS.ProcessEnv;
let serverLog = "";
let mockGoogle: MockGoogleServer;
let dbClient: PrismaClient;
let fixtureCounter = 0;

interface YoutubeUploadRecord {
  id: string;
  accountId: string;
  status: string;
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  playlistId: string | null;
  privacyStatus: string;
  publishAt: string | null;
  progress: number;
  youtubeVideoId: string | null;
  youtubeUrl: string | null;
  errorMessage: string | null;
  approvedAt: string | null;
  uploadedAt: string | null;
  thumbnailId: string | null;
  account: { id: string; channelId: string; channelTitle: string; status: string };
  videoExport: { id: string; bytes: number; checksum: string } | null;
}

interface YoutubeAccountRecord {
  id: string;
  channelId: string;
  channelTitle: string;
  avatarUrl: string | null;
  status: string;
  scopes: string[];
  tokenExpiresAt: string;
  channelUrl: string;
}

function run(command: string, env: NodeJS.ProcessEnv): void {
  execSync(command, { cwd: apiRoot, env, stdio: "pipe" });
}

async function waitForHealth(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) {
        return;
      }
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`API did not become healthy within ${timeoutMs} ms.\n${serverLog}`);
}

async function startApiServer(): Promise<void> {
  server = spawn(process.execPath, ["dist/main.js"], {
    cwd: apiRoot,
    env: apiEnv,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  server.stdout?.on("data", (chunk: Buffer) => {
    serverLog += chunk.toString();
  });
  server.stderr?.on("data", (chunk: Buffer) => {
    serverLog += chunk.toString();
  });
  await waitForHealth(90_000);
}

async function stopApiServer(): Promise<void> {
  if (!server || server.exitCode !== null) {
    return;
  }
  server.kill();
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      server.kill("SIGKILL");
      resolve();
    }, 3_000);
    server.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCondition(
  predicate: () => boolean,
  label: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await sleep(20);
  }
  throw new Error(`Condition "${label}" was not met within ${timeoutMs} ms`);
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function makeVideoBytes(size = 600_000): Buffer {
  const bytes = Buffer.alloc(size);
  for (let index = 0; index < size; index += 1) {
    bytes[index] = (index * 31 + 7) % 251;
  }
  return bytes;
}

function pngFixture(width: number, height: number, marker: number, extraBytes = 0): Buffer {
  const bytes = Buffer.alloc(36 + extraBytes);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint32(8, 13, false);
  bytes.write("IHDR", 12, "ascii");
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  bytes[24] = 8;
  bytes[25] = 2;
  bytes[35] = marker;
  for (let index = 36; index < bytes.length; index += 1) {
    bytes[index] = (index * 13 + marker) % 251;
  }
  return bytes;
}

async function readAccountRows(): Promise<
  Array<{
    id: string;
    status: string;
    accessTokenEnc: string;
    refreshTokenEnc: string;
    tokenExpiresAt: Date | null;
  }>
> {
  const rows = await dbClient.youTubeAccount.findMany({
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      status: true,
      accessTokenEnc: true,
      refreshTokenEnc: true,
      tokenExpiresAt: true,
    },
  });
  return rows;
}

async function readUploadRows(): Promise<
  Array<{
    id: string;
    status: string;
    thumbnailId: string | null;
    approvedAt: Date | null;
    youtubeVideoId: string | null;
  }>
> {
  const rows = await dbClient.youTubeUpload.findMany({
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      status: true,
      thumbnailId: true,
      approvedAt: true,
      youtubeVideoId: true,
    },
  });
  return rows;
}

function assertNoIssuedTokens(text: string, label: string): void {
  for (const token of [
    ...mockGoogle.state.issuedAccessTokens,
    ...mockGoogle.state.issuedRefreshTokens,
  ]) {
    expect(text, `${label} leaked a Google token`).not.toContain(token);
  }
  expect(text, `${label} leaked a token ciphertext marker`).not.toContain("accessTokenEnc");
  expect(text, `${label} leaked a token ciphertext marker`).not.toContain("refreshTokenEnc");
}

async function authorizeAndCallback(): Promise<string> {
  const connect = await request(baseUrl).get("/api/youtube/connect").expect(200);
  const authResponse = await fetch(String(connect.body.authorizationUrl), {
    redirect: "manual",
  });
  expect(authResponse.status).toBe(302);
  const authorizeLocation = authResponse.headers.get("location");
  if (!authorizeLocation) {
    throw new Error("Mock authorize endpoint did not redirect");
  }
  const callbackResponse = await fetch(authorizeLocation, { redirect: "manual" });
  expect(callbackResponse.status).toBe(302);
  return callbackResponse.headers.get("location") ?? "";
}

async function connectAccount(): Promise<string> {
  const webLocation = await authorizeAndCallback();
  const parsed = new URL(webLocation);
  expect(parsed.searchParams.get("connected"), `connect failed: ${webLocation}`).toBe("1");
  const accountId = parsed.searchParams.get("accountId");
  if (!accountId) {
    throw new Error(`Connect did not return an accountId: ${webLocation}`);
  }
  return accountId;
}

async function createExportFixture(videoBytes: Buffer, label: string) {
  fixtureCounter += 1;
  const suffix = fixtureCounter;
  const project = await request(baseUrl)
    .post("/api/projects")
    .send({ name: `${label} Project ${suffix}` })
    .expect(201);
  const projectId = project.body.id as string;
  const finishLine = createTrackSegment("finish-line", `finish-yt-${suffix}`, {
    x: 0,
    y: 0.05,
    z: 0,
  }) as Extract<TrackSegment, { type: "finish-line" }>;
  finishLine.parameters.width = 8;
  finishLine.parameters.depth = 6;
  const track = await request(baseUrl)
    .post(`/api/projects/${projectId}/tracks`)
    .send({
      name: `${label} Track ${suffix}`,
      config: {
        version: 1,
        environment: "stadium",
        segments: [finishLine],
        obstacles: [],
        models: [],
      },
    })
    .expect(201);
  const roster = COUNTRIES.slice(0, 2).map((country, index) => ({
    countryCode: country.code,
    colorPrimary: `#${(0x303030 + index * 0x101010).toString(16).padStart(6, "0").slice(-6)}`,
    colorSecondary: "#ccddee",
    marbleSize: 0.2,
    marbleMass: 1,
    material: "glass" as const,
  }));
  const race = await request(baseUrl)
    .post(`/api/projects/${projectId}/races`)
    .send({
      name: `${label} Race ${suffix}`,
      seed: "a1b2c3d4e5f60718",
      raceType: "FINISH_LINE",
      trackId: track.body.id,
      config: {
        rules: {
          maxDurationSec: 10,
          countdownSec: 0,
          eliminationMode: "NONE",
          finishLineRequired: true,
        },
      },
    })
    .expect(201);
  const raceId = race.body.id as string;
  await request(baseUrl)
    .put(`/api/races/${raceId}/participants`)
    .send({ participants: roster })
    .expect(200);
  const simulation = await request(baseUrl)
    .post(`/api/races/${raceId}/simulate`)
    .send({})
    .expect(201);
  expect(simulation.body.status).toBe("COMPLETED");
  const job = await request(baseUrl)
    .post(`/api/races/${raceId}/render-jobs`)
    .send({ preset: "DRAFT" })
    .expect(201);
  const jobId = job.body.id as string;
  const workerId = `yt-worker-${suffix}`;
  const claimed = await request(baseUrl)
    .post("/api/internal/jobs/claim")
    .set("x-worker-token", workerToken)
    .send({ workerId })
    .expect(201);
  expect(claimed.body.job.id).toBe(jobId);
  const relativePath = `exports/youtube-test/${jobId}.mp4`;
  mkdirSync(path.join(storageRoot, "exports", "youtube-test"), { recursive: true });
  writeFileSync(path.join(storageRoot, ...relativePath.split("/")), videoBytes);
  const checksum = sha256(videoBytes);
  const durationSec = claimed.body.job.expectedFrames / claimed.body.job.fps;
  await request(baseUrl)
    .post(`/api/internal/jobs/${jobId}/status`)
    .set("x-worker-token", workerToken)
    .send({
      workerId,
      status: "COMPLETED",
      stage: "COMPLETED",
      output: {
        relativePath,
        bytes: videoBytes.length,
        checksum,
        durationSec,
        width: job.body.width,
        height: job.body.height,
        fps: job.body.fps,
        format: "mp4",
      },
    })
    .expect(201);
  const exportsList = await request(baseUrl).get(`/api/exports?projectId=${projectId}`).expect(200);
  const record = (exportsList.body.exports as Array<{ id: string; renderJobId: string }>).find(
    (entry) => entry.renderJobId === jobId,
  );
  if (!record) {
    throw new Error("Completed render job did not produce an export record");
  }
  return {
    projectId,
    raceId,
    exportId: record.id,
    jobId,
    relativePath,
    bytes: videoBytes.length,
    checksum,
  };
}

async function createExportedThumbnail(
  projectId: string,
  bytes: Buffer,
  name: string,
): Promise<{ id: string; checksum: string; bytes: number }> {
  const created = await request(baseUrl)
    .post(`/api/projects/${projectId}/thumbnails`)
    .send({ name })
    .expect(201);
  await request(baseUrl)
    .post(`/api/thumbnails/${created.body.id}/export`)
    .send({
      format: "png",
      width: THUMBNAIL_WIDTH,
      height: THUMBNAIL_HEIGHT,
      dataBase64: bytes.toString("base64"),
      configHash: created.body.configHash,
    })
    .expect(201);
  return { id: created.body.id as string, checksum: sha256(bytes), bytes: bytes.length };
}

async function waitForUpload(
  id: string,
  predicate: (record: YoutubeUploadRecord) => boolean,
  label: string,
  timeoutMs = 20_000,
): Promise<YoutubeUploadRecord> {
  const deadline = Date.now() + timeoutMs;
  let last: YoutubeUploadRecord | null = null;
  while (Date.now() < deadline) {
    const response = await request(baseUrl).get(`/api/uploads/${id}`);
    if (response.status === 200) {
      last = response.body as YoutubeUploadRecord;
      if (predicate(last)) {
        return last;
      }
    }
    await sleep(40);
  }
  throw new Error(
    `Upload ${id} did not satisfy "${label}" within ${timeoutMs} ms; last state: ${JSON.stringify(last)}`,
  );
}

beforeAll(async () => {
  tempDir = mkdtempSync(path.join(tmpdir(), "marble-youtube-test-"));
  storageRoot = path.join(tempDir, "storage");
  mkdirSync(storageRoot, { recursive: true });
  databaseFsPath = path.join(tempDir, "test.db");
  dbClient = new PrismaClient({
    adapter: new PrismaBetterSqlite3({
      url: `file:${databaseFsPath.replaceAll("\\", "/")}`,
    }),
  });
  await dbClient.$connect();
  mockGoogle = await startMockGoogle();
  const repoAudioRoot = path.resolve(apiRoot, "..", "..", "assets", "audio");
  apiEnv = {
    ...process.env,
    NODE_ENV: "test",
    API_HOST: "127.0.0.1",
    API_PORT: String(port),
    WEB_ORIGIN: "http://localhost:5173",
    DATABASE_URL: `file:${databaseFsPath.replaceAll("\\", "/")}`,
    STORAGE_ROOT: storageRoot.replaceAll("\\", "/"),
    WORKER_API_TOKEN: workerToken,
    RENDER_MIN_FREE_GB: "0",
    AUDIO_ASSETS_DIR: repoAudioRoot.replaceAll("\\", "/"),
    TOKEN_ENCRYPTION_KEY: encryptionKeyRaw,
    GOOGLE_CLIENT_ID: mockGoogle.config.clientId,
    GOOGLE_CLIENT_SECRET: mockGoogle.config.clientSecret,
    GOOGLE_REDIRECT_URI: `${baseUrl}/api/youtube/oauth/callback`,
    GOOGLE_AUTH_URL: mockGoogle.urls.auth,
    GOOGLE_TOKEN_URL: mockGoogle.urls.token,
    GOOGLE_REVOKE_URL: mockGoogle.urls.revoke,
    GOOGLE_YOUTUBE_API_URL: mockGoogle.urls.api,
    GOOGLE_YOUTUBE_UPLOAD_URL: mockGoogle.urls.upload,
    YOUTUBE_CHUNK_BYTES: String(CHUNK_BYTES),
    YOUTUBE_RETRY_ATTEMPTS: "2",
    YOUTUBE_RETRY_BASE_MS: "10",
    YOUTUBE_REQUEST_TIMEOUT_MS: "15000",
  };
  run("pnpm exec prisma migrate deploy", apiEnv);
  run("pnpm exec tsx prisma/seed.ts", apiEnv);
  await startApiServer();
});

afterAll(async () => {
  await stopApiServer();
  if (mockGoogle) {
    await mockGoogle.close();
  }
  if (dbClient) {
    await dbClient.$disconnect();
  }
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

describe("YouTube OAuth and uploads", () => {
  it("connects a channel with PKCE/state, encrypts tokens and never exposes them", async () => {
    mockGoogle.reset();
    const initialAccounts = await request(baseUrl).get("/api/youtube/accounts").expect(200);
    expect(initialAccounts.body).toEqual([]);

    const connect = await request(baseUrl).get("/api/youtube/connect").expect(200);
    expect(connect.body.state).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(new Date(connect.body.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(connect.body.scopes).toContain("https://www.googleapis.com/auth/youtube.upload");
    expect(connect.body.scopes).toContain("https://www.googleapis.com/auth/youtube");
    const authUrl = new URL(connect.body.authorizationUrl as string);
    expect(authUrl.searchParams.get("client_id")).toBe(mockGoogle.config.clientId);
    expect(authUrl.searchParams.get("redirect_uri")).toBe(`${baseUrl}/api/youtube/oauth/callback`);
    expect(authUrl.searchParams.get("response_type")).toBe("code");
    expect(authUrl.searchParams.get("access_type")).toBe("offline");
    expect(authUrl.searchParams.get("prompt")).toBe("consent");
    expect(authUrl.searchParams.get("state")).toBe(connect.body.state);
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("code_challenge")).toHaveLength(43);

    // Unknown state is rejected without touching the token endpoint.
    const badState = await fetch(
      `${baseUrl}/api/youtube/oauth/callback?code=fake&state=unknown-state`,
      { redirect: "manual" },
    );
    expect(badState.status).toBe(302);
    expect(new URL(badState.headers.get("location") ?? "").searchParams.get("error")).toBe(
      "invalid_state",
    );
    expect(mockGoogle.state.tokenRequests).toHaveLength(0);

    // Access denied from Google is surfaced as a safe error code.
    const denied = await fetch(
      `${baseUrl}/api/youtube/oauth/callback?error=access_denied&state=${connect.body.state}`,
      { redirect: "manual" },
    );
    expect(new URL(denied.headers.get("location") ?? "").searchParams.get("error")).toBe(
      "access_denied",
    );

    // A fresh state without a code is rejected and the state is single-use.
    const secondConnect = await request(baseUrl).get("/api/youtube/connect").expect(200);
    const missingCode = await fetch(
      `${baseUrl}/api/youtube/oauth/callback?state=${secondConnect.body.state}`,
      { redirect: "manual" },
    );
    expect(new URL(missingCode.headers.get("location") ?? "").searchParams.get("error")).toBe(
      "missing_code",
    );
    const reusedState = await fetch(
      `${baseUrl}/api/youtube/oauth/callback?code=fake&state=${secondConnect.body.state}`,
      { redirect: "manual" },
    );
    expect(new URL(reusedState.headers.get("location") ?? "").searchParams.get("error")).toBe(
      "invalid_state",
    );

    // Successful PKCE authorization-code exchange.
    const webLocation = await authorizeAndCallback();
    const parsedLocation = new URL(webLocation);
    expect(parsedLocation.origin).toBe("http://localhost:5173");
    expect(parsedLocation.pathname).toBe("/youtube");
    expect(parsedLocation.searchParams.get("connected")).toBe("1");
    expect(mockGoogle.state.authRequests[0]).toMatchObject({
      codeChallengeMethod: "S256",
      accessType: "offline",
      prompt: "consent",
      clientId: mockGoogle.config.clientId,
    });
    expect(mockGoogle.state.authRequests[0]?.scope).toContain(
      "https://www.googleapis.com/auth/youtube.upload",
    );
    expect(mockGoogle.state.tokenRequests).toEqual([
      { grantType: "authorization_code", pkceVerified: true, clientId: mockGoogle.config.clientId },
    ]);

    const accountsResponse = await request(baseUrl).get("/api/youtube/accounts").expect(200);
    expect(accountsResponse.body).toHaveLength(1);
    const account = accountsResponse.body[0] as YoutubeAccountRecord;
    expect(account).toMatchObject({
      channelId: mockGoogle.config.channel?.channelId,
      channelTitle: mockGoogle.config.channel?.channelTitle,
      avatarUrl: mockGoogle.config.channel?.avatarUrl,
      status: "CONNECTED",
      channelUrl: `https://www.youtube.com/channel/${mockGoogle.config.channel?.channelId}`,
    });
    expect(account.scopes).toContain("https://www.googleapis.com/auth/youtube");
    assertNoIssuedTokens(accountsResponse.text, "accounts response");
    assertNoIssuedTokens(connect.text, "connect response");

    // Stored tokens are AES-256-GCM ciphertext, decryptable only with the key.
    const rows = await readAccountRows();
    expect(rows).toHaveLength(1);
    const stored = rows[0]!;
    expect(stored.accessTokenEnc.startsWith("v2:default:")).toBe(true);
    expect(stored.refreshTokenEnc.startsWith("v2:default:")).toBe(true);
    expect(stored.accessTokenEnc).not.toBe(mockGoogle.state.issuedAccessTokens[0]);
    expect(stored.refreshTokenEnc).not.toBe(mockGoogle.state.issuedRefreshTokens[0]);
    expect(stored.accessTokenEnc).not.toContain(mockGoogle.state.issuedAccessTokens[0] ?? "x");
    expect(stored.refreshTokenEnc).not.toContain(mockGoogle.state.issuedRefreshTokens[0] ?? "x");
    expect(decryptToken(stored.accessTokenEnc, encryptionKey)).toBe(
      mockGoogle.state.issuedAccessTokens[0],
    );
    expect(decryptToken(stored.refreshTokenEnc, encryptionKey)).toBe(
      mockGoogle.state.issuedRefreshTokens[0],
    );

    // Re-consent without a new refresh token keeps the stored encrypted token.
    const refreshTokenEncBefore = stored.refreshTokenEnc;
    mockGoogle.config.omitRefreshToken = true;
    const reconnectedId = await connectAccount();
    expect(reconnectedId).toBe(account.id);
    const rowsAfter = await readAccountRows();
    expect(rowsAfter).toHaveLength(1);
    expect(rowsAfter[0]?.refreshTokenEnc).toBe(refreshTokenEncBefore);
    mockGoogle.config.omitRefreshToken = false;

    // A brand-new channel without a refresh token is rejected clearly.
    mockGoogle.config.channel = {
      channelId: "UCnaughtyNoRefresh",
      channelTitle: "No Refresh",
      avatarUrl: null,
    };
    mockGoogle.config.omitRefreshToken = true;
    const noRefreshLocation = await authorizeAndCallback();
    expect(new URL(noRefreshLocation).searchParams.get("error")).toBe("missing_refresh_token");
    expect(await request(baseUrl).get("/api/youtube/accounts").expect(200)).toHaveProperty("body");
    expect((await request(baseUrl).get("/api/youtube/accounts").expect(200)).body).toHaveLength(1);
    mockGoogle.config.omitRefreshToken = false;

    // A Google account without a YouTube channel is reported.
    mockGoogle.config.channel = null;
    const noChannelLocation = await authorizeAndCallback();
    expect(new URL(noChannelLocation).searchParams.get("error")).toBe("channel_not_found");
    mockGoogle.config.channel = {
      channelId: "UCmockChannel123",
      channelTitle: "Marble Arena Test Channel",
      avatarUrl: "https://example.invalid/avatar.png",
    };

    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("prepares drafts, enforces the approval gate and uploads video, thumbnail and playlist", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(600_000);
    const fixture = await createExportFixture(videoBytes, "YT Main");
    const thumbBytes = pngFixture(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, 3);
    const thumb = await createExportedThumbnail(fixture.projectId, thumbBytes, "Main Thumbnail");

    const otherProject = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "YT Other Project" })
      .expect(201);
    const otherThumb = await createExportedThumbnail(
      otherProject.body.id,
      pngFixture(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, 4),
      "Other Thumbnail",
    );
    const unexportedThumb = await request(baseUrl)
      .post(`/api/projects/${fixture.projectId}/thumbnails`)
      .send({ name: "Unexported" })
      .expect(201);
    const oversizedBytes = Buffer.concat([
      pngFixture(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, 5),
      Buffer.alloc(2 * 1024 * 1024),
    ]);
    const oversizedThumb = await createExportedThumbnail(
      fixture.projectId,
      oversizedBytes,
      "Oversized Thumbnail",
    );

    const baseDraft = {
      accountId,
      videoExportId: fixture.exportId,
      title: "Draft title",
    };
    await request(baseUrl)
      .post("/api/uploads")
      .send({ ...baseDraft, status: "UPLOADING" })
      .expect(400);
    await request(baseUrl)
      .post("/api/uploads")
      .send({ ...baseDraft, title: "" })
      .expect(400);
    await request(baseUrl)
      .post("/api/uploads")
      .send({ ...baseDraft, title: "x".repeat(101) })
      .expect(400);
    await request(baseUrl)
      .post("/api/uploads")
      .send({ ...baseDraft, categoryId: "99" })
      .expect(400);
    await request(baseUrl)
      .post("/api/uploads")
      .send({
        ...baseDraft,
        privacyStatus: "public",
        publishAt: new Date(Date.now() + 3600_000).toISOString(),
      })
      .expect(400);
    await request(baseUrl)
      .post("/api/uploads")
      .send({ ...baseDraft, privacyStatus: "private", publishAt: "2020-01-01T00:00:00Z" })
      .expect(400);
    await request(baseUrl)
      .post("/api/uploads")
      .send({ ...baseDraft, playlistId: "bad playlist!" })
      .expect(400);
    await request(baseUrl)
      .post("/api/uploads")
      .send({ ...baseDraft, accountId: "missing-account-id" })
      .expect(404);
    await request(baseUrl)
      .post("/api/uploads")
      .send({ ...baseDraft, videoExportId: "missing-export-id" })
      .expect(404);
    await request(baseUrl)
      .post("/api/uploads")
      .send({ ...baseDraft, thumbnailId: otherThumb.id })
      .expect(400);
    await request(baseUrl)
      .post("/api/uploads")
      .send({ ...baseDraft, thumbnailId: unexportedThumb.body.id })
      .expect(400);
    const oversizeAttempt = await request(baseUrl)
      .post("/api/uploads")
      .send({ ...baseDraft, thumbnailId: oversizedThumb.id })
      .expect(400);
    expect(oversizeAttempt.body.message).toContain("2 MB");

    // Default draft: private privacy, no upload traffic before approval.
    const created = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "  Grand Final Draft  ",
      })
      .expect(201);
    const uploadId = created.body.id as string;
    expect(created.body).toMatchObject({
      accountId,
      videoExportId: fixture.exportId,
      status: "DRAFT",
      title: "Grand Final Draft",
      description: "",
      tags: [],
      categoryId: "24",
      playlistId: null,
      privacyStatus: "private",
      publishAt: null,
      progress: 0,
      thumbnailId: null,
      youtubeVideoId: null,
      youtubeUrl: null,
      errorMessage: null,
      approvedAt: null,
      uploadedAt: null,
    });
    expect(created.body.account).toMatchObject({
      id: accountId,
      channelId: mockGoogle.config.channel?.channelId,
      status: "CONNECTED",
    });
    expect(created.body.videoExport).toMatchObject({
      id: fixture.exportId,
      bytes: videoBytes.length,
      checksum: fixture.checksum,
    });
    expect(mockGoogle.state.resumableInits).toHaveLength(0);
    expect(mockGoogle.state.uploads).toHaveLength(0);

    // Draft metadata can be edited; status is never client-writable.
    const scheduledAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    const patched = await request(baseUrl)
      .patch(`/api/uploads/${uploadId}`)
      .send({
        title: "Prepared title",
        description: "Prepared description",
        tags: ["marble", "final"],
        categoryId: "17",
        playlistId: "PL_TEST-123",
        privacyStatus: "unlisted",
        thumbnailId: thumb.id,
      })
      .expect(200);
    expect(patched.body).toMatchObject({
      status: "DRAFT",
      title: "Prepared title",
      description: "Prepared description",
      tags: ["marble", "final"],
      categoryId: "17",
      playlistId: "PL_TEST-123",
      privacyStatus: "unlisted",
      thumbnailId: thumb.id,
    });
    await request(baseUrl)
      .patch(`/api/uploads/${uploadId}`)
      .send({ status: "UPLOADING" })
      .expect(400);
    await request(baseUrl).patch(`/api/uploads/${uploadId}`).send({}).expect(400);
    await request(baseUrl)
      .patch(`/api/uploads/${uploadId}`)
      .send({ publishAt: scheduledAt })
      .expect(400);
    await request(baseUrl)
      .patch(`/api/uploads/${uploadId}`)
      .send({ privacyStatus: "private", publishAt: scheduledAt })
      .expect(200);
    await request(baseUrl)
      .patch(`/api/uploads/${uploadId}`)
      .send({ privacyStatus: "public" })
      .expect(400);
    const cleared = await request(baseUrl)
      .patch(`/api/uploads/${uploadId}`)
      .send({ publishAt: null, privacyStatus: "unlisted" })
      .expect(200);
    expect(cleared.body.publishAt).toBeNull();
    expect(cleared.body.privacyStatus).toBe("unlisted");
    await request(baseUrl).patch("/api/uploads/missing-upload").send({ title: "x" }).expect(404);

    // Approval starts AWAITING_APPROVAL and the background resumable upload finishes PUBLISHED.
    const approved = await request(baseUrl)
      .post(`/api/uploads/${uploadId}/approve`)
      .send({})
      .expect(200);
    expect(approved.body.status).toBe("AWAITING_APPROVAL");
    expect(approved.body.approvedAt).toBeTruthy();
    expect(approved.body.progress).toBe(0);
    const finished = await waitForUpload(
      uploadId,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED",
    );
    expect(finished.status, finished.errorMessage ?? "").toBe("PUBLISHED");
    expect(finished).toMatchObject({
      status: "PUBLISHED",
      progress: 100,
      errorMessage: null,
      privacyStatus: "unlisted",
      thumbnailId: thumb.id,
      playlistId: "PL_TEST-123",
    });
    expect(finished.youtubeVideoId).toBe(mockGoogle.state.uploads[0]?.videoId);
    expect(finished.youtubeUrl).toBe(`https://youtu.be/${finished.youtubeVideoId}`);
    expect(finished.approvedAt).toBeTruthy();
    expect(finished.uploadedAt).toBeTruthy();

    // The mock received resumable chunks covering the whole file with metadata.
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    const init = mockGoogle.state.resumableInits[0]!;
    expect(init.totalBytes).toBe(videoBytes.length);
    expect(init.contentType).toBe("video/mp4");
    expect(init.metadata).toEqual({
      snippet: {
        title: "Prepared title",
        description: "Prepared description",
        tags: ["marble", "final"],
        categoryId: "17",
      },
      status: {
        privacyStatus: "unlisted",
        selfDeclaredMadeForKids: false,
      },
    });
    const chunkCount = Math.ceil(videoBytes.length / CHUNK_BYTES);
    expect(mockGoogle.state.uploadChunks).toHaveLength(chunkCount);
    let expectedOffset = 0;
    for (const chunk of mockGoogle.state.uploadChunks) {
      expect(chunk.uploadId).toBe(init.uploadId);
      expect(chunk.start).toBe(expectedOffset);
      expect(chunk.totalBytes).toBe(videoBytes.length);
      expect(chunk.end - chunk.start + 1).toBe(chunk.bytes);
      expectedOffset = chunk.end + 1;
    }
    expect(expectedOffset).toBe(videoBytes.length);
    expect(mockGoogle.state.uploads[0]).toMatchObject({
      uploadId: init.uploadId,
      videoId: finished.youtubeVideoId,
      totalBytes: videoBytes.length,
      checksum: fixture.checksum,
    });
    expect(mockGoogle.state.thumbnails).toEqual([
      {
        videoId: finished.youtubeVideoId,
        contentType: "image/png",
        bytes: thumbBytes.length,
        checksum: sha256(thumbBytes),
      },
    ]);
    expect(mockGoogle.state.playlistItems).toEqual([
      {
        playlistId: "PL_TEST-123",
        videoId: finished.youtubeVideoId,
        kind: "youtube#video",
      },
    ]);

    // Published records are immutable and still hide secrets.
    await request(baseUrl).post(`/api/uploads/${uploadId}/approve`).send({}).expect(409);
    await request(baseUrl).post(`/api/uploads/${uploadId}/cancel`).send({}).expect(409);
    await request(baseUrl).patch(`/api/uploads/${uploadId}`).send({ title: "x" }).expect(409);
    const listed = await request(baseUrl).get("/api/uploads").expect(200);
    expect(listed.body.map((row: { id: string }) => row.id)).toContain(uploadId);
    const detail = await request(baseUrl).get(`/api/uploads/${uploadId}`).expect(200);
    expect(detail.body.id).toBe(uploadId);
    await request(baseUrl).get("/api/uploads/missing-upload").expect(404);
    const responseText = `${created.text}${patched.text}${approved.text}${listed.text}${detail.text}`;
    assertNoIssuedTokens(responseText, "upload responses");
    assertNoIssuedTokens(serverLog, "API logs");
    expect((await readUploadRows()).find((row) => row.id === uploadId)?.thumbnailId).toBe(thumb.id);

    // Approval refuses a draft whose export file vanished from storage.
    rmSync(path.join(storageRoot, ...fixture.relativePath.split("/")));
    const orphanDraft = await request(baseUrl)
      .post("/api/uploads")
      .send({ accountId, videoExportId: fixture.exportId, title: "Orphan export" })
      .expect(201);
    const missingFile = await request(baseUrl)
      .post(`/api/uploads/${orphanDraft.body.id}/approve`)
      .send({})
      .expect(409);
    expect(missingFile.body.message).toMatch(/missing from storage/i);
  });

  it("schedules a private upload, refreshes an expiring token on 401 and finalizes as SCHEDULED", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const accessTokenEncBefore = (await readAccountRows())[0]?.accessTokenEnc;
    const videoBytes = makeVideoBytes(300_000);
    const fixture = await createExportFixture(videoBytes, "YT Scheduled");
    const publishAt = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Scheduled Final",
        privacyStatus: "private",
        publishAt,
      })
      .expect(201);
    mockGoogle.config.force401Once = true;
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const finished = await waitForUpload(
      draft.body.id,
      (record) => record.status === "SCHEDULED" || record.status === "FAILED",
      "SCHEDULED",
    );
    expect(finished.status, finished.errorMessage ?? "").toBe("SCHEDULED");
    expect(finished).toMatchObject({
      status: "SCHEDULED",
      progress: 100,
      privacyStatus: "private",
      publishAt,
    });
    expect(finished.uploadedAt).toBeTruthy();
    expect(mockGoogle.state.refreshRequests.length).toBeGreaterThanOrEqual(1);
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.resumableInits[0]?.metadata).toEqual({
      snippet: {
        title: "Scheduled Final",
        description: "",
        categoryId: "24",
      },
      status: {
        privacyStatus: "private",
        publishAt: new Date(publishAt).toISOString(),
        selfDeclaredMadeForKids: false,
      },
    });
    expect(mockGoogle.state.thumbnails).toHaveLength(0);
    expect(mockGoogle.state.playlistItems).toHaveLength(0);
    expect(mockGoogle.state.uploads[0]?.checksum).toBe(fixture.checksum);
    const accessTokenEncAfter = (await readAccountRows())[0]?.accessTokenEnc;
    expect(accessTokenEncAfter).not.toBe(accessTokenEncBefore);
    expect(accessTokenEncAfter?.startsWith("v2:default:")).toBe(true);
    const detail = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    assertNoIssuedTokens(detail.text, "scheduled upload response");
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("resumes resumable uploads after transient chunk failures without duplicating bytes", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(600_000);
    const fixture = await createExportFixture(videoBytes, "YT Retry");

    const first = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Retry after 500",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.failChunkOnce = "status500";
    await request(baseUrl).post(`/api/uploads/${first.body.id}/approve`).send({}).expect(200);
    const firstDone = await waitForUpload(
      first.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after 500",
    );
    expect(firstDone.status, firstDone.errorMessage ?? "").toBe("PUBLISHED");
    expect(mockGoogle.state.uploads[0]?.checksum).toBe(fixture.checksum);
    const expectedChunks = Math.ceil(videoBytes.length / CHUNK_BYTES);
    expect(mockGoogle.state.uploadChunks).toHaveLength(expectedChunks);
    expect(mockGoogle.state.statusQueries).toBeGreaterThanOrEqual(1);
    const starts = mockGoogle.state.uploadChunks.map((chunk) => chunk.start);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    expect(new Set(starts).size).toBe(starts.length);

    const second = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Retry after dropped connection",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.failChunkOnce = "dropBeforeStore";
    const queriesBefore = mockGoogle.state.statusQueries;
    await request(baseUrl).post(`/api/uploads/${second.body.id}/approve`).send({}).expect(200);
    const secondDone = await waitForUpload(
      second.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after drop",
    );
    expect(secondDone.status, secondDone.errorMessage ?? "").toBe("PUBLISHED");
    expect(mockGoogle.state.uploads).toHaveLength(2);
    expect(mockGoogle.state.uploads[1]?.checksum).toBe(fixture.checksum);
    expect(mockGoogle.state.resumableInits).toHaveLength(2);
    expect(mockGoogle.state.statusQueries).toBeGreaterThan(queriesBefore);
    expect(mockGoogle.state.uploadChunks).toHaveLength(expectedChunks * 2);
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("fails clearly on quota or thumbnail errors, supports cancel and stage-aware retry", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(300_000);
    const fixture = await createExportFixture(videoBytes, "YT Failure");
    const thumbBytes = pngFixture(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, 9);
    const thumb = await createExportedThumbnail(fixture.projectId, thumbBytes, "Failure Thumb");

    // Quota exhaustion is a non-retryable FAILED upload with a clear message.
    const quotaDraft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Quota blocked",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.quotaExceeded = true;
    await request(baseUrl).post(`/api/uploads/${quotaDraft.body.id}/approve`).send({}).expect(200);
    const quotaFailed = await waitForUpload(
      quotaDraft.body.id,
      (record) => record.status === "FAILED",
      "FAILED on quota",
    );
    expect(quotaFailed.errorMessage).toMatch(/quota exceeded/i);
    expect(quotaFailed.youtubeVideoId).toBeNull();
    expect(quotaFailed.progress).toBe(0);
    expect(mockGoogle.state.resumableInits).toHaveLength(0);
    expect(mockGoogle.state.uploads).toHaveLength(0);
    const editedFailed = await request(baseUrl)
      .patch(`/api/uploads/${quotaDraft.body.id}`)
      .send({ title: "Edited failed draft" })
      .expect(200);
    expect(editedFailed.body).toMatchObject({
      status: "DRAFT",
      title: "Edited failed draft",
      approvedAt: null,
    });
    mockGoogle.config.quotaExceeded = false;
    await request(baseUrl).post(`/api/uploads/${quotaDraft.body.id}/approve`).send({}).expect(200);
    const quotaRetried = await waitForUpload(
      quotaDraft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after quota cleared",
    );
    expect(quotaRetried.status, quotaRetried.errorMessage ?? "").toBe("PUBLISHED");
    expect(mockGoogle.state.uploads).toHaveLength(1);

    // Cancelling an in-flight upload keeps history and can be approved again.
    const cancelDraft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Cancel me",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.uploadDelayMs = 800;
    await request(baseUrl).post(`/api/uploads/${cancelDraft.body.id}/approve`).send({}).expect(200);
    await waitForUpload(
      cancelDraft.body.id,
      (record) => record.status === "UPLOADING",
      "UPLOADING before cancel",
    );
    const cancelled = await request(baseUrl)
      .post(`/api/uploads/${cancelDraft.body.id}/cancel`)
      .send({})
      .expect(200);
    expect(cancelled.body).toMatchObject({
      status: "CANCELLED",
      errorMessage: "Cancelled by user",
    });
    await sleep(1000);
    const stillCancelled = await request(baseUrl)
      .get(`/api/uploads/${cancelDraft.body.id}`)
      .expect(200);
    expect(stillCancelled.body.status).toBe("CANCELLED");
    expect(mockGoogle.state.uploads).toHaveLength(1);
    mockGoogle.config.uploadDelayMs = 0;
    await request(baseUrl).post(`/api/uploads/${cancelDraft.body.id}/approve`).send({}).expect(200);
    const cancelRetried = await waitForUpload(
      cancelDraft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after cancel retry",
    );
    expect(cancelRetried.status, cancelRetried.errorMessage ?? "").toBe("PUBLISHED");
    expect(mockGoogle.state.uploads).toHaveLength(2);

    // A thumbnail failure keeps the uploaded video id; retry skips the video stage.
    const thumbDraft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        thumbnailId: thumb.id,
        title: "Thumbnail retry",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.thumbnailFailure = "forbidden";
    await request(baseUrl).post(`/api/uploads/${thumbDraft.body.id}/approve`).send({}).expect(200);
    const thumbFailed = await waitForUpload(
      thumbDraft.body.id,
      (record) => record.status === "FAILED",
      "FAILED on thumbnail",
    );
    expect(thumbFailed.errorMessage).toMatch(/forbidden/i);
    expect(thumbFailed.youtubeVideoId).toBeTruthy();
    expect(thumbFailed.youtubeVideoId).toBe(mockGoogle.state.uploads[2]?.videoId);
    expect(mockGoogle.state.thumbnails).toHaveLength(0);
    const initsAfterFailure = mockGoogle.state.resumableInits.length;
    mockGoogle.config.thumbnailFailure = null;
    await request(baseUrl).post(`/api/uploads/${thumbDraft.body.id}/approve`).send({}).expect(200);
    const thumbRetried = await waitForUpload(
      thumbDraft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after thumbnail retry",
    );
    expect(thumbRetried.status, thumbRetried.errorMessage ?? "").toBe("PUBLISHED");
    expect(thumbRetried.youtubeVideoId).toBe(thumbFailed.youtubeVideoId);
    expect(mockGoogle.state.resumableInits).toHaveLength(initsAfterFailure);
    expect(mockGoogle.state.uploads).toHaveLength(3);
    expect(mockGoogle.state.thumbnails).toEqual([
      {
        videoId: thumbRetried.youtubeVideoId,
        contentType: "image/png",
        bytes: thumbBytes.length,
        checksum: sha256(thumbBytes),
      },
    ]);
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("flags REAUTH_REQUIRED on revoked tokens, retains history, and disconnects cleanly", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const previousUploadIds = (
      (await request(baseUrl).get("/api/uploads").expect(200)).body as Array<{ id: string }>
    ).map((row) => row.id);
    const videoBytes = makeVideoBytes(300_000);
    const fixture = await createExportFixture(videoBytes, "YT Reauth");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Needs reauth",
        privacyStatus: "unlisted",
      })
      .expect(201);

    mockGoogle.revokeAllTokens();
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const paused = await waitForUpload(
      draft.body.id,
      (record) => record.status === "DRAFT" && record.errorMessage !== null,
      "DRAFT with reauth message",
    );
    expect(paused).toMatchObject({
      status: "DRAFT",
      approvedAt: null,
      errorMessage: expect.stringMatching(/Reconnect/i),
    });
    expect(paused.youtubeVideoId).toBeNull();
    const accountsAfterRevoke = await request(baseUrl).get("/api/youtube/accounts").expect(200);
    expect(accountsAfterRevoke.body[0].status).toBe("REAUTH_REQUIRED");
    const historyAfterRevoke = await request(baseUrl).get("/api/uploads").expect(200);
    expect(historyAfterRevoke.body.map((row: { id: string }) => row.id)).toContain(draft.body.id);
    const blockedApprove = await request(baseUrl)
      .post(`/api/uploads/${draft.body.id}/approve`)
      .send({})
      .expect(409);
    expect(blockedApprove.body.message).toMatch(/re-authorization/i);

    // Reconnecting the same channel restores CONNECTED and keeps the draft/history.
    const reconnectedId = await connectAccount();
    expect(reconnectedId).toBe(accountId);
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const published = await waitForUpload(
      draft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after reconnect",
    );
    expect(published.status, published.errorMessage ?? "").toBe("PUBLISHED");
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.uploads[0]?.checksum).toBe(fixture.checksum);
    const historyAfterPublish = (
      (await request(baseUrl).get("/api/uploads").expect(200)).body as Array<{ id: string }>
    ).map((row) => row.id);
    expect(historyAfterPublish).toContain(draft.body.id);
    for (const previousId of previousUploadIds) {
      expect(historyAfterPublish).toContain(previousId);
    }

    // Disconnecting revokes at Google, cancels active uploads and keeps history.
    const activeDraft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Disconnect me",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.uploadDelayMs = 800;
    await request(baseUrl).post(`/api/uploads/${activeDraft.body.id}/approve`).send({}).expect(200);
    await waitForUpload(
      activeDraft.body.id,
      (record) => record.status === "UPLOADING",
      "UPLOADING before disconnect",
    );
    const disconnected = await request(baseUrl)
      .delete(`/api/youtube/accounts/${accountId}`)
      .expect(200);
    expect(disconnected.body.ok).toBe(true);
    expect(disconnected.body.account.status).toBe("REVOKED");
    expect(disconnected.body.account).not.toHaveProperty("accessTokenEnc");
    expect(mockGoogle.state.revokeRequests.length).toBeGreaterThanOrEqual(1);
    expect(mockGoogle.state.revokeRequests).toContain(mockGoogle.state.issuedRefreshTokens.at(-1));
    const cancelledByDisconnect = await waitForUpload(
      activeDraft.body.id,
      (record) => record.status === "CANCELLED",
      "CANCELLED by disconnect",
    );
    expect(cancelledByDisconnect.errorMessage).toMatch(/disconnected/i);
    mockGoogle.config.uploadDelayMs = 0;
    const storedAfterDisconnect = (await readAccountRows())[0]!;
    expect(storedAfterDisconnect.status).toBe("REVOKED");
    expect(storedAfterDisconnect.accessTokenEnc).toBe("");
    expect(storedAfterDisconnect.refreshTokenEnc).toBe("");
    const history = (
      (await request(baseUrl).get("/api/uploads").expect(200)).body as Array<{ id: string }>
    ).map((row) => row.id);
    expect(history).toContain(draft.body.id);
    expect(history).toContain(activeDraft.body.id);
    for (const previousId of previousUploadIds) {
      expect(history).toContain(previousId);
    }
    await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Blocked by revoked account",
      })
      .expect(409);
    const approveRevoked = await request(baseUrl)
      .post(`/api/uploads/${activeDraft.body.id}/approve`)
      .send({})
      .expect(409);
    expect(approveRevoked.body.message).toMatch(/disconnected/i);
    await request(baseUrl).delete("/api/youtube/accounts/missing-account").expect(404);
    assertNoIssuedTokens(serverLog, "API logs");

    // Reconnecting after disconnect returns the same account id.
    const restoredId = await connectAccount();
    expect(restoredId).toBe(accountId);
    const accountsFinal = await request(baseUrl).get("/api/youtube/accounts").expect(200);
    expect(accountsFinal.body[0].status).toBe("CONNECTED");
    const historyAfterRestore = (
      (await request(baseUrl).get("/api/uploads").expect(200)).body as Array<{ id: string }>
    ).map((row) => row.id);
    expect(historyAfterRestore).toContain(draft.body.id);
    expect(historyAfterRestore).toContain(activeDraft.body.id);
  });
});

describe("Phase 10 audit regressions", () => {
  it("rejects replayed states, denied states and invalid authorization codes", async () => {
    mockGoogle.reset();
    const connect = await request(baseUrl).get("/api/youtube/connect").expect(200);
    const authResponse = await fetch(String(connect.body.authorizationUrl), {
      redirect: "manual",
    });
    expect(authResponse.status).toBe(302);
    const callbackUrl = authResponse.headers.get("location");
    if (!callbackUrl) {
      throw new Error("Mock authorize endpoint did not redirect");
    }
    const success = await fetch(callbackUrl, { redirect: "manual" });
    expect(new URL(success.headers.get("location") ?? "").searchParams.get("connected")).toBe("1");
    const replay = await fetch(callbackUrl, { redirect: "manual" });
    expect(new URL(replay.headers.get("location") ?? "").searchParams.get("error")).toBe(
      "invalid_state",
    );
    expect(mockGoogle.state.tokenRequests).toHaveLength(1);

    // A denied authorization also consumes its state.
    const deniedConnect = await request(baseUrl).get("/api/youtube/connect").expect(200);
    const deniedUrl = `${baseUrl}/api/youtube/oauth/callback?error=access_denied&state=${deniedConnect.body.state}`;
    const denied = await fetch(deniedUrl, { redirect: "manual" });
    expect(new URL(denied.headers.get("location") ?? "").searchParams.get("error")).toBe(
      "access_denied",
    );
    const afterDenied = await fetch(
      `${baseUrl}/api/youtube/oauth/callback?code=fake-code&state=${deniedConnect.body.state}`,
      { redirect: "manual" },
    );
    expect(new URL(afterDenied.headers.get("location") ?? "").searchParams.get("error")).toBe(
      "invalid_state",
    );

    // A failed code exchange is reported safely and the state stays single-use.
    const badConnect = await request(baseUrl).get("/api/youtube/connect").expect(200);
    mockGoogle.config.invalidGrant = true;
    const badAuth = await fetch(String(badConnect.body.authorizationUrl), {
      redirect: "manual",
    });
    const badExchange = await fetch(badAuth.headers.get("location") ?? "", {
      redirect: "manual",
    });
    expect(new URL(badExchange.headers.get("location") ?? "").searchParams.get("error")).toBe(
      "oauth_exchange_failed",
    );
    mockGoogle.config.invalidGrant = false;
    const retriedState = await fetch(badAuth.headers.get("location") ?? "", {
      redirect: "manual",
    });
    expect(new URL(retriedState.headers.get("location") ?? "").searchParams.get("error")).toBe(
      "invalid_state",
    );

    // A bogus authorization code without a pending Google code fails safely.
    const bogusConnect = await request(baseUrl).get("/api/youtube/connect").expect(200);
    const bogus = await fetch(
      `${baseUrl}/api/youtube/oauth/callback?code=bogus-code&state=${bogusConnect.body.state}`,
      { redirect: "manual" },
    );
    expect(new URL(bogus.headers.get("location") ?? "").searchParams.get("error")).toBe(
      "oauth_exchange_failed",
    );
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("refreshes expiring tokens proactively, stores rotated refresh tokens and uploads small files", async () => {
    mockGoogle.reset();
    mockGoogle.config.expiresInSec = 1;
    const accountId = await connectAccount();
    const accountBefore = await dbClient.youTubeAccount.findUniqueOrThrow({
      where: { id: accountId },
      select: { accessTokenEnc: true, refreshTokenEnc: true },
    });
    mockGoogle.config.expiresInSec = 3600;
    mockGoogle.config.rotateRefreshToken = true;

    const videoBytes = makeVideoBytes(1024);
    const fixture = await createExportFixture(videoBytes, "YT Small");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Small single-chunk upload",
      })
      .expect(201);
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const done = await waitForUpload(
      draft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED small file",
    );
    expect(done.status, done.errorMessage ?? "").toBe("PUBLISHED");
    expect(mockGoogle.state.refreshRequests).toHaveLength(1);
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.uploadChunks).toEqual([
      {
        uploadId: mockGoogle.state.resumableInits[0]?.uploadId,
        start: 0,
        end: videoBytes.length - 1,
        totalBytes: videoBytes.length,
        bytes: videoBytes.length,
      },
    ]);
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.uploads[0]).toMatchObject({
      totalBytes: videoBytes.length,
      checksum: fixture.checksum,
    });

    const accountAfter = await dbClient.youTubeAccount.findUniqueOrThrow({
      where: { id: accountId },
      select: { accessTokenEnc: true, refreshTokenEnc: true },
    });
    expect(accountAfter.refreshTokenEnc).not.toBe(accountBefore.refreshTokenEnc);
    expect(accountAfter.refreshTokenEnc.startsWith("v2:default:")).toBe(true);
    expect(decryptToken(accountAfter.refreshTokenEnc, encryptionKey)).toBe(
      mockGoogle.state.issuedRefreshTokens.at(-1),
    );
    expect(decryptToken(accountAfter.accessTokenEnc, encryptionKey)).toBe(
      mockGoogle.state.issuedAccessTokens.at(-1),
    );
    mockGoogle.config.rotateRefreshToken = false;
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("handles 308 without Range, rate limits, init retries, mid-file failures and expired sessions", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(700_000);
    const fixture = await createExportFixture(videoBytes, "YT Edge");
    const expectedChunks = Math.ceil(videoBytes.length / CHUNK_BYTES);

    const transportDraft = await request(baseUrl)
      .post("/api/uploads")
      .send({ accountId, videoExportId: fixture.exportId, title: "Transport edge cases" })
      .expect(201);
    mockGoogle.config.initFailureOnce = "rateLimit";
    mockGoogle.config.returnNoRangeOnce = true;
    mockGoogle.config.rateLimitOnce = true;
    mockGoogle.config.failChunkOnce = "status500";
    mockGoogle.config.failChunkOnceAt = 1;
    await request(baseUrl)
      .post(`/api/uploads/${transportDraft.body.id}/approve`)
      .send({})
      .expect(200);
    const transportDone = await waitForUpload(
      transportDraft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after transport faults",
    );
    expect(transportDone.status, transportDone.errorMessage ?? "").toBe("PUBLISHED");
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.uploads[0]?.checksum).toBe(fixture.checksum);
    expect(mockGoogle.state.uploadChunks).toHaveLength(expectedChunks);
    expect(mockGoogle.state.uploadChunks.map((chunk) => chunk.start)).toEqual([
      0,
      CHUNK_BYTES,
      CHUNK_BYTES * 2,
    ]);
    expect(mockGoogle.state.statusQueries).toBeGreaterThanOrEqual(2);

    // A dropped connection after the second chunk was stored resumes at the
    // server-reported offset instead of restarting or skipping bytes.
    const dropDraft = await request(baseUrl)
      .post("/api/uploads")
      .send({ accountId, videoExportId: fixture.exportId, title: "Mid-file drop" })
      .expect(201);
    mockGoogle.config.failChunkOnce = "dropAfterStore";
    mockGoogle.config.failChunkOnceAt = 1;
    await request(baseUrl).post(`/api/uploads/${dropDraft.body.id}/approve`).send({}).expect(200);
    const dropDone = await waitForUpload(
      dropDraft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after mid-file drop",
    );
    expect(dropDone.status, dropDone.errorMessage ?? "").toBe("PUBLISHED");
    expect(mockGoogle.state.uploads).toHaveLength(2);
    expect(mockGoogle.state.uploads[1]?.checksum).toBe(fixture.checksum);

    // An expired upload session after partial progress fails cleanly; a fresh
    // approval starts a new session and produces exactly one completed video.
    const expiredDraft = await request(baseUrl)
      .post("/api/uploads")
      .send({ accountId, videoExportId: fixture.exportId, title: "Expired session" })
      .expect(201);
    mockGoogle.config.expireSessionAfterChunks = 1;
    await request(baseUrl)
      .post(`/api/uploads/${expiredDraft.body.id}/approve`)
      .send({})
      .expect(200);
    const expiredFailed = await waitForUpload(
      expiredDraft.body.id,
      (record) => record.status === "FAILED",
      "FAILED after expired session",
    );
    expect(expiredFailed.errorMessage).toMatch(/not found|session/i);
    expect(expiredFailed.youtubeVideoId).toBeNull();
    expect(mockGoogle.state.uploads).toHaveLength(2);
    const initsAfterExpired = mockGoogle.state.resumableInits.length;
    await request(baseUrl)
      .post(`/api/uploads/${expiredDraft.body.id}/approve`)
      .send({})
      .expect(200);
    const expiredRetried = await waitForUpload(
      expiredDraft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after expired session retry",
    );
    expect(expiredRetried.status, expiredRetried.errorMessage ?? "").toBe("PUBLISHED");
    expect(mockGoogle.state.resumableInits).toHaveLength(initsAfterExpired + 1);
    expect(mockGoogle.state.uploads).toHaveLength(3);
    expect(mockGoogle.state.uploads[2]?.checksum).toBe(fixture.checksum);
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("rejects tampered thumbnail exports at approval and runtime, then recovers without re-uploading video", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(300_000);
    const fixture = await createExportFixture(videoBytes, "YT Thumb Integrity");
    const thumbBytes = pngFixture(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, 11);
    const thumb = await createExportedThumbnail(fixture.projectId, thumbBytes, "Integrity Thumb");
    const thumbRow = await dbClient.thumbnail.findUniqueOrThrow({
      where: { id: thumb.id },
      select: { exportPath: true },
    });
    if (!thumbRow.exportPath) {
      throw new Error("Exported thumbnail has no stored path");
    }
    const thumbPath = path.join(storageRoot, ...thumbRow.exportPath.split("/"));
    const tamperedBytes = pngFixture(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, 12);

    writeFileSync(thumbPath, tamperedBytes);
    const staleDraft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        thumbnailId: thumb.id,
        title: "Tampered thumbnail draft",
      })
      .expect(201);
    const rejected = await request(baseUrl)
      .post(`/api/uploads/${staleDraft.body.id}/approve`)
      .send({})
      .expect(400);
    expect(rejected.body.message).toMatch(/checksum/i);
    expect((await request(baseUrl).get(`/api/uploads/${staleDraft.body.id}`)).body.status).toBe(
      "DRAFT",
    );
    expect(mockGoogle.state.resumableInits).toHaveLength(0);
    expect(mockGoogle.state.uploads).toHaveLength(0);

    writeFileSync(thumbPath, thumbBytes);
    const runtimeDraft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        thumbnailId: thumb.id,
        title: "Runtime tampered thumbnail",
      })
      .expect(201);
    mockGoogle.config.uploadDelayMs = 150;
    await request(baseUrl)
      .post(`/api/uploads/${runtimeDraft.body.id}/approve`)
      .send({})
      .expect(200);
    writeFileSync(thumbPath, tamperedBytes);
    const failed = await waitForUpload(
      runtimeDraft.body.id,
      (record) => record.status === "FAILED",
      "FAILED on runtime thumbnail checksum",
    );
    expect(failed.errorMessage).toMatch(/checksum/i);
    expect(failed.youtubeVideoId).toBeTruthy();
    expect(mockGoogle.state.thumbnails).toHaveLength(0);
    expect(mockGoogle.state.uploads).toHaveLength(1);
    const initsAfterFailure = mockGoogle.state.resumableInits.length;

    writeFileSync(thumbPath, thumbBytes);
    mockGoogle.config.uploadDelayMs = 0;
    await request(baseUrl)
      .post(`/api/uploads/${runtimeDraft.body.id}/approve`)
      .send({})
      .expect(200);
    const recovered = await waitForUpload(
      runtimeDraft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after restoring thumbnail",
    );
    expect(recovered.status, recovered.errorMessage ?? "").toBe("PUBLISHED");
    expect(recovered.youtubeVideoId).toBe(failed.youtubeVideoId);
    expect(mockGoogle.state.resumableInits).toHaveLength(initsAfterFailure);
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.thumbnails).toEqual([
      {
        videoId: failed.youtubeVideoId,
        contentType: "image/png",
        bytes: thumbBytes.length,
        checksum: sha256(thumbBytes),
      },
    ]);
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("serializes concurrent approvals and ignores stale runners after cancel and re-approval", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(1200);
    const fixture = await createExportFixture(videoBytes, "YT Concurrency");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({ accountId, videoExportId: fixture.exportId, title: "Concurrent approval" })
      .expect(201);
    const [first, second] = await Promise.all([
      request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}),
      request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}),
    ]);
    expect([first.status, second.status].sort((a, b) => a - b)).toEqual([200, 409]);
    const published = await waitForUpload(
      draft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after concurrent approval",
    );
    expect(published.status, published.errorMessage ?? "").toBe("PUBLISHED");
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.uploads).toHaveLength(1);

    const raceDraft = await request(baseUrl)
      .post("/api/uploads")
      .send({ accountId, videoExportId: fixture.exportId, title: "Race draft" })
      .expect(201);
    mockGoogle.config.uploadDelayMs = 500;
    await request(baseUrl).post(`/api/uploads/${raceDraft.body.id}/approve`).send({}).expect(200);
    await waitForUpload(
      raceDraft.body.id,
      (record) => record.status === "UPLOADING",
      "UPLOADING before cancel",
    );
    const cancelled = await request(baseUrl)
      .post(`/api/uploads/${raceDraft.body.id}/cancel`)
      .send({})
      .expect(200);
    expect(cancelled.body.status).toBe("CANCELLED");
    mockGoogle.config.uploadDelayMs = 0;
    await request(baseUrl).post(`/api/uploads/${raceDraft.body.id}/approve`).send({}).expect(200);
    await request(baseUrl)
      .patch(`/api/uploads/${raceDraft.body.id}`)
      .send({ title: "Hijacked" })
      .expect(409);
    const racePublished = await waitForUpload(
      raceDraft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after immediate re-approval",
    );
    expect(racePublished.status, racePublished.errorMessage ?? "").toBe("PUBLISHED");
    await sleep(700);
    const stillPublished = await request(baseUrl)
      .get(`/api/uploads/${raceDraft.body.id}`)
      .expect(200);
    expect(stillPublished.body).toMatchObject({
      status: "PUBLISHED",
      title: "Race draft",
    });
    expect(mockGoogle.state.uploads).toHaveLength(2);
    expect(mockGoogle.state.uploads.every((entry) => entry.checksum === fixture.checksum)).toBe(
      true,
    );
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("reconciles interrupted active uploads after an API restart and requires fresh approval", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(300_000);
    const fixture = await createExportFixture(videoBytes, "YT Restart");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({ accountId, videoExportId: fixture.exportId, title: "Restart recovery" })
      .expect(201);
    mockGoogle.config.uploadDelayMs = 500;
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    await waitForUpload(
      draft.body.id,
      (record) => record.status === "UPLOADING",
      "UPLOADING before restart",
    );
    await stopApiServer();
    mockGoogle.config.uploadDelayMs = 0;
    await startApiServer();

    const recovered = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    expect(recovered.body).toMatchObject({
      status: "FAILED",
      approvedAt: null,
      youtubeVideoId: null,
    });
    expect(recovered.body.errorMessage).toMatch(/restarted/i);
    expect(mockGoogle.state.uploads).toHaveLength(0);

    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const done = await waitForUpload(
      draft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after restart recovery",
    );
    expect(done.status, done.errorMessage ?? "").toBe("PUBLISHED");
    expect(done.youtubeVideoId).toBeTruthy();
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.uploads[0]?.checksum).toBe(fixture.checksum);
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("supports multiple connected channels, channel switching on drafts and clears deleted thumbnails", async () => {
    mockGoogle.reset();
    const defaultChannel = mockGoogle.config.channel ? { ...mockGoogle.config.channel } : null;
    try {
      mockGoogle.config.channel = {
        channelId: "UCauditMultiA",
        channelTitle: "Audit Channel A",
        avatarUrl: null,
      };
      const idA = await connectAccount();
      mockGoogle.config.channel = {
        channelId: "UCauditMultiB",
        channelTitle: "Audit Channel B",
        avatarUrl: "https://example.invalid/channel-b.png",
      };
      const idB = await connectAccount();
      expect(idA).not.toBe(idB);
      const accounts = await request(baseUrl).get("/api/youtube/accounts").expect(200);
      const rows = accounts.body as YoutubeAccountRecord[];
      expect(rows.map((row) => row.id)).toEqual(expect.arrayContaining([idA, idB]));
      expect(rows.find((row) => row.id === idA)).toMatchObject({
        channelTitle: "Audit Channel A",
        status: "CONNECTED",
      });
      expect(rows.find((row) => row.id === idB)).toMatchObject({
        channelTitle: "Audit Channel B",
        status: "CONNECTED",
      });
      assertNoIssuedTokens(accounts.text, "multi-account response");

      const videoBytes = makeVideoBytes(1200);
      const fixture = await createExportFixture(videoBytes, "YT Multi");
      const thumbBytes = pngFixture(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, 14);
      const thumb = await createExportedThumbnail(fixture.projectId, thumbBytes, "Multi Thumb");
      const draft = await request(baseUrl)
        .post("/api/uploads")
        .send({
          accountId: idA,
          videoExportId: fixture.exportId,
          thumbnailId: thumb.id,
          title: "Multi channel draft",
        })
        .expect(201);
      expect(draft.body.accountId).toBe(idA);
      const switched = await request(baseUrl)
        .patch(`/api/uploads/${draft.body.id}`)
        .send({ accountId: idB })
        .expect(200);
      expect(switched.body.accountId).toBe(idB);
      expect(switched.body.account).toMatchObject({
        id: idB,
        channelTitle: "Audit Channel B",
      });
      await request(baseUrl)
        .patch(`/api/uploads/${draft.body.id}`)
        .send({ accountId: "missing-account" })
        .expect(404);

      // Deleting a thumbnail record sets upload.thumbnailId to null via the FK.
      await dbClient.thumbnail.delete({ where: { id: thumb.id } });
      const afterThumbDelete = await request(baseUrl)
        .get(`/api/uploads/${draft.body.id}`)
        .expect(200);
      expect(afterThumbDelete.body).toMatchObject({
        thumbnailId: null,
        thumbnail: null,
        accountId: idB,
      });

      await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
      const done = await waitForUpload(
        draft.body.id,
        (record) => record.status === "PUBLISHED" || record.status === "FAILED",
        "PUBLISHED on switched channel",
      );
      expect(done.status, done.errorMessage ?? "").toBe("PUBLISHED");
      expect(done.accountId).toBe(idB);
      expect(mockGoogle.state.thumbnails).toHaveLength(0);
      expect(mockGoogle.state.uploads).toHaveLength(1);
      assertNoIssuedTokens(serverLog, "API logs");
    } finally {
      mockGoogle.config.channel = defaultChannel;
    }
  });
});

describe("Phase 10.1 reliability hardening regressions", () => {
  it("recovers a video accepted by YouTube before local persistence across a crash without uploading twice", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(1200);
    const fixture = await createExportFixture(videoBytes, "YT Crash Accept");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Accepted before crash",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.completeResponseDelayMs = 1500;
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    await waitForCondition(
      () => mockGoogle.state.uploads.length === 1,
      "Google accepted the final chunk",
    );
    const accepted = mockGoogle.state.uploads[0]!;
    await stopApiServer();
    mockGoogle.config.completeResponseDelayMs = 0;
    await startApiServer();

    const recovered = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    expect(recovered.body).toMatchObject({
      status: "FAILED",
      approvedAt: null,
      youtubeVideoId: accepted.videoId,
    });
    expect(recovered.body.progress).toBeGreaterThanOrEqual(90);
    expect(recovered.body.errorMessage).toMatch(/recovered from YouTube/i);
    const recoveredRow = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: { sessionUriEnc: true, sessionLastRequestEnd: true, sessionConfirmedOffset: true },
    });
    expect(recoveredRow).toEqual({
      sessionUriEnc: null,
      sessionLastRequestEnd: null,
      sessionConfirmedOffset: null,
    });
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.statusQueries).toBeGreaterThanOrEqual(1);

    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const finished = await waitForUpload(
      draft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after recovered id",
    );
    expect(finished.status, finished.errorMessage ?? "").toBe("PUBLISHED");
    expect(finished.youtubeVideoId).toBe(accepted.videoId);
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(serverLog).not.toContain("uploadType=resumable");
    expect(serverLog).not.toContain("mock-upload-");
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("resumes an incomplete resumable upload from YouTube's confirmed offset after a restart", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(600_000);
    const fixture = await createExportFixture(videoBytes, "YT Restart Mid");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Restart mid upload",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.uploadDelayMs = 700;
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    await waitForCondition(
      () => mockGoogle.state.uploadChunks.length >= 1,
      "first chunk stored by Google",
    );
    await stopApiServer();
    mockGoogle.config.uploadDelayMs = 0;
    await startApiServer();

    const recovered = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    expect(recovered.body).toMatchObject({
      status: "FAILED",
      approvedAt: null,
      youtubeVideoId: null,
    });
    expect(recovered.body.progress).toBeGreaterThan(0);
    expect(recovered.body.errorMessage).toMatch(/interrupted when the API restarted/i);
    expect(recovered.body.errorMessage).toMatch(/confirmed/i);
    const row = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: {
        sessionUriEnc: true,
        sessionConfirmedOffset: true,
        sessionLastRequestEnd: true,
        sessionApprovedAt: true,
      },
    });
    expect(row.sessionUriEnc?.startsWith("v2:default:")).toBe(true);
    expect(row.sessionUriEnc).not.toContain("http");
    expect(row.sessionConfirmedOffset).toBe(CHUNK_BYTES);
    expect(row.sessionLastRequestEnd).toBeNull();
    expect(row.sessionApprovedAt).not.toBeNull();

    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const finished = await waitForUpload(
      draft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after resumed upload",
    );
    expect(finished.status, finished.errorMessage ?? "").toBe("PUBLISHED");
    expect(finished.youtubeVideoId).toBe(mockGoogle.state.uploads[0]?.videoId);
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.uploads[0]?.checksum).toBe(fixture.checksum);
    expect(mockGoogle.state.uploadChunks.map((chunk) => chunk.start)).toEqual([
      0,
      CHUNK_BYTES,
      CHUNK_BYTES * 2,
    ]);
    expect(mockGoogle.state.uploadChunks.reduce((total, chunk) => total + chunk.bytes, 0)).toBe(
      videoBytes.length,
    );
    const afterRow = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: { sessionUriEnc: true, sessionConfirmedOffset: true },
    });
    expect(afterRow).toEqual({ sessionUriEnc: null, sessionConfirmedOffset: null });
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("discards an expired resumable session found after restart and starts one fresh upload", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(600_000);
    const fixture = await createExportFixture(videoBytes, "YT Restart Expired");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Expired session restart",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.uploadDelayMs = 700;
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    await waitForCondition(
      () => mockGoogle.state.uploadChunks.length >= 1,
      "first chunk stored before session expiry",
    );
    await stopApiServer();
    mockGoogle.config.uploadDelayMs = 0;
    mockGoogle.expireAllSessions();
    await startApiServer();

    const recovered = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    expect(recovered.body).toMatchObject({
      status: "FAILED",
      approvedAt: null,
      youtubeVideoId: null,
    });
    expect(recovered.body.errorMessage).toMatch(/expired or was not found/i);
    const row = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: {
        sessionUriEnc: true,
        sessionApprovedAt: true,
        sessionAccountId: true,
        sessionChecksum: true,
        sessionTotalBytes: true,
        sessionConfirmedOffset: true,
        sessionLastRequestEnd: true,
      },
    });
    expect(row).toEqual({
      sessionUriEnc: null,
      sessionApprovedAt: null,
      sessionAccountId: null,
      sessionChecksum: null,
      sessionTotalBytes: null,
      sessionConfirmedOffset: null,
      sessionLastRequestEnd: null,
    });

    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const finished = await waitForUpload(
      draft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after fresh session",
    );
    expect(finished.status, finished.errorMessage ?? "").toBe("PUBLISHED");
    expect(mockGoogle.state.resumableInits).toHaveLength(2);
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.uploads[0]?.checksum).toBe(fixture.checksum);
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("requires explicit reconciliation when a completed upload response was ambiguous and keeps recovery idempotent", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(1200);
    const fixture = await createExportFixture(videoBytes, "YT Ambiguous Final");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Ambiguous final response",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.completeResponseDelayMs = 1200;
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    await waitForCondition(
      () => mockGoogle.state.uploads.length === 1,
      "Google stored the final chunk",
    );
    await stopApiServer();
    mockGoogle.config.completeResponseDelayMs = 0;
    mockGoogle.config.statusQueryFailureOnce = "completionNoId";
    await startApiServer();

    const ambiguous = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    expect(ambiguous.body).toMatchObject({
      status: "RECONCILIATION_REQUIRED",
      approvedAt: null,
      youtubeVideoId: null,
    });
    expect(ambiguous.body.errorMessage).toMatch(/without returning a video id/i);
    expect(ambiguous.body.errorMessage).toMatch(/Check YouTube Studio/i);
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.uploads).toHaveLength(1);

    // A second recovery pass must not repeat queries or lose the manual gate.
    const queriesAfterFirstRecovery = mockGoogle.state.statusQueries;
    await stopApiServer();
    await startApiServer();
    const stillBlocked = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    expect(stillBlocked.body).toMatchObject({
      status: "RECONCILIATION_REQUIRED",
      youtubeVideoId: null,
    });
    expect(mockGoogle.state.statusQueries).toBe(queriesAfterFirstRecovery);

    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(409);
    await request(baseUrl)
      .patch(`/api/uploads/${draft.body.id}`)
      .send({ title: "Should be blocked" })
      .expect(409);
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/cancel`).send({}).expect(409);
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/reconcile`).send({}).expect(400);
    await request(baseUrl)
      .post(`/api/uploads/${draft.body.id}/reconcile`)
      .send({ confirmNoVideoCreated: false })
      .expect(400);

    const reconciled = await request(baseUrl)
      .post(`/api/uploads/${draft.body.id}/reconcile`)
      .send({ confirmNoVideoCreated: true })
      .expect(200);
    expect(reconciled.body).toMatchObject({
      status: "FAILED",
      approvedAt: null,
      youtubeVideoId: null,
    });
    expect(reconciled.body.errorMessage).toMatch(/reconciliation confirmed/i);
    await request(baseUrl)
      .post(`/api/uploads/${draft.body.id}/reconcile`)
      .send({ confirmNoVideoCreated: true })
      .expect(409);

    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const retried = await waitForUpload(
      draft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after reconciliation",
    );
    expect(retried.status, retried.errorMessage ?? "").toBe("PUBLISHED");
    expect(mockGoogle.state.resumableInits).toHaveLength(2);
    expect(mockGoogle.state.uploads).toHaveLength(2);

    // Reconciling is refused whenever a video id is already persisted.
    await dbClient.youTubeUpload.update({
      where: { id: draft.body.id },
      data: { status: "RECONCILIATION_REQUIRED" },
    });
    const hasVideo = await request(baseUrl)
      .post(`/api/uploads/${draft.body.id}/reconcile`)
      .send({ confirmNoVideoCreated: true })
      .expect(409);
    expect(hasVideo.body.message).toMatch(/already exists/i);
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("cancels after Google accepted the final chunk and re-queries instead of uploading a duplicate video", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(1200);
    const fixture = await createExportFixture(videoBytes, "YT Cancel Final");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Cancel after final accept",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.completeResponseDelayMs = 1200;
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    await waitForCondition(
      () => mockGoogle.state.uploads.length === 1,
      "Google accepted the final chunk before cancel",
    );
    const accepted = mockGoogle.state.uploads[0]!;
    const cancelled = await request(baseUrl)
      .post(`/api/uploads/${draft.body.id}/cancel`)
      .send({})
      .expect(200);
    expect(cancelled.body).toMatchObject({
      status: "CANCELLED",
      errorMessage: "Cancelled by user",
      youtubeVideoId: null,
    });
    const cancelledRow = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: { sessionUriEnc: true, sessionLastRequestEnd: true },
    });
    expect(cancelledRow.sessionUriEnc?.startsWith("v2:default:")).toBe(true);
    expect(cancelledRow.sessionLastRequestEnd).toBe(videoBytes.length - 1);

    await sleep(1400);
    const staleSettled = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    expect(staleSettled.body).toMatchObject({
      status: "CANCELLED",
      errorMessage: "Cancelled by user",
      youtubeVideoId: null,
    });

    mockGoogle.config.completeResponseDelayMs = 0;
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const finished = await waitForUpload(
      draft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after cancel final re-approval",
    );
    expect(finished.status, finished.errorMessage ?? "").toBe("PUBLISHED");
    expect(finished.youtubeVideoId).toBe(accepted.videoId);
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.statusQueries).toBeGreaterThanOrEqual(1);
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("edits failed uploads safely before and after video creation without creating duplicate videos", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(300_000);
    const fixture = await createExportFixture(videoBytes, "YT Metadata Fix");
    const thumb1Bytes = pngFixture(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, 21);
    const thumb1 = await createExportedThumbnail(fixture.projectId, thumb1Bytes, "Fix Thumb 1");
    const thumb2Bytes = pngFixture(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, 22);
    const thumb2 = await createExportedThumbnail(fixture.projectId, thumb2Bytes, "Fix Thumb 2");

    // Before any video exists: a FAILED upload is editable and needs fresh approval.
    const beforeDraft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        thumbnailId: thumb1.id,
        playlistId: "PL_ONE",
        title: "Before video failure",
      })
      .expect(201);
    mockGoogle.config.quotaExceeded = true;
    await request(baseUrl).post(`/api/uploads/${beforeDraft.body.id}/approve`).send({}).expect(200);
    const beforeFailed = await waitForUpload(
      beforeDraft.body.id,
      (record) => record.status === "FAILED",
      "FAILED before video creation",
    );
    expect(beforeFailed.youtubeVideoId).toBeNull();
    mockGoogle.config.quotaExceeded = false;
    const editedBefore = await request(baseUrl)
      .patch(`/api/uploads/${beforeDraft.body.id}`)
      .send({
        title: "Edited before video",
        description: "Updated description",
        tags: ["edited", "tag"],
        privacyStatus: "unlisted",
        playlistId: "PL_TWO",
        thumbnailId: thumb2.id,
      })
      .expect(200);
    expect(editedBefore.body).toMatchObject({
      status: "DRAFT",
      approvedAt: null,
      errorMessage: null,
      progress: 0,
      youtubeVideoId: null,
      title: "Edited before video",
      description: "Updated description",
      tags: ["edited", "tag"],
      privacyStatus: "unlisted",
      playlistId: "PL_TWO",
      thumbnailId: thumb2.id,
    });
    const beforeRow = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: beforeDraft.body.id },
      select: { sessionUriEnc: true, sessionApprovedAt: true, sessionLastRequestEnd: true },
    });
    expect(beforeRow).toEqual({
      sessionUriEnc: null,
      sessionApprovedAt: null,
      sessionLastRequestEnd: null,
    });
    await request(baseUrl).post(`/api/uploads/${beforeDraft.body.id}/approve`).send({}).expect(200);
    const beforeDone = await waitForUpload(
      beforeDraft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after editing before video",
    );
    expect(beforeDone.status, beforeDone.errorMessage ?? "").toBe("PUBLISHED");
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.resumableInits[0]?.metadata).toMatchObject({
      snippet: {
        title: "Edited before video",
        description: "Updated description",
        tags: ["edited", "tag"],
      },
      status: { privacyStatus: "unlisted" },
    });
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.uploadChunks.reduce((sum, chunk) => sum + chunk.bytes, 0)).toBe(
      videoBytes.length,
    );

    // After video creation: only thumbnail and playlist are editable; a retry
    // must reuse the existing YouTube video id and skip the upload stage.
    const afterDraft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        thumbnailId: thumb1.id,
        playlistId: "PL_ONE",
        title: "After video failure",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.thumbnailFailure = "forbidden";
    await request(baseUrl).post(`/api/uploads/${afterDraft.body.id}/approve`).send({}).expect(200);
    const afterFailed = await waitForUpload(
      afterDraft.body.id,
      (record) => record.status === "FAILED",
      "FAILED after video creation",
    );
    expect(afterFailed.youtubeVideoId).toBeTruthy();
    const videoId = afterFailed.youtubeVideoId!;
    expect(mockGoogle.state.resumableInits).toHaveLength(2);
    expect(mockGoogle.state.uploads).toHaveLength(2);

    const blockedTitle = await request(baseUrl)
      .patch(`/api/uploads/${afterDraft.body.id}`)
      .send({ title: "Changed after upload" })
      .expect(409);
    expect(blockedTitle.body.message).toMatch(/video already exists/i);
    expect(blockedTitle.body.message).toMatch(/title/);
    const blockedPrivacy = await request(baseUrl)
      .patch(`/api/uploads/${afterDraft.body.id}`)
      .send({ privacyStatus: "private" })
      .expect(409);
    expect(blockedPrivacy.body.message).toMatch(/privacy/);
    const blockedSchedule = await request(baseUrl)
      .patch(`/api/uploads/${afterDraft.body.id}`)
      .send({
        privacyStatus: "private",
        publishAt: new Date(Date.now() + 3600_000).toISOString(),
      })
      .expect(409);
    expect(blockedSchedule.body.message).toMatch(/privacy|schedule/);
    const afterStillFailed = await request(baseUrl)
      .get(`/api/uploads/${afterDraft.body.id}`)
      .expect(200);
    expect(afterStillFailed.body).toMatchObject({
      status: "FAILED",
      title: "After video failure",
      privacyStatus: "unlisted",
      youtubeVideoId: videoId,
    });

    const editedAfter = await request(baseUrl)
      .patch(`/api/uploads/${afterDraft.body.id}`)
      .send({
        title: "After video failure",
        thumbnailId: thumb2.id,
        playlistId: "PL_TWO",
      })
      .expect(200);
    expect(editedAfter.body).toMatchObject({
      status: "DRAFT",
      approvedAt: null,
      errorMessage: null,
      youtubeVideoId: videoId,
      thumbnailId: thumb2.id,
      playlistId: "PL_TWO",
    });
    expect(editedAfter.body.progress).toBeGreaterThanOrEqual(90);
    const afterRow = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: afterDraft.body.id },
      select: {
        sessionUriEnc: true,
        sessionApprovedAt: true,
        thumbnailAppliedChecksum: true,
        playlistAppliedId: true,
      },
    });
    expect(afterRow).toEqual({
      sessionUriEnc: null,
      sessionApprovedAt: null,
      thumbnailAppliedChecksum: null,
      playlistAppliedId: null,
    });

    // Edited thumbnail files are checksum-validated again at approval.
    const thumb2Row = await dbClient.thumbnail.findUniqueOrThrow({
      where: { id: thumb2.id },
      select: { exportPath: true },
    });
    if (!thumb2Row.exportPath) {
      throw new Error("Edited thumbnail has no stored path");
    }
    const thumb2Path = path.join(storageRoot, ...thumb2Row.exportPath.split("/"));
    const tampered = pngFixture(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, 99);
    writeFileSync(thumb2Path, tampered);
    const rejectedTamper = await request(baseUrl)
      .post(`/api/uploads/${afterDraft.body.id}/approve`)
      .send({})
      .expect(400);
    expect(rejectedTamper.body.message).toMatch(/checksum/i);
    const stillDraft = await request(baseUrl).get(`/api/uploads/${afterDraft.body.id}`).expect(200);
    expect(stillDraft.body).toMatchObject({
      status: "DRAFT",
      youtubeVideoId: videoId,
      approvedAt: null,
    });
    expect(mockGoogle.state.resumableInits).toHaveLength(2);
    expect(mockGoogle.state.uploads).toHaveLength(2);

    writeFileSync(thumb2Path, thumb2Bytes);
    mockGoogle.config.thumbnailFailure = null;
    await request(baseUrl).post(`/api/uploads/${afterDraft.body.id}/approve`).send({}).expect(200);
    const afterDone = await waitForUpload(
      afterDraft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after editing after video",
    );
    expect(afterDone.status, afterDone.errorMessage ?? "").toBe("PUBLISHED");
    expect(afterDone.youtubeVideoId).toBe(videoId);
    expect(mockGoogle.state.resumableInits).toHaveLength(2);
    expect(mockGoogle.state.uploads).toHaveLength(2);
    expect(mockGoogle.state.thumbnails).toEqual([
      {
        videoId: beforeDone.youtubeVideoId,
        contentType: "image/png",
        bytes: thumb2Bytes.length,
        checksum: sha256(thumb2Bytes),
      },
      {
        videoId,
        contentType: "image/png",
        bytes: thumb2Bytes.length,
        checksum: sha256(thumb2Bytes),
      },
    ]);
    expect(mockGoogle.state.playlistItems).toEqual([
      { playlistId: "PL_TWO", videoId: beforeDone.youtubeVideoId, kind: "youtube#video" },
      { playlistId: "PL_TWO", videoId, kind: "youtube#video" },
    ]);
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("recovers a crash before any upload bytes are sent and starts a fresh session only after re-approval", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(600_000);
    const fixture = await createExportFixture(videoBytes, "YT Crash Before Chunk");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Crash before chunk",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.initResponseDelayMs = 1500;
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    await waitForCondition(
      () => mockGoogle.state.resumableInits.length === 1,
      "resumable session init in flight",
    );
    const beforeRestart = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: {
        status: true,
        sessionUriEnc: true,
        sessionApprovedAt: true,
        sessionConfirmedOffset: true,
        sessionLastRequestEnd: true,
      },
    });
    expect(beforeRestart.status).toBe("UPLOADING");
    expect(beforeRestart.sessionUriEnc).toBeNull();
    expect(beforeRestart.sessionApprovedAt).not.toBeNull();
    expect(beforeRestart.sessionConfirmedOffset).toBe(0);
    expect(beforeRestart.sessionLastRequestEnd).toBeNull();
    await stopApiServer();
    mockGoogle.config.initResponseDelayMs = 0;
    await startApiServer();

    const recovered = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    expect(recovered.body).toMatchObject({
      status: "FAILED",
      approvedAt: null,
      youtubeVideoId: null,
      progress: 0,
    });
    expect(recovered.body.errorMessage).toMatch(/before any video bytes were sent/i);
    const clearedRow = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: {
        sessionUriEnc: true,
        sessionApprovedAt: true,
        sessionAccountId: true,
        sessionChecksum: true,
        sessionTotalBytes: true,
        sessionConfirmedOffset: true,
        sessionLastRequestEnd: true,
      },
    });
    expect(clearedRow).toEqual({
      sessionUriEnc: null,
      sessionApprovedAt: null,
      sessionAccountId: null,
      sessionChecksum: null,
      sessionTotalBytes: null,
      sessionConfirmedOffset: null,
      sessionLastRequestEnd: null,
    });
    expect(mockGoogle.state.uploadChunks).toHaveLength(0);
    expect(mockGoogle.state.uploads).toHaveLength(0);
    expect(mockGoogle.state.statusQueries).toBe(0);

    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const finished = await waitForUpload(
      draft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after crash before chunk",
    );
    expect(finished.status, finished.errorMessage ?? "").toBe("PUBLISHED");
    expect(finished.youtubeVideoId).toBe(mockGoogle.state.uploads[0]?.videoId);
    expect(mockGoogle.state.resumableInits).toHaveLength(2);
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.uploads[0]?.checksum).toBe(fixture.checksum);
    expect(mockGoogle.state.uploadChunks.map((chunk) => [chunk.start, chunk.end])).toEqual([
      [0, CHUNK_BYTES - 1],
      [CHUNK_BYTES, CHUNK_BYTES * 2 - 1],
      [CHUNK_BYTES * 2, videoBytes.length - 1],
    ]);
    expect(
      mockGoogle.state.uploadChunks.every(
        (chunk) =>
          chunk.totalBytes === videoBytes.length &&
          chunk.uploadId === mockGoogle.state.resumableInits[1]?.uploadId,
      ),
    ).toBe(true);
    expect(mockGoogle.state.uploadChunks.reduce((total, chunk) => total + chunk.bytes, 0)).toBe(
      videoBytes.length,
    );
    const finalRow = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: {
        status: true,
        sessionUriEnc: true,
        sessionConfirmedOffset: true,
        sessionLastRequestEnd: true,
      },
    });
    expect(finalRow).toEqual({
      status: "PUBLISHED",
      sessionUriEnc: null,
      sessionConfirmedOffset: null,
      sessionLastRequestEnd: null,
    });
    expect(serverLog).not.toContain("uploadType=resumable");
    expect(serverLog).not.toContain("mock-upload-");
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("resumes after a crash with an unacknowledged chunk without skipping or duplicating bytes", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(600_000);
    const fixture = await createExportFixture(videoBytes, "YT Crash Chunk Response");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Crash before chunk response",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.chunkResponseDelayMs = 1500;
    mockGoogle.config.chunkResponseDelayAt = 0;
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    await waitForCondition(
      () => mockGoogle.state.uploadChunks.length === 1,
      "first chunk stored before response",
    );
    const inFlight = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: {
        status: true,
        sessionUriEnc: true,
        sessionConfirmedOffset: true,
        sessionLastRequestEnd: true,
      },
    });
    expect(inFlight.status).toBe("UPLOADING");
    expect(inFlight.sessionUriEnc?.startsWith("v2:default:")).toBe(true);
    expect(inFlight.sessionUriEnc).not.toContain("http");
    expect(inFlight.sessionConfirmedOffset).toBe(0);
    expect(inFlight.sessionLastRequestEnd).toBe(CHUNK_BYTES - 1);
    await stopApiServer();
    mockGoogle.config.chunkResponseDelayMs = 0;
    mockGoogle.config.chunkResponseDelayAt = null;
    await startApiServer();

    const recovered = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    expect(recovered.body).toMatchObject({
      status: "FAILED",
      approvedAt: null,
      youtubeVideoId: null,
    });
    expect(recovered.body.progress).toBeGreaterThan(0);
    expect(recovered.body.errorMessage).toMatch(/interrupted when the API restarted/i);
    expect(recovered.body.errorMessage).toContain(
      `YouTube confirmed ${CHUNK_BYTES} of ${videoBytes.length} bytes`,
    );
    const row = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: {
        sessionUriEnc: true,
        sessionConfirmedOffset: true,
        sessionLastRequestEnd: true,
      },
    });
    expect(row.sessionUriEnc?.startsWith("v2:default:")).toBe(true);
    expect(row.sessionConfirmedOffset).toBe(CHUNK_BYTES);
    expect(row.sessionLastRequestEnd).toBeNull();
    expect(mockGoogle.state.statusQueries).toBeGreaterThanOrEqual(1);

    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const finished = await waitForUpload(
      draft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after unacknowledged chunk recovery",
    );
    expect(finished.status, finished.errorMessage ?? "").toBe("PUBLISHED");
    expect(finished.youtubeVideoId).toBe(mockGoogle.state.uploads[0]?.videoId);
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.uploads[0]?.checksum).toBe(fixture.checksum);
    expect(mockGoogle.state.uploadChunks.map((chunk) => [chunk.start, chunk.end])).toEqual([
      [0, CHUNK_BYTES - 1],
      [CHUNK_BYTES, CHUNK_BYTES * 2 - 1],
      [CHUNK_BYTES * 2, videoBytes.length - 1],
    ]);
    expect(mockGoogle.state.uploadChunks.reduce((total, chunk) => total + chunk.bytes, 0)).toBe(
      videoBytes.length,
    );
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("resumes from Google's committed offset after a crash between 308 receipt and offset persistence", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(600_000);
    const fixture = await createExportFixture(videoBytes, "YT Crash Offset Persist");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Crash before offset persistence",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.chunkResponseDelayMs = 1500;
    mockGoogle.config.chunkResponseDelayAt = 1;
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    await waitForCondition(
      () => mockGoogle.state.uploadChunks.length === 2,
      "second chunk stored before response",
    );
    const committed = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: {
        status: true,
        sessionUriEnc: true,
        sessionConfirmedOffset: true,
        sessionLastRequestEnd: true,
      },
    });
    expect(committed.status).toBe("UPLOADING");
    expect(committed.sessionUriEnc?.startsWith("v2:default:")).toBe(true);
    expect(committed.sessionConfirmedOffset).toBe(CHUNK_BYTES);
    expect(committed.sessionLastRequestEnd).toBe(CHUNK_BYTES * 2 - 1);
    await stopApiServer();
    mockGoogle.config.chunkResponseDelayMs = 0;
    mockGoogle.config.chunkResponseDelayAt = null;
    await startApiServer();

    const recovered = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    expect(recovered.body).toMatchObject({
      status: "FAILED",
      approvedAt: null,
      youtubeVideoId: null,
    });
    expect(recovered.body.errorMessage).toMatch(/interrupted when the API restarted/i);
    expect(recovered.body.errorMessage).toContain(
      `YouTube confirmed ${CHUNK_BYTES * 2} of ${videoBytes.length} bytes`,
    );
    const row = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: {
        sessionUriEnc: true,
        sessionConfirmedOffset: true,
        sessionLastRequestEnd: true,
      },
    });
    expect(row.sessionUriEnc?.startsWith("v2:default:")).toBe(true);
    expect(row.sessionConfirmedOffset).toBe(CHUNK_BYTES * 2);
    expect(row.sessionLastRequestEnd).toBeNull();
    expect(mockGoogle.state.statusQueries).toBeGreaterThanOrEqual(1);

    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const finished = await waitForUpload(
      draft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after offset recovery",
    );
    expect(finished.status, finished.errorMessage ?? "").toBe("PUBLISHED");
    expect(finished.youtubeVideoId).toBe(mockGoogle.state.uploads[0]?.videoId);
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.uploads[0]?.checksum).toBe(fixture.checksum);
    expect(mockGoogle.state.uploadChunks.map((chunk) => [chunk.start, chunk.end])).toEqual([
      [0, CHUNK_BYTES - 1],
      [CHUNK_BYTES, CHUNK_BYTES * 2 - 1],
      [CHUNK_BYTES * 2, videoBytes.length - 1],
    ]);
    expect(mockGoogle.state.uploadChunks.reduce((total, chunk) => total + chunk.bytes, 0)).toBe(
      videoBytes.length,
    );
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("recovers a crash during thumbnail upload without uploading the video again", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(300_000);
    const fixture = await createExportFixture(videoBytes, "YT Crash Thumbnail");
    const thumbBytes = pngFixture(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, 31);
    const thumb = await createExportedThumbnail(fixture.projectId, thumbBytes, "Crash Thumb");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        thumbnailId: thumb.id,
        title: "Crash during thumbnail",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.thumbnailResponseDelayMs = 1500;
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    await waitForCondition(
      () => mockGoogle.state.uploads.length === 1 && mockGoogle.state.thumbnails.length === 1,
      "thumbnail stored before response",
    );
    const videoId = mockGoogle.state.uploads[0]!.videoId;
    const processing = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: {
        status: true,
        youtubeVideoId: true,
        thumbnailAppliedChecksum: true,
        playlistAppliedId: true,
        sessionUriEnc: true,
      },
    });
    expect(processing).toEqual({
      status: "PROCESSING",
      youtubeVideoId: videoId,
      thumbnailAppliedChecksum: null,
      playlistAppliedId: null,
      sessionUriEnc: null,
    });
    await stopApiServer();
    mockGoogle.config.thumbnailResponseDelayMs = 0;
    await startApiServer();

    const recovered = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    expect(recovered.body).toMatchObject({
      status: "FAILED",
      approvedAt: null,
      youtubeVideoId: videoId,
    });
    expect(recovered.body.errorMessage).toMatch(/restarted while finishing the upload/i);
    expect(recovered.body.errorMessage).toMatch(/video already exists/i);
    const recoveredRow = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: { thumbnailAppliedChecksum: true, playlistAppliedId: true },
    });
    expect(recoveredRow).toEqual({ thumbnailAppliedChecksum: null, playlistAppliedId: null });

    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const finished = await waitForUpload(
      draft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after thumbnail crash",
    );
    expect(finished.status, finished.errorMessage ?? "").toBe("PUBLISHED");
    expect(finished.youtubeVideoId).toBe(videoId);
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.uploads[0]?.checksum).toBe(fixture.checksum);
    expect(mockGoogle.state.uploadChunks.map((chunk) => [chunk.start, chunk.end])).toEqual([
      [0, CHUNK_BYTES - 1],
      [CHUNK_BYTES, videoBytes.length - 1],
    ]);
    expect(mockGoogle.state.uploadChunks.reduce((total, chunk) => total + chunk.bytes, 0)).toBe(
      videoBytes.length,
    );
    const expectedThumb = {
      videoId,
      contentType: "image/png",
      bytes: thumbBytes.length,
      checksum: sha256(thumbBytes),
    };
    expect(mockGoogle.state.thumbnails).toEqual([expectedThumb, expectedThumb]);
    const finalRow = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: {
        status: true,
        thumbnailAppliedChecksum: true,
        playlistAppliedId: true,
        sessionUriEnc: true,
      },
    });
    expect(finalRow).toEqual({
      status: "PUBLISHED",
      thumbnailAppliedChecksum: expectedThumb.checksum,
      playlistAppliedId: null,
      sessionUriEnc: null,
    });
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("recovers a crash during playlist insertion without duplicating the playlist item", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(300_000);
    const fixture = await createExportFixture(videoBytes, "YT Crash Playlist");
    const thumbBytes = pngFixture(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, 32);
    const thumb = await createExportedThumbnail(fixture.projectId, thumbBytes, "Playlist Thumb");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        thumbnailId: thumb.id,
        playlistId: "PL_CRASH",
        title: "Crash during playlist",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.playlistResponseDelayMs = 1500;
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    await waitForCondition(
      () =>
        mockGoogle.state.uploads.length === 1 &&
        mockGoogle.state.thumbnails.length === 1 &&
        mockGoogle.state.playlistItems.length === 1,
      "playlist item stored before response",
    );
    const videoId = mockGoogle.state.uploads[0]!.videoId;
    const processing = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: {
        status: true,
        youtubeVideoId: true,
        thumbnailAppliedChecksum: true,
        playlistAppliedId: true,
        sessionUriEnc: true,
      },
    });
    expect(processing).toEqual({
      status: "PROCESSING",
      youtubeVideoId: videoId,
      thumbnailAppliedChecksum: thumb.checksum,
      playlistAppliedId: null,
      sessionUriEnc: null,
    });
    expect(mockGoogle.state.playlistItems).toEqual([
      { playlistId: "PL_CRASH", videoId, kind: "youtube#video" },
    ]);
    await stopApiServer();
    mockGoogle.config.playlistResponseDelayMs = 0;
    await startApiServer();

    const recovered = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    expect(recovered.body).toMatchObject({
      status: "FAILED",
      approvedAt: null,
      youtubeVideoId: videoId,
    });
    expect(recovered.body.errorMessage).toMatch(/video already exists/i);
    const recoveredRow = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: { thumbnailAppliedChecksum: true, playlistAppliedId: true },
    });
    expect(recoveredRow).toEqual({
      thumbnailAppliedChecksum: thumb.checksum,
      playlistAppliedId: null,
    });

    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const finished = await waitForUpload(
      draft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after playlist crash",
    );
    expect(finished.status, finished.errorMessage ?? "").toBe("PUBLISHED");
    expect(finished.youtubeVideoId).toBe(videoId);
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.uploads[0]?.checksum).toBe(fixture.checksum);
    expect(mockGoogle.state.uploadChunks.map((chunk) => [chunk.start, chunk.end])).toEqual([
      [0, CHUNK_BYTES - 1],
      [CHUNK_BYTES, videoBytes.length - 1],
    ]);
    expect(mockGoogle.state.uploadChunks.reduce((total, chunk) => total + chunk.bytes, 0)).toBe(
      videoBytes.length,
    );
    expect(mockGoogle.state.thumbnails).toEqual([
      {
        videoId,
        contentType: "image/png",
        bytes: thumbBytes.length,
        checksum: sha256(thumbBytes),
      },
    ]);
    expect(mockGoogle.state.playlistItems).toEqual([
      { playlistId: "PL_CRASH", videoId, kind: "youtube#video" },
    ]);
    expect(mockGoogle.state.playlistListQueries).toBeGreaterThanOrEqual(1);
    const finalRow = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: {
        status: true,
        thumbnailAppliedChecksum: true,
        playlistAppliedId: true,
        sessionUriEnc: true,
        sessionConfirmedOffset: true,
        sessionLastRequestEnd: true,
      },
    });
    expect(finalRow).toEqual({
      status: "PUBLISHED",
      thumbnailAppliedChecksum: thumb.checksum,
      playlistAppliedId: "PL_CRASH",
      sessionUriEnc: null,
      sessionConfirmedOffset: null,
      sessionLastRequestEnd: null,
    });
    expect(serverLog).not.toContain("mock-upload-");
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("sanitizes echoed resumable session URLs in upload errors, API responses and logs", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(600_000);
    const fixture = await createExportFixture(videoBytes, "YT Session Echo Chunk");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Echoed session URL chunk",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.echoSessionUrlOnce = "chunk";
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const failed = await waitForUpload(
      draft.body.id,
      (record) => record.status === "FAILED",
      "FAILED with sanitized session URL",
    );
    expect(failed.youtubeVideoId).toBeNull();
    expect(failed.errorMessage).toMatch(/\[upload-session\]/);
    expect(failed.errorMessage).not.toContain("mock-upload-");
    expect(failed.errorMessage).not.toContain("uploadType=resumable");
    expect(failed).not.toHaveProperty("sessionUriEnc");
    expect(failed).not.toHaveProperty("sessionApprovedAt");
    expect(failed).not.toHaveProperty("sessionConfirmedOffset");
    const detail = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    const list = await request(baseUrl).get("/api/uploads").expect(200);
    for (const text of [JSON.stringify(detail.body), JSON.stringify(list.body)]) {
      expect(text).not.toContain("uploadType=resumable");
      expect(text).not.toContain("mock-upload-");
      expect(text).not.toContain("sessionUriEnc");
    }
    const row = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: {
        errorMessage: true,
        sessionUriEnc: true,
        sessionApprovedAt: true,
        sessionAccountId: true,
        sessionChecksum: true,
        sessionTotalBytes: true,
        sessionConfirmedOffset: true,
        sessionLastRequestEnd: true,
      },
    });
    expect(row.errorMessage).toMatch(/\[upload-session\]/);
    expect(row.errorMessage).not.toContain("mock-upload-");
    expect(row.errorMessage).not.toContain("uploadType=resumable");
    expect(row.sessionUriEnc?.startsWith("v2:default:")).toBe(true);
    expect(row.sessionUriEnc).not.toContain("http");
    expect(row.sessionApprovedAt).not.toBeNull();
    expect(row.sessionAccountId).toBe(accountId);
    expect(row.sessionChecksum).toBe(fixture.checksum);
    expect(row.sessionTotalBytes).toBe(videoBytes.length);
    expect(row.sessionConfirmedOffset).toBe(0);
    expect(row.sessionLastRequestEnd).toBeNull();
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.uploadChunks).toHaveLength(0);
    expect(mockGoogle.state.uploads).toHaveLength(0);
    expect(serverLog).not.toContain("uploadType=resumable");
    expect(serverLog).not.toContain("mock-upload-");
    assertNoIssuedTokens(serverLog, "API logs");

    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const finished = await waitForUpload(
      draft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after sanitized chunk error retry",
    );
    expect(finished.status, finished.errorMessage ?? "").toBe("PUBLISHED");
    expect(finished.youtubeVideoId).toBe(mockGoogle.state.uploads[0]?.videoId);
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.uploads[0]?.checksum).toBe(fixture.checksum);
    expect(mockGoogle.state.uploadChunks.map((chunk) => chunk.start)).toEqual([
      0,
      CHUNK_BYTES,
      CHUNK_BYTES * 2,
    ]);
    expect(mockGoogle.state.uploadChunks.reduce((total, chunk) => total + chunk.bytes, 0)).toBe(
      videoBytes.length,
    );
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("sanitizes resumable session URLs returned by recovery status queries", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(600_000);
    const fixture = await createExportFixture(videoBytes, "YT Session Echo Status");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Echoed session URL status",
        privacyStatus: "unlisted",
      })
      .expect(201);
    mockGoogle.config.uploadDelayMs = 700;
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    await waitForCondition(
      () => mockGoogle.state.uploadChunks.length >= 1,
      "first chunk stored before status echo restart",
    );
    await stopApiServer();
    mockGoogle.config.uploadDelayMs = 0;
    mockGoogle.config.echoSessionUrlOnce = "status";
    await startApiServer();

    const recovered = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    expect(recovered.body).toMatchObject({
      status: "FAILED",
      approvedAt: null,
      youtubeVideoId: null,
    });
    expect(recovered.body.errorMessage).toMatch(/\[upload-session\]/);
    expect(recovered.body.errorMessage).not.toContain("mock-upload-");
    expect(recovered.body.errorMessage).not.toContain("uploadType=resumable");
    expect(recovered.body).not.toHaveProperty("sessionUriEnc");
    const row = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: { errorMessage: true, sessionUriEnc: true, sessionApprovedAt: true },
    });
    expect(row.errorMessage).toMatch(/\[upload-session\]/);
    expect(row.errorMessage).not.toContain("mock-upload-");
    expect(row.errorMessage).not.toContain("uploadType=resumable");
    expect(row.sessionUriEnc?.startsWith("v2:default:")).toBe(true);
    expect(row.sessionUriEnc).not.toContain("http");
    expect(row.sessionApprovedAt).not.toBeNull();
    expect(mockGoogle.state.statusQueries).toBeGreaterThanOrEqual(1);
    expect(serverLog).not.toContain("uploadType=resumable");
    expect(serverLog).not.toContain("mock-upload-");
    assertNoIssuedTokens(serverLog, "API logs");

    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    const finished = await waitForUpload(
      draft.body.id,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after sanitized status error retry",
    );
    expect(finished.status, finished.errorMessage ?? "").toBe("PUBLISHED");
    expect(finished.youtubeVideoId).toBe(mockGoogle.state.uploads[0]?.videoId);
    expect(mockGoogle.state.resumableInits).toHaveLength(1);
    expect(mockGoogle.state.uploads).toHaveLength(1);
    expect(mockGoogle.state.uploads[0]?.checksum).toBe(fixture.checksum);
    expect(mockGoogle.state.uploadChunks.map((chunk) => chunk.start)).toEqual([
      0,
      CHUNK_BYTES,
      CHUNK_BYTES * 2,
    ]);
    expect(mockGoogle.state.uploadChunks.reduce((total, chunk) => total + chunk.bytes, 0)).toBe(
      videoBytes.length,
    );
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("does not resurrect a disconnected account when an in-flight token refresh completes", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const videoBytes = makeVideoBytes(1200);
    const fixture = await createExportFixture(videoBytes, "YT Disconnect Refresh Race");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Disconnect during token refresh",
        privacyStatus: "unlisted",
      })
      .expect(201);
    await dbClient.youTubeAccount.update({
      where: { id: accountId },
      data: { tokenExpiresAt: new Date(0) },
    });
    mockGoogle.config.refreshDelayMs = 800;
    await request(baseUrl).post(`/api/uploads/${draft.body.id}/approve`).send({}).expect(200);
    await waitForCondition(
      () => mockGoogle.state.refreshRequests.length >= 1,
      "token refresh in flight",
    );
    const disconnected = await request(baseUrl)
      .delete(`/api/youtube/accounts/${accountId}`)
      .expect(200);
    expect(disconnected.body.ok).toBe(true);
    expect(disconnected.body.account.status).toBe("REVOKED");
    const afterDisconnect = await dbClient.youTubeAccount.findUniqueOrThrow({
      where: { id: accountId },
      select: {
        status: true,
        accessTokenEnc: true,
        refreshTokenEnc: true,
        tokenExpiresAt: true,
      },
    });
    expect(afterDisconnect).toEqual({
      status: "REVOKED",
      accessTokenEnc: "",
      refreshTokenEnc: "",
      tokenExpiresAt: new Date(0),
    });
    await sleep(1200);
    const afterRefresh = await dbClient.youTubeAccount.findUniqueOrThrow({
      where: { id: accountId },
      select: {
        status: true,
        accessTokenEnc: true,
        refreshTokenEnc: true,
        tokenExpiresAt: true,
      },
    });
    expect(afterRefresh).toEqual(afterDisconnect);
    const cancelled = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    expect(cancelled.body).toMatchObject({
      status: "CANCELLED",
      errorMessage: "Cancelled because the YouTube account was disconnected.",
      youtubeVideoId: null,
    });
    expect(mockGoogle.state.refreshRequests).toHaveLength(1);
    expect(mockGoogle.state.resumableInits).toHaveLength(0);
    expect(mockGoogle.state.uploadChunks).toHaveLength(0);
    expect(mockGoogle.state.uploads).toHaveLength(0);
    expect(serverLog).not.toContain("mock-upload-");
    assertNoIssuedTokens(serverLog, "API logs");
  });

  it("does not revive an upload cancelled while approval is validating the export", async () => {
    mockGoogle.reset();
    const accountId = await connectAccount();
    const largeBytes = Buffer.alloc(96 * 1024 * 1024, 0x5a);
    const fixture = await createExportFixture(largeBytes, "YT Approve Cancel Race");
    const draft = await request(baseUrl)
      .post("/api/uploads")
      .send({
        accountId,
        videoExportId: fixture.exportId,
        title: "Approve cancel race",
        privacyStatus: "unlisted",
      })
      .expect(201);
    const approvePromise = request(baseUrl)
      .post(`/api/uploads/${draft.body.id}/approve`)
      .send({})
      .then((response) => response);
    await sleep(20);
    const cancelled = await request(baseUrl)
      .post(`/api/uploads/${draft.body.id}/cancel`)
      .send({})
      .expect(200);
    expect(cancelled.body.status).toBe("CANCELLED");
    const approveResponse = await approvePromise;
    expect(approveResponse.status).toBe(409);
    expect(approveResponse.body.message).toMatch(/changed state while approving/i);
    const finalRecord = await request(baseUrl).get(`/api/uploads/${draft.body.id}`).expect(200);
    expect(finalRecord.body).toMatchObject({
      status: "CANCELLED",
      approvedAt: null,
      youtubeVideoId: null,
      errorMessage: "Cancelled by user",
    });
    await sleep(250);
    const finalRow = await dbClient.youTubeUpload.findUniqueOrThrow({
      where: { id: draft.body.id },
      select: {
        status: true,
        approvedAt: true,
        sessionUriEnc: true,
        sessionLastRequestEnd: true,
      },
    });
    expect(finalRow).toEqual({
      status: "CANCELLED",
      approvedAt: null,
      sessionUriEnc: null,
      sessionLastRequestEnd: null,
    });
    expect(mockGoogle.state.resumableInits).toHaveLength(0);
    expect(mockGoogle.state.uploadChunks).toHaveLength(0);
    expect(mockGoogle.state.uploads).toHaveLength(0);
    assertNoIssuedTokens(serverLog, "API logs");
  });
});
