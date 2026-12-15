import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Page,
} from "@playwright/test";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  COUNTRIES,
  THUMBNAIL_HEIGHT,
  THUMBNAIL_WIDTH,
  createTrackSegment,
  type TrackSegment,
} from "@marble-studio/shared-types";

const API_ORIGIN = "http://127.0.0.1:4400";
const MOCK_ORIGIN = "http://127.0.0.1:4410";
const STORAGE_ROOT = resolve(process.cwd(), "storage");
const WORKER_TOKEN = "e2e-worker-token-marble-studio-phase10";
const E2E_ENCRYPTION_KEY = Buffer.alloc(32, 0x5a).toString("base64");
const CHUNK_BYTES = 262_144;
const VIDEO_BYTES = 600_000;
const GOOGLE_CLIENT_ID = "test-google-client-id";
const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/youtube",
];

interface VideoExportFixture {
  projectId: string;
  projectName: string;
  raceId: string;
  raceName: string;
  exportId: string;
  jobId: string;
  relativePath: string;
  bytes: number;
  checksum: string;
}

interface ThumbnailFixture {
  id: string;
  name: string;
  bytes: number;
  checksum: string;
}

interface YouTubeAccountRecord {
  id: string;
  channelId: string;
  channelTitle: string;
  avatarUrl: string | null;
  status: string;
  scopes: string[];
  tokenExpiresAt: string;
  channelUrl: string;
}

interface YouTubeUploadRecord {
  id: string;
  accountId: string;
  account: {
    id: string;
    channelId: string;
    channelTitle: string;
    status: string;
  };
  videoExportId: string;
  videoExport: { id: string; projectId: string; bytes: number; checksum: string } | null;
  thumbnailId: string | null;
  thumbnail: { id: string; name: string; exportUrl: string | null } | null;
  youtubeVideoId: string | null;
  youtubeUrl: string | null;
  status: string;
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  playlistId: string | null;
  privacyStatus: string;
  publishAt: string | null;
  progress: number;
  errorMessage: string | null;
  approvedAt: string | null;
  uploadedAt: string | null;
}

interface MockGoogleState {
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
  issuedAccessTokens: string[];
  issuedRefreshTokens: string[];
  tokenCounts: { access: number; refresh: number };
}

const capturedResponses: string[] = [];

test.setTimeout(300_000);

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function makeVideoBytes(size = VIDEO_BYTES): Buffer {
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

function assertNoSecrets(text: string, label: string, revokedTokens: readonly string[] = []): void {
  const markers = [
    "mock-access-token-",
    "mock-refresh-token-",
    "test-google-client-secret",
    "accessTokenEnc",
    "refreshTokenEnc",
    E2E_ENCRYPTION_KEY,
    ...revokedTokens.filter((token) => token.length > 0),
  ];
  for (const marker of markers) {
    expect(text, `${label} leaked a secret marker`).not.toContain(marker);
  }
  expect(text, `${label} leaked an encrypted token ciphertext`).not.toMatch(
    /v1:[A-Za-z0-9_-]{8,}:[A-Za-z0-9_-]{8,}:[A-Za-z0-9_-]{8,}/,
  );
}

async function parseResponse<T>(response: APIResponse, label: string): Promise<T> {
  const text = await response.text();
  if (!response.ok()) {
    throw new Error(`${label} failed with HTTP ${response.status()}: ${text}`);
  }
  capturedResponses.push(text);
  return JSON.parse(text) as T;
}

async function apiGet<T>(request: APIRequestContext, path: string): Promise<T> {
  const response = await request.get(`${API_ORIGIN}${path}`);
  return parseResponse<T>(response, `GET ${path}`);
}

async function apiPost<T>(
  request: APIRequestContext,
  path: string,
  data: unknown,
  headers?: Record<string, string>,
): Promise<T> {
  const response = await request.post(`${API_ORIGIN}${path}`, {
    data,
    ...(headers ? { headers } : {}),
  });
  return parseResponse<T>(response, `POST ${path}`);
}

async function apiPut<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const response = await request.put(`${API_ORIGIN}${path}`, { data });
  return parseResponse<T>(response, `PUT ${path}`);
}

async function getMockState(request: APIRequestContext): Promise<MockGoogleState> {
  const response = await request.get(`${MOCK_ORIGIN}/mock/state`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as MockGoogleState;
}

async function postMockConfig(
  request: APIRequestContext,
  patch: Record<string, unknown>,
): Promise<void> {
  const response = await request.post(`${MOCK_ORIGIN}/mock/config`, { data: patch });
  expect(response.ok()).toBeTruthy();
}

async function listAccounts(request: APIRequestContext): Promise<YouTubeAccountRecord[]> {
  return apiGet<YouTubeAccountRecord[]>(request, "/api/youtube/accounts");
}

async function listUploads(request: APIRequestContext): Promise<YouTubeUploadRecord[]> {
  return apiGet<YouTubeUploadRecord[]>(request, "/api/uploads");
}

async function getUpload(request: APIRequestContext, id: string): Promise<YouTubeUploadRecord> {
  return apiGet<YouTubeUploadRecord>(request, `/api/uploads/${id}`);
}

async function waitForUpload(
  request: APIRequestContext,
  id: string,
  predicate: (record: YouTubeUploadRecord) => boolean,
  label: string,
  timeoutMs = 60_000,
): Promise<YouTubeUploadRecord> {
  const deadline = Date.now() + timeoutMs;
  let last: YouTubeUploadRecord | null = null;
  while (Date.now() < deadline) {
    const response = await request.get(`${API_ORIGIN}/api/uploads/${id}`);
    if (response.ok()) {
      const text = await response.text();
      const record = JSON.parse(text) as YouTubeUploadRecord;
      last = record;
      if (predicate(record)) {
        capturedResponses.push(text);
        return record;
      }
    }
    await sleep(100);
  }
  throw new Error(
    `Upload ${id} did not satisfy "${label}" within ${timeoutMs} ms; last state: ${JSON.stringify(last)}`,
  );
}

function participantPayload() {
  return COUNTRIES.slice(0, 2).map((country, index) => ({
    countryCode: country.code,
    colorPrimary: `#${(0x303030 + index * 0x101010).toString(16).padStart(6, "0").slice(-6)}`,
    colorSecondary: "#ccddee",
    marbleSize: 0.2,
    marbleMass: 1,
    material: "glass" as const,
  }));
}

async function createExportFixture(
  request: APIRequestContext,
  videoBytes: Buffer,
  label: string,
): Promise<VideoExportFixture> {
  const projectName = `${label} Project`;
  const raceName = `${label} Race`;
  const project = await apiPost<{ id: string }>(request, "/api/projects", { name: projectName });
  const projectId = project.id;
  const finishLine = createTrackSegment("finish-line", `finish-yt-e2e`, {
    x: 0,
    y: 0.05,
    z: 0,
  }) as Extract<TrackSegment, { type: "finish-line" }>;
  finishLine.parameters.width = 8;
  finishLine.parameters.depth = 6;
  const track = await apiPost<{ id: string }>(request, `/api/projects/${projectId}/tracks`, {
    name: `${label} Track`,
    config: {
      version: 1,
      environment: "stadium",
      segments: [finishLine],
      obstacles: [],
      models: [],
    },
  });
  const race = await apiPost<{ id: string }>(request, `/api/projects/${projectId}/races`, {
    name: raceName,
    seed: "a1b2c3d4e5f60718",
    raceType: "FINISH_LINE",
    trackId: track.id,
    config: {
      rules: {
        maxDurationSec: 10,
        countdownSec: 0,
        eliminationMode: "NONE",
        finishLineRequired: true,
      },
    },
  });
  const raceId = race.id;
  await apiPut(request, `/api/races/${raceId}/participants`, {
    participants: participantPayload(),
  });
  const simulation = await apiPost<{ status: string }>(
    request,
    `/api/races/${raceId}/simulate`,
    {},
  );
  expect(simulation.status).toBe("COMPLETED");
  const job = await apiPost<{ id: string; width: number; height: number; fps: number }>(
    request,
    `/api/races/${raceId}/render-jobs`,
    { preset: "DRAFT" },
  );
  const jobId = job.id;
  const claimed = await apiPost<{
    job: { id: string; expectedFrames: number; fps: number };
  }>(
    request,
    "/api/internal/jobs/claim",
    { workerId: "youtube-e2e-worker" },
    { "x-worker-token": WORKER_TOKEN },
  );
  expect(claimed.job.id).toBe(jobId);
  const relativePath = `exports/youtube-e2e/${jobId}.mp4`;
  mkdirSync(resolve(STORAGE_ROOT, "exports", "youtube-e2e"), { recursive: true });
  writeFileSync(resolve(STORAGE_ROOT, ...relativePath.split("/")), videoBytes);
  const checksum = sha256(videoBytes);
  const durationSec = claimed.job.expectedFrames / claimed.job.fps;
  await apiPost(
    request,
    `/api/internal/jobs/${jobId}/status`,
    {
      workerId: "youtube-e2e-worker",
      status: "COMPLETED",
      stage: "COMPLETED",
      output: {
        relativePath,
        bytes: videoBytes.length,
        checksum,
        durationSec,
        width: job.width,
        height: job.height,
        fps: job.fps,
        format: "mp4",
      },
    },
    { "x-worker-token": WORKER_TOKEN },
  );
  const exportsList = await apiGet<{
    exports: Array<{ id: string; renderJobId: string }>;
  }>(request, `/api/exports?projectId=${projectId}`);
  const record = exportsList.exports.find((entry) => entry.renderJobId === jobId);
  if (!record) {
    throw new Error("Completed render job did not produce an export record");
  }
  return {
    projectId,
    projectName,
    raceId,
    raceName,
    exportId: record.id,
    jobId,
    relativePath,
    bytes: videoBytes.length,
    checksum,
  };
}

async function createExportedThumbnail(
  request: APIRequestContext,
  projectId: string,
  bytes: Buffer,
  name: string,
): Promise<ThumbnailFixture> {
  const created = await apiPost<{ id: string; configHash: string }>(
    request,
    `/api/projects/${projectId}/thumbnails`,
    { name },
  );
  await apiPost(request, `/api/thumbnails/${created.id}/export`, {
    format: "png",
    width: THUMBNAIL_WIDTH,
    height: THUMBNAIL_HEIGHT,
    dataBase64: bytes.toString("base64"),
    configHash: created.configHash,
  });
  return { id: created.id, name, bytes: bytes.length, checksum: sha256(bytes) };
}

async function waitForUploadRow(page: Page, id: string): Promise<void> {
  await expect(page.getByTestId(`upload-row-${id}`)).toBeVisible({ timeout: 60_000 });
}

test("connects with PKCE, gates uploads behind approval, sets thumbnail, handles reauth and disconnect", async ({
  page,
  request,
}) => {
  const reset = await request.post(`${MOCK_ORIGIN}/mock/reset`, { data: {} });
  expect(reset.ok()).toBeTruthy();
  const stamp = Date.now();
  const videoBytes = makeVideoBytes(VIDEO_BYTES);
  const thumbBytes = pngFixture(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, 7);
  const fixture = await createExportFixture(request, videoBytes, `YouTube E2E ${stamp}`);
  const thumbnailName = `YouTube E2E Thumb ${stamp}`;
  const thumbnail = await createExportedThumbnail(
    request,
    fixture.projectId,
    thumbBytes,
    thumbnailName,
  );
  const uploadIds: string[] = [];

  try {
    // Connect a channel through the real browser redirect chain and mock Google PKCE flow.
    await page.goto("/youtube");
    await expect(page.getByTestId("youtube-page")).toBeVisible({ timeout: 120_000 });
    await expect(page.getByRole("heading", { name: "YouTube Manager" })).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByText("No YouTube channel connected")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("youtube-quota-note")).toContainText("1,600 units");
    await expect(page.getByTestId("youtube-quota-note")).toContainText("about 6 uploads per day");
    await page.getByTestId("youtube-connect").click();
    await expect(page.getByTestId("youtube-notice")).toContainText(
      "YouTube channel connected. Tokens are encrypted on the server and never shown in the browser.",
      { timeout: 60_000 },
    );

    const accounts = await listAccounts(request);
    expect(accounts).toHaveLength(1);
    const accountId = accounts[0]!.id;
    expect(accounts[0]).toMatchObject({
      channelId: "UCmockChannel123",
      channelTitle: "Marble Arena Test Channel",
      status: "CONNECTED",
    });
    expect(accounts[0]).not.toHaveProperty("accessTokenEnc");
    expect(accounts[0]).not.toHaveProperty("refreshTokenEnc");
    await expect(page.getByTestId(`youtube-account-${accountId}`)).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId(`youtube-account-status-${accountId}`)).toHaveText("Connected");

    let mockState = await getMockState(request);
    expect(mockState.authRequests).toHaveLength(1);
    const firstAuth = mockState.authRequests[0]!;
    expect(firstAuth.codeChallengeMethod).toBe("S256");
    expect(firstAuth.codeChallenge.length).toBeGreaterThanOrEqual(43);
    expect(firstAuth.state.length).toBeGreaterThanOrEqual(16);
    expect(firstAuth.accessType).toBe("offline");
    expect(firstAuth.prompt).toBe("consent");
    expect(firstAuth.scope.split(" ")).toEqual(expect.arrayContaining(YOUTUBE_SCOPES));
    expect(firstAuth.clientId).toBe(GOOGLE_CLIENT_ID);
    expect(mockState.tokenRequests).toEqual([
      { grantType: "authorization_code", pkceVerified: true, clientId: GOOGLE_CLIENT_ID },
    ]);
    expect(mockState.tokenCounts).toEqual({ access: 1, refresh: 1 });
    expect(mockState.issuedAccessTokens).toEqual(["[redacted]"]);
    expect(mockState.issuedRefreshTokens).toEqual(["[redacted]"]);

    // Create a draft through the UI with the default private privacy and an exported thumbnail.
    await expect(page.getByTestId("upload-account-select")).toHaveValue(accountId, {
      timeout: 30_000,
    });
    await expect(page.getByTestId("upload-export-select")).toContainText(fixture.projectName, {
      timeout: 30_000,
    });
    await page.getByTestId("upload-export-select").selectOption(fixture.exportId);
    await expect(page.getByTestId("upload-thumbnail-select")).toContainText(thumbnailName, {
      timeout: 30_000,
    });
    await page.getByTestId("upload-thumbnail-select").selectOption(thumbnail.id);
    await expect(page.getByTestId("upload-thumbnail-preview")).toBeVisible();
    await expect(page.getByTestId("upload-category-select")).toHaveValue("24");
    await expect(page.getByTestId("upload-privacy-select")).toHaveValue("private");

    const baseTitle = `Marble Final ${stamp}`;
    const editedTitle = `${baseTitle} Unlisted`;
    const description = "Phase 10 end-to-end description.\nSecond line for YouTube.";
    const tagsInput = "marble race, physics, phase 10";
    const playlistId = "PLmarbleE2E_01";
    await page.getByTestId("upload-title").fill(baseTitle);
    await page.getByTestId("upload-description").fill(description);
    await page.getByTestId("upload-tags").fill(tagsInput);
    await page.getByTestId("upload-category-select").selectOption("17");
    await page.getByTestId("upload-playlist").fill(playlistId);
    await page.getByTestId("upload-save-draft").click();
    await expect(page.getByTestId("youtube-notice")).toContainText(
      `Draft "${baseTitle}" saved. Nothing uploads until you approve it.`,
      { timeout: 30_000 },
    );
    await expect(page.getByTestId("upload-title")).toHaveValue("");

    const uploadsAfterCreate = await listUploads(request);
    const created = uploadsAfterCreate.find((entry) => entry.title === baseTitle);
    if (!created) {
      throw new Error("Created draft missing from /api/uploads");
    }
    const uploadId = created.id;
    uploadIds.push(uploadId);
    expect(created).toMatchObject({
      accountId,
      videoExportId: fixture.exportId,
      thumbnailId: thumbnail.id,
      title: baseTitle,
      description,
      tags: ["marble race", "physics", "phase 10"],
      categoryId: "17",
      playlistId,
      privacyStatus: "private",
      publishAt: null,
      status: "DRAFT",
      progress: 0,
      approvedAt: null,
      uploadedAt: null,
      youtubeVideoId: null,
      youtubeUrl: null,
      errorMessage: null,
    });
    await waitForUploadRow(page, uploadId);
    await expect(page.getByTestId(`upload-status-${uploadId}`)).toHaveText("Draft");
    const row = page.getByTestId(`upload-row-${uploadId}`);
    await expect(row).toContainText("Draft stored locally. Nothing has been uploaded to YouTube.");
    await expect(row).toContainText(baseTitle);
    await expect(row).toContainText("Private");
    await expect(row).toContainText("Sports (17)");
    await expect(row).toContainText(playlistId);
    await expect(page.getByTestId(`upload-approve-${uploadId}`)).toBeEnabled();
    await expect(page.getByTestId(`upload-approve-${uploadId}`)).toContainText("Approve & upload");

    // Saving a draft never triggers any YouTube request.
    await page.waitForTimeout(500);
    mockState = await getMockState(request);
    expect(mockState.resumableInits).toHaveLength(0);
    expect(mockState.uploads).toHaveLength(0);
    expect(mockState.uploadChunks).toHaveLength(0);

    // Edit the draft: the source export is locked, metadata updates and privacy changes.
    await page.getByTestId(`upload-edit-${uploadId}`).click();
    await expect(page.getByRole("heading", { name: "Edit upload draft" })).toBeVisible();
    await expect(page.getByTestId("upload-export-locked")).toContainText(fixture.projectName);
    await expect(page.getByTestId("upload-export-locked")).toContainText(fixture.raceName);
    await expect(page.locator('[data-testid="upload-export-select"]')).toHaveCount(0);
    await expect(page.getByTestId("upload-title")).toHaveValue(baseTitle);
    await expect(page.getByTestId("upload-description")).toHaveValue(description);
    await expect(page.getByTestId("upload-tags")).toHaveValue(tagsInput);
    await expect(page.getByTestId("upload-category-select")).toHaveValue("17");
    await expect(page.getByTestId("upload-playlist")).toHaveValue(playlistId);
    await expect(page.getByTestId("upload-privacy-select")).toHaveValue("private");
    await expect(page.getByTestId("upload-thumbnail-select")).toHaveValue(thumbnail.id);
    await page.getByTestId("upload-title").fill(editedTitle);
    await page.getByTestId("upload-privacy-select").selectOption("unlisted");
    await expect(page.getByTestId("upload-publish-at")).toBeDisabled();
    await page.getByTestId("upload-save-draft").click();
    await expect(page.getByTestId("youtube-notice")).toContainText(
      `Draft "${editedTitle}" updated.`,
      { timeout: 30_000 },
    );
    await expect(page.getByRole("heading", { name: "Prepare upload draft" })).toBeVisible();
    const edited = await getUpload(request, uploadId);
    expect(edited).toMatchObject({
      title: editedTitle,
      privacyStatus: "unlisted",
      status: "DRAFT",
      approvedAt: null,
      thumbnailId: thumbnail.id,
      playlistId,
      categoryId: "17",
    });
    await expect(row).toContainText(editedTitle);
    await expect(row).toContainText("Unlisted");

    // Approval is explicit: dismissing the confirmation dialog sends nothing to YouTube.
    await page.getByTestId(`upload-approve-${uploadId}`).click();
    await expect(
      page.getByText("Nothing is sent to YouTube until you confirm this approval."),
    ).toBeVisible();
    await expect(page.getByTestId("upload-approve-confirm")).toBeEnabled();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByTestId("upload-approve-confirm")).toBeHidden();
    await page.waitForTimeout(400);
    expect((await getUpload(request, uploadId)).status).toBe("DRAFT");
    mockState = await getMockState(request);
    expect(mockState.resumableInits).toHaveLength(0);
    expect(mockState.uploads).toHaveLength(0);

    // Confirm approval: the resumable upload completes with thumbnail and playlist.
    await page.getByTestId(`upload-approve-${uploadId}`).click();
    await expect(page.getByTestId("upload-approve-confirm")).toBeEnabled();
    await page.getByTestId("upload-approve-confirm").click();
    await expect(page.getByTestId("youtube-notice")).toContainText(`"${editedTitle}" approved.`, {
      timeout: 30_000,
    });
    const published = await waitForUpload(
      request,
      uploadId,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED",
    );
    expect(published.status, published.errorMessage ?? "").toBe("PUBLISHED");
    expect(published).toMatchObject({
      status: "PUBLISHED",
      progress: 100,
      errorMessage: null,
      privacyStatus: "unlisted",
      thumbnailId: thumbnail.id,
      playlistId,
      title: editedTitle,
    });
    expect(published.youtubeVideoId).toBeTruthy();
    expect(published.youtubeUrl).toBe(`https://youtu.be/${published.youtubeVideoId}`);
    expect(published.approvedAt).toBeTruthy();
    expect(published.uploadedAt).toBeTruthy();
    await expect(page.getByTestId(`upload-status-${uploadId}`)).toHaveText("Published", {
      timeout: 60_000,
    });
    await expect(page.getByTestId(`upload-youtube-link-${uploadId}`)).toHaveAttribute(
      "href",
      `https://youtu.be/${published.youtubeVideoId}`,
    );
    await expect(page.getByTestId(`upload-error-${uploadId}`)).toHaveCount(0);

    mockState = await getMockState(request);
    expect(mockState.refreshRequests).toHaveLength(0);
    expect(mockState.resumableInits).toHaveLength(1);
    const firstInit = mockState.resumableInits[0]!;
    expect(firstInit.totalBytes).toBe(VIDEO_BYTES);
    expect(firstInit.contentType).toBe("video/mp4");
    expect(firstInit.metadata).toEqual({
      snippet: {
        title: editedTitle,
        description,
        tags: ["marble race", "physics", "phase 10"],
        categoryId: "17",
      },
      status: { privacyStatus: "unlisted", selfDeclaredMadeForKids: false },
    });
    const firstChunks = mockState.uploadChunks.filter(
      (chunk) => chunk.uploadId === firstInit.uploadId,
    );
    expect(firstChunks).toHaveLength(Math.ceil(VIDEO_BYTES / CHUNK_BYTES));
    let expectedOffset = 0;
    for (const chunk of firstChunks) {
      expect(chunk.uploadId).toBe(firstInit.uploadId);
      expect(chunk.start).toBe(expectedOffset);
      expect(chunk.totalBytes).toBe(VIDEO_BYTES);
      expect(chunk.end - chunk.start + 1).toBe(chunk.bytes);
      expect(chunk.bytes).toBeLessThanOrEqual(CHUNK_BYTES);
      expectedOffset = chunk.end + 1;
    }
    expect(expectedOffset).toBe(VIDEO_BYTES);
    expect(mockState.uploads).toEqual([
      {
        uploadId: firstInit.uploadId,
        videoId: published.youtubeVideoId,
        metadata: firstInit.metadata,
        totalBytes: VIDEO_BYTES,
        checksum: fixture.checksum,
        contentType: "video/mp4",
      },
    ]);
    expect(mockState.thumbnails).toEqual([
      {
        videoId: published.youtubeVideoId,
        contentType: "image/png",
        bytes: thumbBytes.length,
        checksum: sha256(thumbBytes),
      },
    ]);
    expect(mockState.playlistItems).toEqual([
      {
        playlistId,
        videoId: published.youtubeVideoId,
        kind: "youtube#video",
      },
    ]);

    // Revoked/expired authorization: create a second draft, force a 401 on the
    // next YouTube call with a failing refresh, and verify account/upload state.
    const secondTitle = `Private Reauth ${stamp}`;
    const secondCreated = await apiPost<YouTubeUploadRecord>(request, "/api/uploads", {
      accountId,
      videoExportId: fixture.exportId,
      thumbnailId: thumbnail.id,
      title: secondTitle,
      description: "Private upload after reconnecting.",
      tags: ["retry", "private"],
      categoryId: "17",
      privacyStatus: "private",
    });
    const secondId = secondCreated.id;
    uploadIds.push(secondId);
    expect(secondCreated).toMatchObject({
      status: "DRAFT",
      privacyStatus: "private",
      thumbnailId: thumbnail.id,
      playlistId: null,
      approvedAt: null,
    });
    await page.getByTestId("youtube-refresh").click();
    await waitForUploadRow(page, secondId);
    await expect(page.getByTestId(`upload-status-${secondId}`)).toHaveText("Draft");

    await postMockConfig(request, { force401Once: true, invalidGrant: true });
    await page.getByTestId(`upload-approve-${secondId}`).click();
    await expect(page.getByTestId("upload-approve-confirm")).toBeEnabled();
    await page.getByTestId("upload-approve-confirm").click();
    await expect(page.getByTestId(`youtube-account-status-${accountId}`)).toHaveText(
      "Reconnect required",
      { timeout: 30_000 },
    );
    await expect(page.getByTestId(`upload-status-${secondId}`)).toHaveText("Draft", {
      timeout: 30_000,
    });
    await expect(page.getByTestId(`upload-error-${secondId}`)).toContainText(
      "Reconnect the YouTube channel",
      { timeout: 30_000 },
    );
    await expect(
      page.getByText(
        "Reconnect this channel to continue uploading. Drafts and upload history are retained.",
      ),
    ).toBeVisible();
    await expect(page.getByTestId(`upload-approve-${secondId}`)).toBeDisabled();
    await expect(page.getByTestId(`upload-blocker-${secondId}`)).toContainText(
      "Reconnect the YouTube channel before approving this upload.",
    );

    const reauthUpload = await getUpload(request, secondId);
    expect(reauthUpload).toMatchObject({
      status: "DRAFT",
      approvedAt: null,
      youtubeVideoId: null,
      progress: 0,
    });
    expect(reauthUpload.errorMessage).toMatch(/Reconnect the YouTube channel/i);
    const accountsAfterRevoke = await listAccounts(request);
    expect(accountsAfterRevoke[0]!.status).toBe("REAUTH_REQUIRED");
    const uploadsAfterRevoke = await listUploads(request);
    expect(uploadsAfterRevoke.map((row) => row.id)).toEqual(
      expect.arrayContaining([uploadId, secondId]),
    );
    expect(uploadsAfterRevoke.find((row) => row.id === uploadId)?.status).toBe("PUBLISHED");
    await expect(page.getByTestId(`upload-status-${uploadId}`)).toHaveText("Published");

    mockState = await getMockState(request);
    expect(mockState.uploads).toHaveLength(1);
    expect(mockState.resumableInits).toHaveLength(1);
    expect(mockState.refreshRequests).toHaveLength(1);
    expect(mockState.thumbnails).toHaveLength(1);

    // Reconnect the same channel through the UI; history and the draft are retained.
    await postMockConfig(request, { force401Once: false, invalidGrant: false });
    await page.getByTestId(`youtube-reconnect-${accountId}`).click();
    await expect(page.getByTestId("youtube-notice")).toContainText(
      "YouTube channel connected. Tokens are encrypted on the server and never shown in the browser.",
      { timeout: 60_000 },
    );
    await expect(page.getByTestId(`youtube-account-status-${accountId}`)).toHaveText("Connected", {
      timeout: 30_000,
    });
    await waitForUploadRow(page, uploadId);
    await waitForUploadRow(page, secondId);
    await expect(page.getByTestId(`upload-status-${uploadId}`)).toHaveText("Published");
    await expect(page.getByTestId(`upload-status-${secondId}`)).toHaveText("Draft");
    await expect(page.getByTestId(`upload-blocker-${secondId}`)).toHaveCount(0);
    await expect(page.getByTestId(`upload-approve-${secondId}`)).toBeEnabled();

    const accountsAfterReconnect = await listAccounts(request);
    expect(accountsAfterReconnect).toHaveLength(1);
    expect(accountsAfterReconnect[0]).toMatchObject({ id: accountId, status: "CONNECTED" });
    const uploadsAfterReconnect = await listUploads(request);
    expect(uploadsAfterReconnect.map((row) => row.id)).toEqual(
      expect.arrayContaining([uploadId, secondId]),
    );
    expect(uploadsAfterReconnect.find((row) => row.id === secondId)).toMatchObject({
      status: "DRAFT",
      approvedAt: null,
    });
    mockState = await getMockState(request);
    expect(mockState.authRequests).toHaveLength(2);
    expect(mockState.authRequests[1]!.state).not.toBe(mockState.authRequests[0]!.state);
    expect(mockState.tokenRequests).toHaveLength(2);
    expect(mockState.tokenRequests.every((entry) => entry.pkceVerified)).toBe(true);
    expect(mockState.tokenCounts).toEqual({ access: 2, refresh: 2 });

    // The retained draft can be approved again and uploads privately with its thumbnail.
    await page.getByTestId(`upload-approve-${secondId}`).click();
    await expect(
      page.getByText("Nothing is sent to YouTube until you confirm this approval."),
    ).toBeVisible();
    await page.getByTestId("upload-approve-confirm").click();
    const secondPublished = await waitForUpload(
      request,
      secondId,
      (record) => record.status === "PUBLISHED" || record.status === "FAILED",
      "PUBLISHED after reconnect",
    );
    expect(secondPublished.status, secondPublished.errorMessage ?? "").toBe("PUBLISHED");
    expect(secondPublished).toMatchObject({
      status: "PUBLISHED",
      progress: 100,
      errorMessage: null,
      privacyStatus: "private",
      thumbnailId: thumbnail.id,
      playlistId: null,
      title: secondTitle,
    });
    expect(secondPublished.youtubeVideoId).toBeTruthy();
    await expect(page.getByTestId(`upload-status-${secondId}`)).toHaveText("Published", {
      timeout: 60_000,
    });
    await expect(page.getByTestId(`upload-youtube-link-${secondId}`)).toHaveAttribute(
      "href",
      `https://youtu.be/${secondPublished.youtubeVideoId}`,
    );

    mockState = await getMockState(request);
    expect(mockState.resumableInits).toHaveLength(2);
    const secondInit = mockState.resumableInits[1]!;
    expect(secondInit.totalBytes).toBe(VIDEO_BYTES);
    expect(secondInit.contentType).toBe("video/mp4");
    expect(secondInit.metadata).toEqual({
      snippet: {
        title: secondTitle,
        description: "Private upload after reconnecting.",
        tags: ["retry", "private"],
        categoryId: "17",
      },
      status: { privacyStatus: "private", selfDeclaredMadeForKids: false },
    });
    const secondChunks = mockState.uploadChunks.filter(
      (chunk) => chunk.uploadId === secondInit.uploadId,
    );
    expect(secondChunks).toHaveLength(Math.ceil(VIDEO_BYTES / CHUNK_BYTES));
    let secondOffset = 0;
    for (const chunk of secondChunks) {
      expect(chunk.start).toBe(secondOffset);
      expect(chunk.end - chunk.start + 1).toBe(chunk.bytes);
      secondOffset = chunk.end + 1;
    }
    expect(secondOffset).toBe(VIDEO_BYTES);
    expect(mockState.uploads).toHaveLength(2);
    expect(mockState.uploads[1]).toEqual({
      uploadId: secondInit.uploadId,
      videoId: secondPublished.youtubeVideoId,
      metadata: secondInit.metadata,
      totalBytes: VIDEO_BYTES,
      checksum: fixture.checksum,
      contentType: "video/mp4",
    });
    expect(mockState.thumbnails).toEqual([
      {
        videoId: published.youtubeVideoId,
        contentType: "image/png",
        bytes: thumbBytes.length,
        checksum: sha256(thumbBytes),
      },
      {
        videoId: secondPublished.youtubeVideoId,
        contentType: "image/png",
        bytes: thumbBytes.length,
        checksum: sha256(thumbBytes),
      },
    ]);
    expect(mockState.playlistItems).toHaveLength(1);

    // Disconnect revokes at Google, clears stored tokens and keeps history.
    await page.getByTestId(`youtube-disconnect-${accountId}`).click();
    await expect(page.getByText("Disconnect YouTube channel?")).toBeVisible();
    await page.getByTestId("youtube-disconnect-confirm").click();
    await expect(page.getByTestId("youtube-notice")).toContainText(
      "Disconnected Marble Arena Test Channel. Stored tokens were cleared and upload history was kept.",
      { timeout: 30_000 },
    );
    await expect(page.getByTestId(`youtube-account-status-${accountId}`)).toHaveText(
      "Disconnected",
    );
    await waitForUploadRow(page, uploadId);
    await waitForUploadRow(page, secondId);
    await expect(page.getByTestId(`upload-status-${uploadId}`)).toHaveText("Published");
    await expect(page.getByTestId(`upload-status-${secondId}`)).toHaveText("Published");

    const accountsAfterDisconnect = await listAccounts(request);
    expect(accountsAfterDisconnect).toHaveLength(1);
    expect(accountsAfterDisconnect[0]).toMatchObject({ id: accountId, status: "REVOKED" });
    expect(accountsAfterDisconnect[0]).not.toHaveProperty("accessTokenEnc");
    expect(accountsAfterDisconnect[0]).not.toHaveProperty("refreshTokenEnc");
    const uploadsAfterDisconnect = await listUploads(request);
    expect(uploadsAfterDisconnect.map((row) => row.id)).toEqual(
      expect.arrayContaining([uploadId, secondId]),
    );

    mockState = await getMockState(request);
    expect(mockState.revokeRequests.length).toBeGreaterThanOrEqual(1);
    const revokedToken = mockState.revokeRequests[0]!;
    expect(revokedToken.startsWith("mock-")).toBe(true);
    expect(mockState.issuedAccessTokens.every((token) => token === "[redacted]")).toBe(true);
    expect(mockState.issuedRefreshTokens.every((token) => token === "[redacted]")).toBe(true);

    const blocked = await request.post(`${API_ORIGIN}/api/uploads`, {
      data: { accountId, videoExportId: fixture.exportId, title: "Blocked after disconnect" },
    });
    expect(blocked.status()).toBe(409);
    const blockedText = await blocked.text();
    expect(blockedText).toMatch(/disconnected/i);
    capturedResponses.push(blockedText);

    for (const text of capturedResponses) {
      assertNoSecrets(text, "API response", [revokedToken]);
    }
    const pageContent = await page.content();
    assertNoSecrets(pageContent, "YouTube page DOM", [revokedToken]);
  } finally {
    try {
      await request.delete(`${API_ORIGIN}/api/projects/${fixture.projectId}`);
    } catch {
      // Best-effort cleanup of the E2E fixture project.
    }
    rmSync(resolve(STORAGE_ROOT, ...fixture.relativePath.split("/")), { force: true });
    rmSync(resolve(STORAGE_ROOT, "thumbnails", `${thumbnail.id}.png`), { force: true });
  }
});
