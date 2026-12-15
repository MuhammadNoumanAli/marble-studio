import { execSync, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  COUNTRIES,
  THUMBNAIL_HEIGHT,
  THUMBNAIL_WIDTH,
  TRACK_ENVIRONMENT_KEYS,
  TRACK_SEGMENT_TYPES,
  canonicalHash,
  canonicalize,
  createDefaultThumbnailConfig,
  createTrackSegment,
  type TrackSegment,
} from "@marble-studio/shared-types";
import { createObstacleInstance, obstacleKeys } from "@marble-studio/obstacle-library";
import { verifyTraceBundle } from "@marble-studio/simulation-core";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUILT_IN_OBSTACLES } from "../prisma/seed-data.js";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(testDirectory, "..");
const port = 4300 + Math.floor(Math.random() * 500);
const baseUrl = `http://127.0.0.1:${port}`;
// Test-only worker credential; the real value is never committed.
const workerToken = "test-worker-token-5f2c8a91d4e7b306";

let tempDir: string;
let storageRoot: string;
let audioCatalogRoot: string;
let server: ChildProcess;
let serverLog = "";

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
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`API did not become healthy within ${timeoutMs} ms.\n${serverLog}`);
}

beforeAll(async () => {
  tempDir = mkdtempSync(path.join(tmpdir(), "marble-api-test-"));
  storageRoot = path.join(tempDir, "storage");
  mkdirSync(storageRoot, { recursive: true });

  // Copy the generated audio manifest into a temp catalog and add an
  // unlicensed entry so the licensing gate is exercised end to end.
  const repoAudioRoot = path.resolve(apiRoot, "..", "..", "assets", "audio");
  const repoManifestPath = path.join(repoAudioRoot, "manifest.json");
  if (!existsSync(repoManifestPath)) {
    throw new Error(`Audio manifest is missing at ${repoManifestPath}; run pnpm gen:audio`);
  }
  audioCatalogRoot = path.join(tempDir, "audio-catalog");
  mkdirSync(path.join(audioCatalogRoot, "sfx"), { recursive: true });
  copyFileSync(
    path.join(repoAudioRoot, "sfx", "sfx-click.wav"),
    path.join(audioCatalogRoot, "sfx", "sfx-click.wav"),
  );
  const audioManifest = JSON.parse(readFileSync(repoManifestPath, "utf8")) as {
    version: number;
    assets: Array<Record<string, unknown>>;
  };
  audioManifest.assets.push({
    id: "music-unlicensed",
    name: "Unlicensed Demo Loop",
    kind: "music",
    category: "race",
    file: "sfx/sfx-click.wav",
    durationSec: 0.05,
    sampleRate: 48_000,
    channels: 2,
    license: null,
  });
  writeFileSync(
    path.join(audioCatalogRoot, "manifest.json"),
    JSON.stringify(audioManifest, null, 2),
    "utf8",
  );

  const databasePath = path.join(tempDir, "test.db").replaceAll("\\", "/");
  const normalizedStorage = storageRoot.replaceAll("\\", "/");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "test",
    API_HOST: "127.0.0.1",
    API_PORT: String(port),
    WEB_ORIGIN: "http://localhost:5173",
    DATABASE_URL: `file:${databasePath}`,
    STORAGE_ROOT: normalizedStorage,
    WORKER_API_TOKEN: workerToken,
    // CI and dev temp volumes can be smaller than the production 8 GB floor;
    // the default stays 8 GB for real deployments (docs/08 §8.15).
    RENDER_MIN_FREE_GB: "0",
    AUDIO_ASSETS_DIR: audioCatalogRoot.replaceAll("\\", "/"),
  };

  run("pnpm exec prisma migrate deploy", env);
  run("pnpm exec tsx prisma/seed.ts", env);

  server = spawn(process.execPath, ["dist/main.js"], {
    cwd: apiRoot,
    env,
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
});

afterAll(async () => {
  if (server && server.exitCode === null) {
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
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

function buildGlb(json: unknown, magic = 0x46546c67): Buffer {
  const encoder = new TextEncoder();
  const jsonBytes = encoder.encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const jsonLength = jsonBytes.length + jsonPad;
  const binLength = 56;
  const total = 12 + 8 + jsonLength + 8 + binLength;
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, magic, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  bytes.set(jsonBytes, 20);
  for (let index = 0; index < jsonPad; index += 1) {
    bytes[20 + jsonBytes.length + index] = 0x20;
  }
  const binStart = 20 + jsonLength;
  view.setUint32(binStart, binLength, true);
  view.setUint32(binStart + 4, 0x004e4942, true);
  return Buffer.from(bytes);
}

function validGlbJson(): Record<string, unknown> {
  return {
    asset: { version: "2.0", generator: "marble-studio-api-test" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [1, 2, 3],
      },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
    ],
    buffers: [{ byteLength: 56 }],
  };
}

describe("Marble Studio API", () => {
  it("reports health from the database", async () => {
    const response = await request(baseUrl).get("/api/health").expect(200);
    expect(response.body.status).toBe("ok");
    expect(response.body.database).toBe("ok");
  });

  it("serves zeroed dashboard aggregates on an empty database", async () => {
    const response = await request(baseUrl).get("/api/dashboard").expect(200);
    expect(response.body.counts).toMatchObject({
      projects: 0,
      races: 0,
      completedVideos: 0,
      queuedRenderJobs: 0,
      activeRenderJobs: 0,
      failedRenderJobs: 0,
      publishedUploads: 0,
    });
    expect(response.body.storage.totalBytes).toBeGreaterThanOrEqual(0);
  });

  it("seeds the built-in obstacle metadata only", async () => {
    const response = await request(baseUrl).get("/api/obstacles").expect(200);
    expect(response.body).toHaveLength(BUILT_IN_OBSTACLES.length);
    expect(response.body.map((item: { key: string }) => item.key)).toContain("rotating-hammer");
  });

  it("validates project input and supports the full project lifecycle", async () => {
    await request(baseUrl).post("/api/projects").send({ name: "" }).expect(400);

    const created = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Integration Project", description: "API test" })
      .expect(201);
    const projectId = created.body.id as string;
    expect(created.body.status).toBe("ACTIVE");

    const listed = await request(baseUrl).get("/api/projects").expect(200);
    expect(listed.body).toHaveLength(1);

    const renamed = await request(baseUrl)
      .patch(`/api/projects/${projectId}`)
      .send({ name: "Integration Project Renamed" })
      .expect(200);
    expect(renamed.body.name).toBe("Integration Project Renamed");

    const race = await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({ name: "Test Race", seed: "0123456789abcdef" })
      .expect(201);
    expect(race.body.configHash).toMatch(/^[0-9a-f]{64}$/);

    const track = await request(baseUrl)
      .post(`/api/projects/${projectId}/tracks`)
      .send({ name: "Test Track" })
      .expect(201);
    expect(track.body.configHash).toMatch(/^[0-9a-f]{64}$/);

    await request(baseUrl)
      .patch(`/api/races/${race.body.id}`)
      .send({ status: "READY" })
      .expect(200);

    await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({ name: "Bad", seed: "xyz" })
      .expect(400);

    const dashboard = await request(baseUrl).get("/api/dashboard").expect(200);
    expect(dashboard.body.counts.projects).toBe(1);
    expect(dashboard.body.counts.races).toBe(1);
    expect(dashboard.body.recentProjects[0]._count.tracks).toBe(1);

    const settings = await request(baseUrl).get("/api/settings").expect(200);
    expect(settings.text).not.toContain("ffmpeg.exe");
    expect(settings.body.ffmpeg.encoderPreference).toBe("auto");

    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
    await request(baseUrl).get(`/api/races/${race.body.id}`).expect(404);
    await request(baseUrl).get(`/api/projects/${projectId}`).expect(404);
    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(404);

    const after = await request(baseUrl).get("/api/dashboard").expect(200);
    expect(after.body.counts.projects).toBe(0);
    expect(after.body.counts.races).toBe(0);
  });

  it("round-trips a 20-country roster, enforces limits and rejects duplicates", async () => {
    const catalog = COUNTRIES.slice(0, 20);
    const palette = catalog.map((country) => country.code);
    const materials = ["glass", "glossy", "matte"] as const;
    const participants = catalog.map((country, index) => ({
      countryCode: country.code,
      ...(index === 0 ? { displayName: "Custom Sprinter" } : {}),
      colorPrimary: `#${(0x112233 + index * 0x040404).toString(16).padStart(6, "0").slice(-6)}`,
      colorSecondary: `#${(0x445566 + index * 0x020202).toString(16).padStart(6, "0").slice(-6)}`,
      marbleSize: Number((0.15 + index * 0.01).toFixed(2)),
      marbleMass: Number((0.8 + index * 0.05).toFixed(2)),
      material: materials[index % materials.length] ?? "glass",
    }));
    const [first, second] = participants;
    if (!first || !second) {
      throw new Error("The catalog must provide at least two countries for this test");
    }

    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Roster Project" })
      .expect(201);
    const projectId = project.body.id as string;
    const race = await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({ name: "Twenty Country Heat", seed: "fedcba9876543210" })
      .expect(201);
    const raceId = race.body.id as string;

    const saved = await request(baseUrl)
      .put(`/api/races/${raceId}/participants`)
      .send({ participants })
      .expect(200);
    expect(saved.body.participantCount).toBe(20);
    expect(saved.body.configHash).toMatch(/^[0-9a-f]{64}$/);

    const reloaded = await request(baseUrl).get(`/api/races/${raceId}/participants`).expect(200);
    expect(reloaded.body).toHaveLength(20);
    expect(reloaded.body.map((row: { countryCode: string }) => row.countryCode)).toEqual(palette);
    reloaded.body.forEach((row: Record<string, unknown>, index: number) => {
      const input = participants[index];
      if (!input) {
        throw new Error(`Unexpected participant at index ${index}`);
      }
      expect(row).toMatchObject({
        countryCode: input.countryCode,
        seedIndex: index,
        displayName: input.displayName ?? catalog[index]?.name,
        colorPrimary: input.colorPrimary.toLowerCase(),
        colorSecondary: input.colorSecondary.toLowerCase(),
        marbleSize: input.marbleSize,
        marbleMass: input.marbleMass,
        material: input.material,
      });
    });

    const raceAfter = await request(baseUrl).get(`/api/races/${raceId}`).expect(200);
    expect(raceAfter.body.participantCount).toBe(20);
    expect(raceAfter.body.configHash).toBe(saved.body.configHash);
    expect(raceAfter.body.configJson).toContain('"participants"');

    // Replacing with the same snapshot is deterministic.
    const resaved = await request(baseUrl)
      .put(`/api/races/${raceId}/participants`)
      .send({ participants })
      .expect(200);
    expect(resaved.body.configHash).toBe(saved.body.configHash);

    // Duplicate countries are rejected.
    await request(baseUrl)
      .put(`/api/races/${raceId}/participants`)
      .send({ participants: [first, { ...second, countryCode: first.countryCode }] })
      .expect(400);

    // A single participant is below the minimum.
    await request(baseUrl)
      .put(`/api/races/${raceId}/participants`)
      .send({ participants: [first] })
      .expect(400);

    // Unknown catalog codes and malformed colors are rejected.
    await request(baseUrl)
      .put(`/api/races/${raceId}/participants`)
      .send({ participants: [first, { ...second, countryCode: "ZZ" }] })
      .expect(400);
    await request(baseUrl)
      .put(`/api/races/${raceId}/participants`)
      .send({ participants: [first, { ...second, colorPrimary: "red" }] })
      .expect(400);

    // The 100-participant cap rejects instead of truncating.
    const overCap = COUNTRIES.slice(0, 101).map((country, index) => ({
      countryCode: country.code,
      colorPrimary: `#${(0x112233 + index).toString(16).padStart(6, "0").slice(-6)}`,
      colorSecondary: "#445566",
      marbleSize: 0.2,
      marbleMass: 1,
      material: "glass" as const,
    }));
    await request(baseUrl)
      .put(`/api/races/${raceId}/participants`)
      .send({ participants: overCap })
      .expect(400);

    const afterRejections = await request(baseUrl)
      .get(`/api/races/${raceId}/participants`)
      .expect(200);
    expect(afterRejections.body).toHaveLength(20);
    const raceAfterRejections = await request(baseUrl).get(`/api/races/${raceId}`).expect(200);
    expect(raceAfterRejections.body.participantCount).toBe(20);
    expect(raceAfterRejections.body.configHash).toBe(saved.body.configHash);

    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
  });

  it("saves a full TrackConfigV1, rejects unknown obstacles and hashes deterministically", async () => {
    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Track Project" })
      .expect(201);
    const projectId = project.body.id as string;

    const segments = TRACK_SEGMENT_TYPES.slice(0, 8).map((type, index) =>
      createTrackSegment(type, `${type}-1`, { x: index * 2, y: 0.15, z: index % 2 }),
    );
    const obstacleKeysUsed = obstacleKeys().slice(0, 5);
    const obstacles = obstacleKeysUsed.map((key, index) =>
      createObstacleInstance(key, `obstacle-${index + 1}`, {
        x: index,
        y: 0.5,
        z: -index,
      }),
    );
    const validConfig = {
      version: 1 as const,
      environment: "stadium" as const,
      segments,
      obstacles,
      models: [],
    };

    const created = await request(baseUrl)
      .post(`/api/projects/${projectId}/tracks`)
      .send({ name: "Track Document", description: "", config: validConfig })
      .expect(201);
    const trackId = created.body.id as string;
    expect(created.body.configHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.parse(created.body.configJson).segments).toHaveLength(8);

    const saved = await request(baseUrl)
      .patch(`/api/tracks/${trackId}`)
      .send({ name: "Track Document", config: validConfig })
      .expect(200);
    expect(saved.body.configHash).toMatch(/^[0-9a-f]{64}$/);

    // Re-saving the same document must not move the hash.
    const resaved = await request(baseUrl)
      .patch(`/api/tracks/${trackId}`)
      .send({ name: "Track Document", config: validConfig })
      .expect(200);
    expect(resaved.body.configHash).toBe(saved.body.configHash);
    expect(JSON.parse(saved.body.configJson)).toEqual(JSON.parse(resaved.body.configJson));

    const reloaded = await request(baseUrl).get(`/api/tracks/${trackId}`).expect(200);
    expect(reloaded.body.configHash).toBe(saved.body.configHash);
    expect(reloaded.body.configJson).toContain('"obstacles"');

    // Unknown obstacle keys are rejected at save time with a path, not silently
    // stored for the simulation to trip over later.
    const unknownKey = JSON.parse(JSON.stringify(validConfig)) as Record<string, unknown>;
    const unknownObstacles = unknownKey.obstacles as Array<Record<string, unknown>>;
    unknownObstacles[0] = { ...unknownObstacles[0], key: "mystery-obstacle" };
    const rejected = await request(baseUrl)
      .patch(`/api/tracks/${trackId}`)
      .send({ config: unknownKey })
      .expect(400);
    expect(rejected.body.message).toBe("Track has invalid obstacles");
    expect(rejected.body.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "obstacle", path: "obstacle-1.key" }),
      ]),
    );
    expect(String(rejected.body.details[0].message)).toContain("mystery-obstacle");

    // Schema-level range violations still fail before the registry check.
    const badRange = JSON.parse(JSON.stringify(validConfig)) as Record<string, unknown>;
    const badSegments = badRange.segments as Array<Record<string, unknown>>;
    badSegments[0] = {
      ...badSegments[0],
      parameters: { ...(badSegments[0]!.parameters as object), length: 999 },
    };
    await request(baseUrl).patch(`/api/tracks/${trackId}`).send({ config: badRange }).expect(400);

    // Nothing above mutated the stored snapshot.
    const afterRejections = await request(baseUrl).get(`/api/tracks/${trackId}`).expect(200);
    expect(afterRejections.body.configHash).toBe(saved.body.configHash);

    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
  });

  it("accepts every track environment and rejects unknown keys", async () => {
    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Environment Project" })
      .expect(201);
    const projectId = project.body.id as string;

    for (const environment of TRACK_ENVIRONMENT_KEYS) {
      const created = await request(baseUrl)
        .post(`/api/projects/${projectId}/tracks`)
        .send({
          name: `${environment} track`,
          config: {
            version: 1,
            environment,
            segments: [createTrackSegment("straight", `${environment}-start`)],
            obstacles: [],
            models: [],
          },
        })
        .expect(201);
      expect(created.body.configHash).toMatch(/^[0-9a-f]{64}$/);
      const reloaded = await request(baseUrl).get(`/api/tracks/${created.body.id}`).expect(200);
      expect(JSON.parse(reloaded.body.configJson).environment).toBe(environment);
    }

    const rejected = await request(baseUrl)
      .post(`/api/projects/${projectId}/tracks`)
      .send({
        name: "Unknown environment",
        config: {
          version: 1,
          environment: "underwater",
          segments: [createTrackSegment("straight", "bad-start")],
          obstacles: [],
          models: [],
        },
      })
      .expect(400);
    expect(rejected.body.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "config.environment" })]),
    );

    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
  });

  it("validates GLB uploads, stores valid models and serves them back", async () => {
    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Model Project" })
      .expect(201);
    const projectId = project.body.id as string;

    const glb = buildGlb(validGlbJson());
    const upload = await request(baseUrl)
      .post(`/api/projects/${projectId}/media/glb`)
      .send({ name: "test-model.glb", dataBase64: glb.toString("base64") })
      .expect(201);
    expect(upload.body.report.valid).toBe(true);
    expect(upload.body.report.triangleCount).toBe(1);
    expect(upload.body.mediaAsset.mimeType).toBe("model/gltf-binary");
    expect(upload.body.mediaAsset.bytes).toBe(glb.byteLength);
    expect(upload.body.mediaAsset.checksum).toMatch(/^[0-9a-f]{64}$/);

    const download = await fetch(`${baseUrl}/api/media/${upload.body.mediaAsset.id}`);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toContain("model/gltf-binary");
    const downloaded = Buffer.from(await download.arrayBuffer());
    expect(Buffer.compare(downloaded, glb)).toBe(0);

    // A wrong container magic is rejected with the failing path.
    const invalid = buildGlb(validGlbJson(), 0x12345678);
    const rejected = await request(baseUrl)
      .post(`/api/projects/${projectId}/media/glb`)
      .send({ name: "broken.glb", dataBase64: invalid.toString("base64") })
      .expect(400);
    expect(rejected.body.message).toContain("GLB validation failed");
    expect(rejected.body.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "header.magic", code: "glb" })]),
    );

    await request(baseUrl)
      .post(`/api/projects/${projectId}/media/glb`)
      .send({ name: "", dataBase64: "AAAA" })
      .expect(400);
    await request(baseUrl)
      .post(`/api/projects/unknown-project/media/glb`)
      .send({ name: "test.glb", dataBase64: glb.toString("base64") })
      .expect(404);

    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
    // Media rows detach from the project instead of cascading, because the
    // schema treats assets as reusable library entries.
    await request(baseUrl).get(`/api/media/${upload.body.mediaAsset.id}`).expect(200);
  });

  it("serves the six race templates and rejects unknown keys", async () => {
    const list = await request(baseUrl).get("/api/race-templates").expect(200);
    expect(list.body).toHaveLength(6);
    expect(list.body.map((entry: { key: string }) => entry.key)).toEqual(
      expect.arrayContaining([
        "20-countries-extreme",
        "50-countries-survival",
        "100-countries-ultimate",
        "last-country-standing",
        "impossible-obstacle-challenge",
        "world-championship",
      ]),
    );
    const template = await request(baseUrl)
      .get("/api/race-templates/world-championship")
      .expect(200);
    expect(template.body).toMatchObject({
      version: 1,
      mode: "TOURNAMENT",
      participantCount: 32,
    });
    await request(baseUrl).get("/api/race-templates/not-a-template").expect(404);
  });

  it("simulates a saved 10-country track race, persists results and reuses runs", async () => {
    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Race Engine Project" })
      .expect(201);
    const projectId = project.body.id as string;

    const finishLine = createTrackSegment("finish-line", "finish-1", {
      x: 0,
      y: 0.05,
      z: 0,
    }) as Extract<TrackSegment, { type: "finish-line" }>;
    finishLine.parameters.width = 10;
    finishLine.parameters.depth = 6;
    finishLine.parameters.height = 0.1;
    const hammer = createObstacleInstance("rotating-hammer", "hammer-1", { x: 6, y: 1.1, z: 6 });
    const track = await request(baseUrl)
      .post(`/api/projects/${projectId}/tracks`)
      .send({
        name: "Finish Arena",
        config: {
          version: 1,
          environment: "stadium",
          segments: [finishLine],
          obstacles: [hammer],
          models: [],
        },
      })
      .expect(201);
    const trackId = track.body.id as string;

    const race = await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({
        name: "Ten Country Opener",
        seed: "0123456789abcdef",
        trackId,
        templateKey: "impossible-obstacle-challenge",
        config: {
          rules: {
            maxDurationSec: 30,
            finishLineRequired: true,
            eliminationMode: "NONE",
            countdownSec: 0,
          },
        },
      })
      .expect(201);
    const raceId = race.body.id as string;
    expect(race.body.raceType).toBe("FINISH_LINE");
    expect(race.body.trackId).toBe(trackId);
    expect(race.body.configJson).toContain('"templateKey":"impossible-obstacle-challenge"');

    const participants = COUNTRIES.slice(0, 10).map((country, index) => ({
      countryCode: country.code,
      colorPrimary: `#${(0x101010 + index * 0x030303).toString(16).padStart(6, "0").slice(-6)}`,
      colorSecondary: "#445566",
      marbleSize: 0.2,
      marbleMass: 1,
      material: "glass" as const,
    }));
    await request(baseUrl)
      .put(`/api/races/${raceId}/participants`)
      .send({ participants })
      .expect(200);

    const first = await request(baseUrl).post(`/api/races/${raceId}/simulate`).send({}).expect(201);
    expect(first.body.status).toBe("COMPLETED");
    expect(first.body.reused).toBe(false);
    expect(first.body.traceChecksum).toMatch(/^[0-9a-f]{64}$/);
    expect(first.body.frameCount).toBeGreaterThan(1);
    expect(first.body.durationTicks).toBe(first.body.frameCount);
    expect(first.body.result.completionReason).toBe("ALL_FINISHED");
    expect(first.body.result.standings).toHaveLength(10);
    expect(first.body.result.finishedCount).toBe(10);
    const winner = first.body.result.winner;
    expect(winner).toMatchObject({ placement: 1, status: "WINNER" });
    expect(
      first.body.result.standings.map((entry: { placement: number }) => entry.placement),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    const trace = await fetch(`${baseUrl}${first.body.traceUrl}`);
    expect(trace.status).toBe(200);
    expect(trace.headers.get("content-type")).toContain("application/octet-stream");
    expect(trace.headers.get("x-trace-checksum")).toBe(first.body.traceChecksum);
    const traceBytes = Buffer.from(await trace.arrayBuffer());
    expect(traceBytes.subarray(0, 4).toString("ascii")).toBe("MST1");

    const rawEvents = await fetch(`${baseUrl}${first.body.eventsFileUrl}`);
    expect(rawEvents.status).toBe(200);
    expect(rawEvents.headers.get("content-type")).toContain("application/x-ndjson");
    const rawEventsBytes = Buffer.from(await rawEvents.arrayBuffer());
    expect(traceBytes.byteLength + rawEventsBytes.byteLength).toBe(first.body.traceBytes);
    const parsedTrace = await verifyTraceBundle(traceBytes, rawEventsBytes, {
      checksum: first.body.traceChecksum,
      traceBytes: first.body.traceBytes,
    });
    expect(parsedTrace.marbleCount).toBe(10);
    expect(parsedTrace.snapshotCount).toBe(first.body.frameCount);
    expect(parsedTrace.durationTicks).toBe(first.body.durationTicks);
    expect(parsedTrace.combinedChecksum).toBe(first.body.traceChecksum);
    expect(parsedTrace.participants.map((entry) => entry.seedIndex)).toEqual(
      Array.from({ length: 10 }, (_, index) => index),
    );

    const events = await request(baseUrl).get(first.body.eventsUrl).expect(200);
    const eventTypes = events.body.events.map((entry: { type: string }) => entry.type);
    expect(eventTypes).toContain("finish");
    expect(eventTypes).toContain("winner");
    expect(eventTypes).toContain("celebration");
    expect(eventTypes).toContain("race.end");
    expect(eventTypes).not.toContain("elimination");
    expect(
      events.body.events.filter((entry: { type: string }) => entry.type === "finish"),
    ).toHaveLength(10);

    const results = await request(baseUrl).get(`/api/races/${raceId}/participants`).expect(200);
    const placements = results.body
      .map((row: { placement: number }) => row.placement)
      .sort((a: number, b: number) => a - b);
    expect(placements).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(results.body.filter((row: { isWinner: boolean }) => row.isWinner)).toHaveLength(1);
    expect(
      results.body.every((row: { eliminatedTick: number | null }) => row.eliminatedTick === null),
    ).toBe(true);

    const reused = await request(baseUrl)
      .post(`/api/races/${raceId}/simulate`)
      .send({})
      .expect(201);
    expect(reused.body.reused).toBe(true);
    expect(reused.body.id).toBe(first.body.id);
    expect(reused.body.traceChecksum).toBe(first.body.traceChecksum);

    const forced = await request(baseUrl)
      .post(`/api/races/${raceId}/simulate`)
      .send({ force: true })
      .expect(201);
    expect(forced.body.reused).toBe(false);
    expect(forced.body.id).not.toBe(first.body.id);
    expect(forced.body.traceChecksum).toBe(first.body.traceChecksum);
    expect(forced.body.result.standings).toEqual(first.body.result.standings);

    const runs = await request(baseUrl).get(`/api/races/${raceId}/runs`).expect(200);
    expect(runs.body.length).toBeGreaterThanOrEqual(2);
    const run = await request(baseUrl).get(`/api/runs/${first.body.id}`).expect(200);
    expect(run.body.race).toMatchObject({ id: raceId, trackId });

    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
  });

  it("detects elimination-zone falls, prevents duplicates and reports no winner", async () => {
    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Elimination Project" })
      .expect(201);
    const projectId = project.body.id as string;

    const hole = createTrackSegment("elimination-zone", "hole-1", {
      x: 0,
      y: 6.5,
      z: 0,
    }) as Extract<TrackSegment, { type: "elimination-zone" }>;
    hole.parameters.radius = 10;
    hole.parameters.height = 2;
    const track = await request(baseUrl)
      .post(`/api/projects/${projectId}/tracks`)
      .send({
        name: "Hole Arena",
        config: { version: 1, environment: "space", segments: [hole], obstacles: [], models: [] },
      })
      .expect(201);

    const race = await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({
        name: "Falling Six",
        seed: "fedcba9876543210",
        trackId: track.body.id,
        config: { rules: { maxDurationSec: 15, eliminationMode: "FALL_BELOW_Y" } },
      })
      .expect(201);
    const raceId = race.body.id as string;
    await request(baseUrl)
      .put(`/api/races/${raceId}/participants`)
      .send({
        participants: COUNTRIES.slice(10, 16).map((country, index) => ({
          countryCode: country.code,
          colorPrimary: `#${(0x203040 + index * 0x010101).toString(16).padStart(6, "0").slice(-6)}`,
          colorSecondary: "#556677",
          marbleSize: 0.2,
          marbleMass: 1,
          material: "glass" as const,
        })),
      })
      .expect(200);

    const run = await request(baseUrl).post(`/api/races/${raceId}/simulate`).send({}).expect(201);
    expect(run.body.status).toBe("COMPLETED");
    expect(run.body.result.winner).toBeNull();
    expect(run.body.result.completionReason).toBe("ELIMINATED_ALL");
    expect(run.body.result.eliminatedCount).toBe(6);
    expect(
      run.body.result.standings.every(
        (entry: { status: string; eliminatedTick: number | null }) =>
          entry.status === "ELIMINATED" && entry.eliminatedTick !== null,
      ),
    ).toBe(true);

    const events = await request(baseUrl).get(run.body.eventsUrl).expect(200);
    const eliminations = events.body.events.filter(
      (entry: { type: string }) => entry.type === "elimination",
    );
    expect(eliminations).toHaveLength(6);
    expect(
      new Set(eliminations.map((entry: { participantId: string }) => entry.participantId)).size,
    ).toBe(6);
    expect(events.body.events.map((entry: { type: string }) => entry.type)).not.toContain("winner");

    const results = await request(baseUrl).get(`/api/races/${raceId}/participants`).expect(200);
    expect(results.body.every((row: { isWinner: boolean }) => row.isWinner === false)).toBe(true);
    expect(results.body.every((row: { eliminatedTick: number }) => row.eliminatedTick > 0)).toBe(
      true,
    );

    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
  });

  it("rejects simulation without a track, without a roster or with bad rules", async () => {
    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Simulation Guards" })
      .expect(201);
    const projectId = project.body.id as string;

    const withoutTrack = await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({ name: "No Track" })
      .expect(201);
    await request(baseUrl)
      .put(`/api/races/${withoutTrack.body.id}/participants`)
      .send({
        participants: COUNTRIES.slice(0, 2).map((country) => ({
          countryCode: country.code,
          colorPrimary: "#112233",
          colorSecondary: "#445566",
          marbleSize: 0.2,
          marbleMass: 1,
          material: "glass" as const,
        })),
      })
      .expect(200);
    const noTrack = await request(baseUrl)
      .post(`/api/races/${withoutTrack.body.id}/simulate`)
      .send({})
      .expect(400);
    expect(noTrack.body.message).toContain("no track");

    const emptyRoster = await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({ name: "No Roster" })
      .expect(201);
    const noRoster = await request(baseUrl)
      .post(`/api/races/${emptyRoster.body.id}/simulate`)
      .send({})
      .expect(400);
    expect(noRoster.body.message).toContain("at least 2 participants");

    const templateProject = await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({ name: "Unknown Template", templateKey: "does-not-exist" })
      .expect(400);
    expect(templateProject.body.message).toContain("Unknown race template");

    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
  });

  it("gates a three-second countdown in the trace timeline", async () => {
    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Countdown Project" })
      .expect(201);
    const projectId = project.body.id as string;

    const finishLine = createTrackSegment("finish-line", "finish-1", {
      x: 0,
      y: 0.05,
      z: 0,
    }) as Extract<TrackSegment, { type: "finish-line" }>;
    finishLine.parameters.width = 10;
    finishLine.parameters.depth = 6;
    const track = await request(baseUrl)
      .post(`/api/projects/${projectId}/tracks`)
      .send({
        name: "Countdown Arena",
        config: {
          version: 1,
          environment: "stadium",
          segments: [finishLine],
          obstacles: [],
          models: [],
        },
      })
      .expect(201);

    const race = await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({
        name: "Countdown Opener",
        seed: "0011223344556677",
        raceType: "FINISH_LINE",
        trackId: track.body.id,
        config: {
          rules: {
            maxDurationSec: 30,
            countdownSec: 3,
            eliminationMode: "NONE",
            finishLineRequired: true,
          },
        },
      })
      .expect(201);
    const raceId = race.body.id as string;
    await request(baseUrl)
      .put(`/api/races/${raceId}/participants`)
      .send({
        participants: COUNTRIES.slice(0, 4).map((country, index) => ({
          countryCode: country.code,
          colorPrimary: `#${(0x303030 + index * 0x020202).toString(16).padStart(6, "0").slice(-6)}`,
          colorSecondary: "#667788",
          marbleSize: 0.2,
          marbleMass: 1,
          material: "glass" as const,
        })),
      })
      .expect(200);

    const run = await request(baseUrl).post(`/api/races/${raceId}/simulate`).send({}).expect(201);
    expect(run.body.result.countdownTicks).toBe(180);
    expect(run.body.result.raceStartTick).toBe(180);
    expect(run.body.result.countdownSeconds).toBe(3);

    const events = await request(baseUrl).get(run.body.eventsUrl).expect(200);
    const countdown = events.body.events.find(
      (entry: { type: string }) => entry.type === "race.countdown",
    );
    const start = events.body.events.find((entry: { type: string }) => entry.type === "race.start");
    expect(countdown.tick).toBe(0);
    expect(countdown.data.ticks).toBe(180);
    expect(start.tick).toBe(180);
    const finishes = events.body.events.filter(
      (entry: { type: string; tick: number }) => entry.type === "finish",
    );
    expect(finishes.length).toBe(4);
    expect(finishes.every((entry: { tick: number }) => entry.tick > 180)).toBe(true);

    const traceBytes = Buffer.from(
      await (await fetch(`${baseUrl}${run.body.traceUrl}`)).arrayBuffer(),
    );
    const eventsBytes = Buffer.from(
      await (await fetch(`${baseUrl}${run.body.eventsFileUrl}`)).arrayBuffer(),
    );
    const parsed = await verifyTraceBundle(traceBytes, eventsBytes, {
      checksum: run.body.traceChecksum,
      traceBytes: run.body.traceBytes,
    });
    expect(parsed.ticks[0]).toBe(0);
    expect(parsed.ticks[180]).toBe(180);
    expect(parsed.ticks[181]).toBe(181);
    const stride = parsed.marbleCount * 7;
    const spawn = parsed.frames.subarray(0, stride);
    for (let tick = 1; tick <= 180; tick += 1) {
      const frame = parsed.frames.subarray(tick * stride, (tick + 1) * stride);
      expect(Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength)).toEqual(
        Buffer.from(spawn.buffer, spawn.byteOffset, spawn.byteLength),
      );
    }

    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
  });

  it("executes every multi-round heat, advances the top half and persists series history", async () => {
    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Multi Round Project" })
      .expect(201);
    const projectId = project.body.id as string;

    const finishLine = createTrackSegment("finish-line", "finish-1", {
      x: 0,
      y: 0.05,
      z: 0,
    }) as Extract<TrackSegment, { type: "finish-line" }>;
    finishLine.parameters.width = 12;
    finishLine.parameters.depth = 6;
    const track = await request(baseUrl)
      .post(`/api/projects/${projectId}/tracks`)
      .send({
        name: "Round Arena",
        config: {
          version: 1,
          environment: "stadium",
          segments: [finishLine],
          obstacles: [],
          models: [],
        },
      })
      .expect(201);

    const race = await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({
        name: "Three Round Series",
        seed: "1111222233334444",
        raceType: "MULTI_ROUND",
        trackId: track.body.id,
        config: {
          rules: { rounds: 3, countdownSec: 0, maxDurationSec: 6, eliminationMode: "NONE" },
        },
      })
      .expect(201);
    const raceId = race.body.id as string;
    await request(baseUrl)
      .put(`/api/races/${raceId}/participants`)
      .send({
        participants: COUNTRIES.slice(0, 10).map((country, index) => ({
          countryCode: country.code,
          colorPrimary: `#${(0x404040 + index * 0x010101).toString(16).padStart(6, "0").slice(-6)}`,
          colorSecondary: "#778899",
          marbleSize: 0.2,
          marbleMass: 1,
          material: "glass" as const,
        })),
      })
      .expect(200);

    const first = await request(baseUrl).post(`/api/races/${raceId}/simulate`).send({}).expect(201);
    expect(first.body.result.completed).toBe(true);
    const series = first.body.result.series;
    expect(series.roundsExecuted).toBe(3);
    expect(series.heatCount).toBe(3);
    expect(
      series.heats.map((heat: { startTick: number; endTick: number }) => heat.startTick),
    ).toEqual([0, series.heats[0].endTick + 1, series.heats[1].endTick + 1]);
    expect(series.heats[0].participantIds).toHaveLength(10);
    expect(series.heats[1].participantIds).toHaveLength(5);
    expect(series.heats[2].participantIds).toHaveLength(3);
    expect(series.heats[0].advancedParticipantIds).toHaveLength(5);
    expect(series.heats[1].advancedParticipantIds).toHaveLength(3);
    expect(series.heats[2].advancedParticipantIds).toHaveLength(1);
    expect(new Set(series.heats[0].participantIds).size).toBe(10);
    expect(series.heats[1].participantIds.sort()).toEqual(
      [...series.heats[0].advancedParticipantIds].sort(),
    );
    expect(series.heats[2].participantIds.sort()).toEqual(
      [...series.heats[1].advancedParticipantIds].sort(),
    );
    expect(first.body.result.winner.placement).toBe(1);
    expect(first.body.result.winner.participantId).toBe(series.heats[2].advancedParticipantIds[0]);
    expect(
      first.body.result.standings.map((entry: { placement: number }) => entry.placement),
    ).toEqual(Array.from({ length: 10 }, (_, index) => index + 1));
    expect(
      series.heats.every((heat: { participantIds: string[] }) =>
        heat.participantIds.every(
          (participantId: string) => typeof participantId === "string" && participantId.length > 0,
        ),
      ),
    ).toBe(true);

    const heatRows = await request(baseUrl).get(first.body.heatsUrl).expect(200);
    expect(heatRows.body).toHaveLength(3);
    expect(
      heatRows.body.map((row: { round: number; heat: number }) => [row.round, row.heat]),
    ).toEqual([
      [1, 0],
      [2, 0],
      [3, 0],
    ]);
    expect(heatRows.body.every((row: { countdownTicks: number }) => row.countdownTicks === 0)).toBe(
      true,
    );

    const traceBytes = Buffer.from(
      await (await fetch(`${baseUrl}${first.body.traceUrl}`)).arrayBuffer(),
    );
    const eventsBytes = Buffer.from(
      await (await fetch(`${baseUrl}${first.body.eventsFileUrl}`)).arrayBuffer(),
    );
    const parsed = await verifyTraceBundle(traceBytes, eventsBytes, {
      checksum: first.body.traceChecksum,
      traceBytes: first.body.traceBytes,
    });
    expect(parsed.marbleCount).toBe(10);
    expect(parsed.snapshotCount).toBe(first.body.frameCount);
    expect(parsed.durationTicks).toBe(first.body.durationTicks);

    const forced = await request(baseUrl)
      .post(`/api/races/${raceId}/simulate`)
      .send({ force: true })
      .expect(201);
    expect(forced.body.traceChecksum).toBe(first.body.traceChecksum);
    expect(forced.body.result.standings).toEqual(first.body.result.standings);
    expect(forced.body.result.series).toEqual(first.body.result.series);

    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
  });

  it("converges small multi-round fields without scheduling one-marble heats", async () => {
    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Small Multi Round Project" })
      .expect(201);
    const projectId = project.body.id as string;

    const finishLine = createTrackSegment("finish-line", "finish-1", {
      x: 0,
      y: 0.05,
      z: 0,
    }) as Extract<TrackSegment, { type: "finish-line" }>;
    finishLine.parameters.width = 12;
    finishLine.parameters.depth = 6;
    const track = await request(baseUrl)
      .post(`/api/projects/${projectId}/tracks`)
      .send({
        name: "Small Round Arena",
        config: {
          version: 1,
          environment: "stadium",
          segments: [finishLine],
          obstacles: [],
          models: [],
        },
      })
      .expect(201);

    const createRace = async (name: string, count: number): Promise<string> => {
      const race = await request(baseUrl)
        .post(`/api/projects/${projectId}/races`)
        .send({
          name,
          seed: `0${count}22334455667788`,
          raceType: "MULTI_ROUND",
          trackId: track.body.id,
          config: {
            rules: { rounds: 3, countdownSec: 0, maxDurationSec: 5, eliminationMode: "NONE" },
          },
        })
        .expect(201);
      await request(baseUrl)
        .put(`/api/races/${race.body.id}/participants`)
        .send({
          participants: COUNTRIES.slice(0, count).map((country, index) => ({
            countryCode: country.code,
            colorPrimary: `#${(0x707070 + index * 0x010101).toString(16).padStart(6, "0").slice(-6)}`,
            colorSecondary: "#aabbcc",
            marbleSize: 0.2,
            marbleMass: 1,
            material: "glass" as const,
          })),
        })
        .expect(200);
      return race.body.id as string;
    };

    // Two marbles: the first heat crowns the champion instead of scheduling a
    // one-marble round two, even though three rounds are configured.
    const twoRaceId = await createRace("Two Marble Series", 2);
    const twoRun = await request(baseUrl)
      .post(`/api/races/${twoRaceId}/simulate`)
      .send({})
      .expect(201);
    const twoSeries = twoRun.body.result.series;
    expect(twoSeries.roundsExecuted).toBe(1);
    expect(twoSeries.heatCount).toBe(1);
    expect(twoSeries.heats[0].participantIds).toHaveLength(2);
    expect(twoSeries.heats[0].advancedParticipantIds).toHaveLength(1);
    expect(twoRun.body.result.winner.participantId).toBe(
      twoSeries.heats[0].advancedParticipantIds[0],
    );
    const twoHeatRows = await request(baseUrl).get(twoRun.body.heatsUrl).expect(200);
    expect(twoHeatRows.body).toHaveLength(1);
    expect(twoHeatRows.body[0].participantIds).toHaveLength(2);

    // Three marbles: two rounds, stopping as soon as one survivor remains.
    const threeRaceId = await createRace("Three Marble Series", 3);
    const threeRun = await request(baseUrl)
      .post(`/api/races/${threeRaceId}/simulate`)
      .send({})
      .expect(201);
    const threeSeries = threeRun.body.result.series;
    expect(threeSeries.roundsExecuted).toBe(2);
    expect(threeSeries.heatCount).toBe(2);
    expect(
      threeSeries.heats.map((heat: { participantIds: string[] }) => heat.participantIds.length),
    ).toEqual([3, 2]);
    expect(
      threeSeries.heats.map(
        (heat: { advancedParticipantIds: string[] }) => heat.advancedParticipantIds.length,
      ),
    ).toEqual([2, 1]);
    expect(
      threeSeries.heats.every(
        (heat: { participantIds: string[] }) => heat.participantIds.length >= 2,
      ),
    ).toBe(true);
    expect([...threeSeries.heats[1].participantIds].sort()).toEqual(
      [...threeSeries.heats[0].advancedParticipantIds].sort(),
    );
    expect(threeRun.body.result.winner.participantId).toBe(
      threeSeries.heats[1].advancedParticipantIds[0],
    );
    expect(
      threeRun.body.result.standings.map((entry: { placement: number }) => entry.placement),
    ).toEqual([1, 2, 3]);

    const events = await request(baseUrl).get(threeRun.body.eventsUrl).expect(200);
    const heatEnds = events.body.events.filter(
      (entry: { type: string }) => entry.type === "series.heat.end",
    );
    expect(heatEnds).toHaveLength(2);
    expect(
      heatEnds.map((entry: { data: { advanceReason: string } }) => entry.data.advanceReason),
    ).toEqual(["WINNER", "WINNER"]);
    expect(
      heatEnds.map(
        (entry: { data: { advancedParticipantIds: string[] } }) =>
          entry.data.advancedParticipantIds.length,
      ),
    ).toEqual([2, 1]);

    const threeHeatRows = await request(baseUrl).get(threeRun.body.heatsUrl).expect(200);
    expect(threeHeatRows.body.map((row: { round: number }) => row.round)).toEqual([1, 2]);
    expect(threeHeatRows.body.every((row: { status: string }) => row.status === "COMPLETED")).toBe(
      true,
    );

    const forced = await request(baseUrl)
      .post(`/api/races/${threeRaceId}/simulate`)
      .send({ force: true })
      .expect(201);
    expect(forced.body.traceChecksum).toBe(threeRun.body.traceChecksum);
    expect(forced.body.result.series).toEqual(threeSeries);

    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
  });

  it("executes a tournament bracket with byes and one champion", async () => {
    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Tournament Project" })
      .expect(201);
    const projectId = project.body.id as string;

    const finishLine = createTrackSegment("finish-line", "finish-1", {
      x: 0,
      y: 0.05,
      z: 0,
    }) as Extract<TrackSegment, { type: "finish-line" }>;
    finishLine.parameters.width = 12;
    finishLine.parameters.depth = 6;
    const track = await request(baseUrl)
      .post(`/api/projects/${projectId}/tracks`)
      .send({
        name: "Bracket Arena",
        config: {
          version: 1,
          environment: "stadium",
          segments: [finishLine],
          obstacles: [],
          models: [],
        },
      })
      .expect(201);

    const race = await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({
        name: "Five Marble Bracket",
        seed: "aaaabbbbccccdddd",
        raceType: "TOURNAMENT",
        trackId: track.body.id,
        config: {
          rules: {
            tournamentHeatSize: 2,
            countdownSec: 0,
            maxDurationSec: 6,
            eliminationMode: "FALL_BELOW_Y",
          },
        },
      })
      .expect(201);
    const raceId = race.body.id as string;
    await request(baseUrl)
      .put(`/api/races/${raceId}/participants`)
      .send({
        participants: COUNTRIES.slice(0, 5).map((country, index) => ({
          countryCode: country.code,
          colorPrimary: `#${(0x505050 + index * 0x010101).toString(16).padStart(6, "0").slice(-6)}`,
          colorSecondary: "#8899aa",
          marbleSize: 0.2,
          marbleMass: 1,
          material: "glass" as const,
        })),
      })
      .expect(200);

    const run = await request(baseUrl).post(`/api/races/${raceId}/simulate`).send({}).expect(201);
    const series = run.body.result.series;
    expect(series.roundsExecuted).toBe(3);
    expect(series.heatCount).toBe(6);
    const byes = series.heats.filter((heat: { bye: boolean }) => heat.bye);
    expect(byes.length).toBeGreaterThanOrEqual(2);

    const rounds = new Map<number, { participantIds: string[]; advanced: string[] }[]>();
    for (const heat of series.heats) {
      const bucket = rounds.get(heat.round) ?? [];
      bucket.push({ participantIds: heat.participantIds, advanced: heat.advancedParticipantIds });
      rounds.set(heat.round, bucket);
    }
    expect([...rounds.keys()].sort()).toEqual([1, 2, 3]);
    for (const heats of rounds.values()) {
      const participants = heats.flatMap((heat) => heat.participantIds);
      expect(new Set(participants).size).toBe(participants.length);
      const advanced = heats.flatMap((heat) => heat.advanced);
      expect(advanced).toHaveLength(heats.length);
      expect(new Set(advanced).size).toBe(advanced.length);
    }
    const finalHeat = series.heats[series.heats.length - 1];
    expect(finalHeat.round).toBe(3);
    expect(finalHeat.advancedParticipantIds).toHaveLength(1);
    expect(run.body.result.winner.participantId).toBe(finalHeat.advancedParticipantIds[0]);
    expect(run.body.result.winner.placement).toBe(1);
    expect(
      run.body.result.standings.map((entry: { placement: number }) => entry.placement),
    ).toEqual([1, 2, 3, 4, 5]);

    const heatRows = await request(baseUrl).get(run.body.heatsUrl).expect(200);
    expect(heatRows.body).toHaveLength(6);
    expect(heatRows.body.map((row: { round: number }) => row.round)).toEqual([1, 1, 1, 2, 2, 3]);

    const traceBytes = Buffer.from(
      await (await fetch(`${baseUrl}${run.body.traceUrl}`)).arrayBuffer(),
    );
    const eventsBytes = Buffer.from(
      await (await fetch(`${baseUrl}${run.body.eventsFileUrl}`)).arrayBuffer(),
    );
    const parsed = await verifyTraceBundle(traceBytes, eventsBytes, {
      checksum: run.body.traceChecksum,
      traceBytes: run.body.traceBytes,
    });
    expect(parsed.marbleCount).toBe(5);
    expect(parsed.snapshotCount).toBe(run.body.frameCount);
    const eventTypes = (await request(baseUrl).get(run.body.eventsUrl).expect(200)).body.events.map(
      (entry: { type: string }) => entry.type,
    );
    expect(eventTypes).toContain("series.end");
    expect(eventTypes.filter((type: string) => type === "series.heat")).toHaveLength(6);

    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
  });

  it("serializes concurrent simulations for one race and reuses the completed run", async () => {
    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Concurrency Project" })
      .expect(201);
    const projectId = project.body.id as string;

    const finishLine = createTrackSegment("finish-line", "finish-1", {
      x: 0,
      y: 0.05,
      z: 0,
    }) as Extract<TrackSegment, { type: "finish-line" }>;
    finishLine.parameters.width = 8;
    finishLine.parameters.depth = 6;
    const track = await request(baseUrl)
      .post(`/api/projects/${projectId}/tracks`)
      .send({
        name: "Concurrency Arena",
        config: {
          version: 1,
          environment: "stadium",
          segments: [finishLine],
          obstacles: [],
          models: [],
        },
      })
      .expect(201);

    const race = await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({
        name: "Concurrent Sprint",
        seed: "1234123412341234",
        raceType: "FINISH_LINE",
        trackId: track.body.id,
        config: {
          rules: {
            maxDurationSec: 20,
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
      .send({
        participants: COUNTRIES.slice(0, 3).map((country, index) => ({
          countryCode: country.code,
          colorPrimary: `#${(0x606060 + index * 0x010101).toString(16).padStart(6, "0").slice(-6)}`,
          colorSecondary: "#99aabb",
          marbleSize: 0.2,
          marbleMass: 1,
          material: "glass" as const,
        })),
      })
      .expect(200);

    const [left, right] = await Promise.all([
      request(baseUrl).post(`/api/races/${raceId}/simulate`).send({}).expect(201),
      request(baseUrl).post(`/api/races/${raceId}/simulate`).send({}).expect(201),
    ]);
    expect(left.body.id).toBe(right.body.id);
    expect(left.body.traceChecksum).toBe(right.body.traceChecksum);
    expect([left.body.reused, right.body.reused].filter(Boolean)).toHaveLength(1);

    const runs = await request(baseUrl).get(`/api/races/${raceId}/runs`).expect(200);
    expect(runs.body).toHaveLength(1);
    const stored = await request(baseUrl).get(`/api/races/${raceId}`).expect(200);
    expect(stored.body.status).toBe("COMPLETED");
    const heats = await request(baseUrl).get(left.body.heatsUrl).expect(200);
    expect(heats.body).toHaveLength(1);

    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
  });

  it("marks a failed simulation FAILED, restores READY and never reuses it", async () => {
    const finishLine = createTrackSegment("finish-line", "finish-1", {
      x: 0,
      y: 0.05,
      z: 0,
    }) as Extract<TrackSegment, { type: "finish-line" }>;
    finishLine.parameters.width = 8;
    finishLine.parameters.depth = 6;
    const trackConfig = {
      version: 1,
      environment: "stadium",
      segments: [finishLine],
      obstacles: [],
      models: [],
    };
    const marbleRoster = (count: number) =>
      COUNTRIES.slice(0, count).map((country, index) => ({
        countryCode: country.code,
        colorPrimary: `#${(0x808080 + index * 0x010101).toString(16).padStart(6, "0").slice(-6)}`,
        colorSecondary: "#bbccdd",
        marbleSize: 0.2,
        marbleMass: 1,
        material: "glass" as const,
      }));

    // A healthy run first: the forced failure must not damage its bundle.
    const healthyProject = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Healthy Trace Project" })
      .expect(201);
    const healthyProjectId = healthyProject.body.id as string;
    const healthyTrack = await request(baseUrl)
      .post(`/api/projects/${healthyProjectId}/tracks`)
      .send({ name: "Healthy Arena", config: trackConfig })
      .expect(201);
    const healthyRace = await request(baseUrl)
      .post(`/api/projects/${healthyProjectId}/races`)
      .send({
        name: "Healthy Sprint",
        seed: "9999888877776666",
        raceType: "FINISH_LINE",
        trackId: healthyTrack.body.id,
        config: {
          rules: {
            maxDurationSec: 20,
            countdownSec: 0,
            eliminationMode: "NONE",
            finishLineRequired: true,
          },
        },
      })
      .expect(201);
    await request(baseUrl)
      .put(`/api/races/${healthyRace.body.id}/participants`)
      .send({ participants: marbleRoster(2) })
      .expect(200);
    const healthyRun = await request(baseUrl)
      .post(`/api/races/${healthyRace.body.id}/simulate`)
      .send({})
      .expect(201);
    expect(healthyRun.body.status).toBe("COMPLETED");

    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Failure Project" })
      .expect(201);
    const projectId = project.body.id as string;
    const track = await request(baseUrl)
      .post(`/api/projects/${projectId}/tracks`)
      .send({ name: "Failure Arena", config: trackConfig })
      .expect(201);
    const race = await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({
        name: "Blocked Sprint",
        seed: "5555444433332222",
        raceType: "FINISH_LINE",
        trackId: track.body.id,
        config: {
          rules: {
            maxDurationSec: 20,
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
      .send({ participants: marbleRoster(2) })
      .expect(200);

    // Occupy the project's storage path with a file: the heat executes, then
    // the atomic trace write fails with ENOTDIR.
    mkdirSync(path.join(storageRoot, "projects"), { recursive: true });
    const blocker = path.join(storageRoot, "projects", projectId);
    writeFileSync(blocker, "not a directory");

    const failed = await request(baseUrl).post(`/api/races/${raceId}/simulate`).send({});
    expect(failed.status).toBe(500);

    const failedRuns = await request(baseUrl).get(`/api/races/${raceId}/runs`).expect(200);
    expect(failedRuns.body).toHaveLength(1);
    const failedRun = failedRuns.body[0] as {
      id: string;
      status: string;
      traceChecksum: string | null;
      errorMessage: string | null;
    };
    expect(failedRun.status).toBe("FAILED");
    expect(failedRun.errorMessage).toContain("ENOTDIR");
    expect(failedRun.traceChecksum).toBeNull();
    await request(baseUrl).get(`/api/runs/${failedRun.id}/trace`).expect(404);

    const stateAfterFailure = await request(baseUrl).get(`/api/races/${raceId}`).expect(200);
    expect(stateAfterFailure.body.status).toBe("READY");

    // The verified bundle from the healthy race is still served untouched.
    const healthyTrace = await fetch(`${baseUrl}${healthyRun.body.traceUrl}`);
    expect(healthyTrace.status).toBe(200);
    expect(
      Buffer.from(await healthyTrace.arrayBuffer())
        .subarray(0, 4)
        .toString("ascii"),
    ).toBe("MST1");

    rmSync(blocker, { force: true });
    const retried = await request(baseUrl)
      .post(`/api/races/${raceId}/simulate`)
      .send({})
      .expect(201);
    expect(retried.body.status).toBe("COMPLETED");
    expect(retried.body.reused).toBe(false);
    expect(retried.body.id).not.toBe(failedRun.id);

    const runsAfterRetry = await request(baseUrl).get(`/api/races/${raceId}/runs`).expect(200);
    expect(runsAfterRetry.body).toHaveLength(2);
    expect(runsAfterRetry.body.map((row: { status: string }) => row.status).sort()).toEqual([
      "COMPLETED",
      "FAILED",
    ]);
    const stateAfterRetry = await request(baseUrl).get(`/api/races/${raceId}`).expect(200);
    expect(stateAfterRetry.body.status).toBe("COMPLETED");

    // The failed attempt left no partial trace behind.
    expect(
      existsSync(path.join(storageRoot, "projects", projectId, "runs", `${failedRun.id}.mst`)),
    ).toBe(false);

    await request(baseUrl).delete(`/api/projects/${healthyProjectId}`).expect(200);
    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
  });

  it("round-trips a camera timeline exactly and rejects invalid sequences", async () => {
    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Camera Project" })
      .expect(201);
    const projectId = project.body.id as string;
    const race = await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({ name: "Camera Race", seed: "aaaabbbbccccdddd" })
      .expect(201);
    const raceId = race.body.id as string;

    await request(baseUrl).get(`/api/races/${raceId}/camera`).expect(404);

    const pose = {
      anchor: "field",
      marbleSeedIndex: null,
      yawDeg: -24,
      pitchDeg: 28,
      distance: 32,
      zoom: 1,
      fov: 44,
      targetOffset: { x: 0, y: 0, z: 0 },
    };
    const config = {
      version: 1,
      aspect: "vertical",
      overlays: { title: true, leaderboard: false, eliminations: true },
      shots: [
        {
          id: "shot-1",
          name: "Establish",
          rig: "stadium",
          durationSec: 5,
          easing: "ease-in-out",
          transition: "cut",
          transitionSec: 0,
          from: pose,
          to: { ...pose, distance: 26 },
        },
        {
          id: "shot-2",
          name: "Leader",
          rig: "follow",
          durationSec: 4,
          easing: "smoothstep",
          transition: "smooth",
          transitionSec: 0.8,
          from: { ...pose, anchor: "leader" },
          to: { ...pose, anchor: "leader", pitchDeg: 18 },
        },
      ],
    };

    const saved = await request(baseUrl)
      .put(`/api/races/${raceId}/camera`)
      .send({ config })
      .expect(200);
    expect(saved.body.raceId).toBe(raceId);
    expect(saved.body.projectId).toBe(projectId);
    expect(saved.body.aspect).toBe("vertical");
    expect(saved.body.configHash).toMatch(/^[0-9a-f]{64}$/);
    expect(saved.body.configJson).toBe(canonicalize(config));

    const loaded = await request(baseUrl).get(`/api/races/${raceId}/camera`).expect(200);
    expect(JSON.parse(loaded.body.configJson)).toEqual(config);
    expect(loaded.body.configHash).toBe(saved.body.configHash);

    const resaved = await request(baseUrl)
      .put(`/api/races/${raceId}/camera`)
      .send({ config })
      .expect(200);
    expect(resaved.body.id).toBe(saved.body.id);
    expect(resaved.body.configHash).toBe(saved.body.configHash);

    const changed = {
      ...config,
      shots: config.shots.map((shot) =>
        shot.id === "shot-1" ? { ...shot, durationSec: 6.5, name: "Wide open" } : shot,
      ),
    };
    const updated = await request(baseUrl)
      .put(`/api/races/${raceId}/camera`)
      .send({ config: changed })
      .expect(200);
    expect(updated.body.configHash).not.toBe(saved.body.configHash);
    const changedLoad = await request(baseUrl).get(`/api/races/${raceId}/camera`).expect(200);
    expect(JSON.parse(changedLoad.body.configJson)).toEqual(changed);

    const marbleWithoutSeed = {
      ...config,
      shots: [
        {
          ...config.shots[0]!,
          from: { ...pose, anchor: "marble", marbleSeedIndex: null },
        },
      ],
    };
    await request(baseUrl)
      .put(`/api/races/${raceId}/camera`)
      .send({ config: marbleWithoutSeed })
      .expect(400);
    await request(baseUrl)
      .put(`/api/races/${raceId}/camera`)
      .send({ config: { ...config, shots: [] } })
      .expect(400);

    await request(baseUrl).delete(`/api/races/${raceId}/camera`).expect(200);
    await request(baseUrl).get(`/api/races/${raceId}/camera`).expect(404);
    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
  });

  it("serves the licensed audio catalog and blocks unlicensed assets", async () => {
    const catalog = await request(baseUrl).get("/api/audio/assets").expect(200);
    expect(catalog.body.sampleRate).toBe(48_000);
    expect(catalog.body.loudnessTargetLufs).toBe(-14);
    const assets = catalog.body.assets as Array<{
      id: string;
      kind: string;
      category: string;
      selectable: boolean;
      fileUrl: string;
      license: { name: string } | null;
    }>;
    const click = assets.find((asset) => asset.id === "sfx-click");
    expect(click).toMatchObject({
      id: "sfx-click",
      kind: "sfx",
      category: "click",
      selectable: true,
      fileUrl: "/api/audio/assets/sfx-click/file",
    });
    expect(click?.license?.name).toBe("CC0-1.0");
    for (const id of [
      "music-intro-drift",
      "music-race-drive",
      "music-outro-calm",
      "sfx-countdown",
      "sfx-go",
      "sfx-elimination",
      "sfx-finish",
      "sfx-winner",
      "sfx-celebration",
    ]) {
      const asset = assets.find((entry) => entry.id === id);
      expect(asset?.selectable, id).toBe(true);
      expect(asset?.license?.name, id).toBe("CC0-1.0");
    }
    const unlicensed = assets.find((asset) => asset.id === "music-unlicensed");
    expect(unlicensed?.selectable).toBe(false);
    expect(unlicensed?.license).toBeNull();

    const fileResponse = await fetch(`${baseUrl}/api/audio/assets/sfx-click/file`);
    expect(fileResponse.status).toBe(200);
    expect(fileResponse.headers.get("content-type")).toBe("audio/wav");
    expect(fileResponse.headers.get("accept-ranges")).toBe("bytes");
    const wav = Buffer.from(await fileResponse.arrayBuffer());
    expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(wav.subarray(8, 12).toString("ascii")).toBe("WAVE");
    expect(wav.byteLength).toBeGreaterThan(44);

    const range = await fetch(`${baseUrl}/api/audio/assets/sfx-click/file`, {
      headers: { Range: "bytes=0-11" },
    });
    expect(range.status).toBe(206);
    expect(range.headers.get("content-range")).toBe(`bytes 0-11/${wav.byteLength}`);
    const rangeBytes = Buffer.from(await range.arrayBuffer());
    expect(rangeBytes.byteLength).toBe(12);
    expect(rangeBytes.subarray(0, 4).toString("ascii")).toBe("RIFF");

    const head = await fetch(`${baseUrl}/api/audio/assets/sfx-click/file`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(wav.byteLength));

    await request(baseUrl).get("/api/audio/assets/music-unlicensed/file").expect(403);
    await request(baseUrl).get("/api/audio/assets/not-an-asset/file").expect(404);
    await request(baseUrl)
      .get("/api/audio/assets/sfx-click/file")
      .set("Range", "bytes=999999-")
      .expect(416);
  });

  it("queues, claims and completes a render job with protected trace ranges and downloads", async () => {
    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Render Project" })
      .expect(201);
    const projectId = project.body.id as string;

    const finishLine = createTrackSegment("finish-line", "finish-render", {
      x: 0,
      y: 0.05,
      z: 0,
    }) as Extract<TrackSegment, { type: "finish-line" }>;
    finishLine.parameters.width = 8;
    finishLine.parameters.depth = 6;
    const track = await request(baseUrl)
      .post(`/api/projects/${projectId}/tracks`)
      .send({
        name: "Render Arena",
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
        name: "Render Sprint",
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

    // A race that has not been simulated cannot be rendered.
    const idleRace = await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({
        name: "Idle Sprint",
        seed: "0011223344556677",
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
    const unsimulated = await request(baseUrl)
      .post(`/api/races/${idleRace.body.id}/render-jobs`)
      .send({ preset: "DRAFT" })
      .expect(400);
    expect(unsimulated.body.message).toContain("Simulate the race");

    await request(baseUrl)
      .post(`/api/races/${raceId}/render-jobs`)
      .send({ preset: "ULTRA" })
      .expect(400);
    await request(baseUrl).post("/api/races/missing-race/render-jobs").send({}).expect(404);

    const simulation = await request(baseUrl)
      .post(`/api/races/${raceId}/simulate`)
      .send({})
      .expect(201);
    expect(simulation.body.status).toBe("COMPLETED");

    // Phase 8 options are validated and the licensing gate rejects unlicensed
    // or unknown audio selections before a job is queued.
    await request(baseUrl)
      .post(`/api/races/${raceId}/render-jobs`)
      .send({ preset: "DRAFT", options: { filename: "../escape" } })
      .expect(400);
    await request(baseUrl)
      .post(`/api/races/${raceId}/render-jobs`)
      .send({ preset: "DRAFT", options: { audio: { unknownKey: true } } })
      .expect(400);
    const unknownTrack = await request(baseUrl)
      .post(`/api/races/${raceId}/render-jobs`)
      .send({ preset: "DRAFT", options: { audio: { raceTrackId: "not-a-track" } } })
      .expect(400);
    expect(unknownTrack.body.message).toContain("AUDIO_ASSET_UNKNOWN");
    const unlicensedTrack = await request(baseUrl)
      .post(`/api/races/${raceId}/render-jobs`)
      .send({ preset: "DRAFT", options: { audio: { raceTrackId: "music-unlicensed" } } })
      .expect(400);
    expect(unlicensedTrack.body.message).toContain("AUDIO_ASSET_UNLICENSED");
    const wrongSlot = await request(baseUrl)
      .post(`/api/races/${raceId}/render-jobs`)
      .send({ preset: "DRAFT", options: { audio: { introTrackId: "music-race-drive" } } })
      .expect(400);
    expect(wrongSlot.body.message).toContain("AUDIO_ASSET_CATEGORY");
    // A muted, unlicensed selection is still refused.
    const mutedUnlicensed = await request(baseUrl)
      .post(`/api/races/${raceId}/render-jobs`)
      .send({
        preset: "DRAFT",
        options: { audio: { music: false, sfx: false, raceTrackId: "music-unlicensed" } },
      })
      .expect(400);
    expect(mutedUnlicensed.body.message).toContain("AUDIO_ASSET_UNLICENSED");

    const created = await request(baseUrl)
      .post(`/api/races/${raceId}/render-jobs`)
      .send({ preset: "DRAFT" })
      .expect(201);
    const jobId = created.body.id as string;
    expect(created.body).toMatchObject({
      raceId,
      projectId,
      preset: "DRAFT",
      type: "LONG_FORM",
      width: 1280,
      height: 720,
      fps: 30,
      status: "QUEUED",
      progress: 0,
      attempt: 0,
      downloadUrl: null,
      export: null,
    });
    expect(created.body.options).toEqual({
      overlays: {
        title: true,
        leaderboard: true,
        eliminations: true,
        labels: true,
        winner: true,
        intro: true,
        outro: true,
      },
      audio: {
        music: true,
        sfx: true,
        introTrackId: null,
        raceTrackId: null,
        outroTrackId: null,
        musicVolume: 0.55,
        sfxVolume: 0.8,
        ducking: true,
      },
      filename: null,
    });
    expect(created.body.simulationRunId).toBe(simulation.body.id);
    expect(created.body.logsUrl).toBe(`/api/render-jobs/${jobId}/logs`);

    // Only one job may occupy the global render slot.
    await request(baseUrl)
      .post(`/api/races/${raceId}/render-jobs`)
      .send({ preset: "DRAFT" })
      .expect(409);
    const listed = await request(baseUrl).get(`/api/render-jobs?raceId=${raceId}`).expect(200);
    expect(listed.body).toHaveLength(1);
    expect(listed.body[0].id).toBe(jobId);

    // Worker control requires the shared secret.
    await request(baseUrl)
      .post("/api/internal/jobs/claim")
      .send({ workerId: "worker-a" })
      .expect(401);
    await request(baseUrl)
      .post("/api/internal/jobs/claim")
      .set("x-worker-token", "not-the-token")
      .send({ workerId: "worker-a" })
      .expect(401);

    const claimed = await request(baseUrl)
      .post("/api/internal/jobs/claim")
      .set("x-worker-token", workerToken)
      .send({ workerId: "worker-a" })
      .expect(201);
    const claim = claimed.body as {
      job: {
        id: string;
        pageToken: string;
        preset: string;
        expectedFrames: number;
        fps: number;
        options: {
          overlays: Record<string, boolean>;
          audio: Record<string, unknown>;
          filename: string | null;
        };
      };
      run: {
        id: string;
        traceRunId: string;
        traceUrl: string;
        eventsUrl: string;
        traceChecksum: string;
        traceBytes: number;
        expectedFrames: number;
      };
      track: { config: { segments: unknown[] } };
      participants: Array<{ countryCode: string; seedIndex: number }>;
      camera: unknown;
      result: { trace?: { snapshotCount?: number } };
    };
    expect(claim.job.id).toBe(jobId);
    expect(claim.job.preset).toBe("DRAFT");
    expect(claim.job.options).toEqual(created.body.options);
    expect(claim.job.options.audio.music).toBe(true);
    expect(claim.job.expectedFrames).toBeGreaterThan(0);
    expect(claim.job.expectedFrames).toBe(claim.run.expectedFrames);
    expect(claim.job.pageToken).toMatch(/^[0-9a-f]{64}$/);
    expect(claim.run.id).toBe(simulation.body.id);
    // Trace metadata uses the content-derived identity, not the database id.
    expect(claim.run.traceRunId).toBe(`trace_${simulation.body.configHash.slice(0, 32)}`);
    expect(claim.run.traceRunId).not.toBe(claim.run.id);
    expect(claim.run.traceUrl).toBe(`/api/internal/jobs/${jobId}/trace`);
    expect(claim.run.eventsUrl).toBe(`/api/internal/jobs/${jobId}/events`);
    expect(claim.run.traceChecksum).toBe(simulation.body.traceChecksum);
    expect(claim.run.traceBytes).toBe(simulation.body.traceBytes);
    expect(claim.track.config.segments).toHaveLength(1);
    expect(claim.participants.map((row) => row.countryCode)).toEqual(
      roster.map((row) => row.countryCode),
    );
    expect(claim.camera).toBeNull();
    expect(claim.result.trace?.snapshotCount).toBeGreaterThan(0);

    const emptyClaim = await request(baseUrl)
      .post("/api/internal/jobs/claim")
      .set("x-worker-token", workerToken)
      .send({ workerId: "worker-a" })
      .expect(201);
    expect(emptyClaim.body).toEqual({ job: null });

    await request(baseUrl)
      .post(`/api/internal/jobs/${jobId}/heartbeat`)
      .set("x-worker-token", workerToken)
      .send({ workerId: "worker-b" })
      .expect(409);
    const beat = await request(baseUrl)
      .post(`/api/internal/jobs/${jobId}/heartbeat`)
      .set("x-worker-token", workerToken)
      .send({ workerId: "worker-a", stage: "CAPTURING", progress: 0.25 })
      .expect(201);
    expect(beat.body).toEqual({ cancelRequested: false, status: "PREPARING" });

    // The trace is invisible without the single-use page token.
    await request(baseUrl).get(`/api/internal/jobs/${jobId}/trace`).expect(401);
    await request(baseUrl)
      .get(`/api/internal/jobs/${jobId}/trace`)
      .set("x-render-token", "0".repeat(64))
      .expect(401);

    const traceUrl = `${baseUrl}/api/internal/jobs/${jobId}/trace?token=${claim.job.pageToken}`;
    const trace = await fetch(traceUrl);
    expect(trace.status).toBe(200);
    expect(trace.headers.get("accept-ranges")).toBe("bytes");
    expect(trace.headers.get("etag")).toBe(`"${claim.run.traceChecksum}"`);
    expect(trace.headers.get("x-trace-checksum")).toBe(claim.run.traceChecksum);
    const traceBuffer = Buffer.from(await trace.arrayBuffer());
    // `traceBytes` is the combined snapshot + event size; the served file is
    // the snapshot bundle alone, so trust the response length here.
    const servedTraceBytes = traceBuffer.byteLength;
    expect(servedTraceBytes).toBe(Number(trace.headers.get("content-length")));
    expect(servedTraceBytes).toBeGreaterThan(40);
    expect(traceBuffer.subarray(0, 4).toString("ascii")).toBe("MST1");

    const partial = await fetch(traceUrl, { headers: { Range: "bytes=0-39" } });
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe(`bytes 0-39/${servedTraceBytes}`);
    const headerBytes = Buffer.from(await partial.arrayBuffer());
    expect(headerBytes.byteLength).toBe(40);
    expect(headerBytes.subarray(0, 4).toString("ascii")).toBe("MST1");

    // If-Range with a different validator falls back to the full file.
    const ignoredRange = await fetch(traceUrl, {
      headers: { Range: "bytes=0-39", "If-Range": '"stale-validator"' },
    });
    expect(ignoredRange.status).toBe(200);
    expect((await ignoredRange.arrayBuffer()).byteLength).toBe(servedTraceBytes);

    const beyond = await fetch(traceUrl, {
      headers: { Range: `bytes=${servedTraceBytes}-` },
    });
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get("content-range")).toBe(`bytes */${servedTraceBytes}`);

    const head = await fetch(traceUrl, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(servedTraceBytes));
    expect(head.headers.get("etag")).toBe(`"${claim.run.traceChecksum}"`);

    // Worker logs are append-only and owner-scoped.
    await request(baseUrl)
      .post(`/api/internal/jobs/${jobId}/log`)
      .set("x-worker-token", workerToken)
      .send({ workerId: "worker-b", line: "not the owner" })
      .expect(409);
    for (const line of ["worker-a: boot ok", "worker-a: frames flowing"]) {
      await request(baseUrl)
        .post(`/api/internal/jobs/${jobId}/log`)
        .set("x-worker-token", workerToken)
        .send({ workerId: "worker-a", line })
        .expect(201);
    }
    const logs = await request(baseUrl).get(`/api/render-jobs/${jobId}/logs`).expect(200);
    expect(String(logs.text)).toContain("worker-a: boot ok");
    expect(String(logs.text)).toContain("worker-a: frames flowing");

    await request(baseUrl)
      .post(`/api/internal/jobs/${jobId}/status`)
      .set("x-worker-token", workerToken)
      .send({ workerId: "worker-b", status: "RENDERING" })
      .expect(409);
    const rendering = await request(baseUrl)
      .post(`/api/internal/jobs/${jobId}/status`)
      .set("x-worker-token", workerToken)
      .send({ workerId: "worker-a", status: "RENDERING", stage: "CAPTURING", progress: 0.4 })
      .expect(201);
    expect(rendering.body).toMatchObject({
      status: "RENDERING",
      stage: "CAPTURING",
      progress: 0.4,
    });

    // Completion without an export is rejected; the job stays active.
    await request(baseUrl)
      .post(`/api/internal/jobs/${jobId}/status`)
      .set("x-worker-token", workerToken)
      .send({ workerId: "worker-a", status: "COMPLETED" })
      .expect(400);

    const exportBytes = Buffer.from("fake mp4 payload for the render integration test");
    const exportChecksum = createHash("sha256").update(exportBytes).digest("hex");
    const relativePath = `exports/render-test/${jobId}.mp4`;
    mkdirSync(path.join(storageRoot, "exports", "render-test"), { recursive: true });
    writeFileSync(path.join(storageRoot, ...relativePath.split("/")), exportBytes);
    const durationSec = claim.job.expectedFrames / claim.job.fps;

    const completed = await request(baseUrl)
      .post(`/api/internal/jobs/${jobId}/status`)
      .set("x-worker-token", workerToken)
      .send({
        workerId: "worker-a",
        status: "COMPLETED",
        stage: "COMPLETED",
        output: {
          relativePath,
          bytes: exportBytes.byteLength,
          checksum: exportChecksum,
          durationSec,
          width: created.body.width,
          height: created.body.height,
          fps: created.body.fps,
          format: "mp4",
        },
      })
      .expect(201);
    expect(completed.body).toMatchObject({
      status: "COMPLETED",
      stage: "COMPLETED",
      progress: 1,
      workerId: "worker-a",
      downloadUrl: `/api/render-jobs/${jobId}/download`,
    });
    expect(completed.body.export).toEqual({
      relativePath,
      bytes: exportBytes.byteLength,
      checksum: exportChecksum,
      durationSec,
    });

    const stored = await request(baseUrl).get(`/api/render-jobs/${jobId}`).expect(200);
    expect(stored.body.status).toBe("COMPLETED");
    expect(stored.body.finishedAt).not.toBeNull();

    const download = await fetch(`${baseUrl}/api/render-jobs/${jobId}/download`);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe("video/mp4");
    expect(download.headers.get("x-trace-checksum")).toBe(exportChecksum);
    expect(download.headers.get("etag")).toBe(`"${exportChecksum}"`);
    expect(download.headers.get("content-disposition")).toContain(`${jobId}.mp4`);
    expect(Buffer.from(await download.arrayBuffer()).toString("utf8")).toBe(
      exportBytes.toString("utf8"),
    );
    const rangedDownload = await fetch(`${baseUrl}/api/render-jobs/${jobId}/download`, {
      headers: { Range: "bytes=0-3" },
    });
    expect(rangedDownload.status).toBe(206);
    expect(Buffer.from(await rangedDownload.arrayBuffer()).toString("utf8")).toBe("fake");

    // A terminal job revokes its page token.
    await request(baseUrl)
      .get(`/api/internal/jobs/${jobId}/trace?token=${claim.job.pageToken}`)
      .expect(401);

    // SHORTS is vertical; a long-form override downgrades it to STANDARD.
    const second = await request(baseUrl)
      .post(`/api/races/${raceId}/render-jobs`)
      .send({ preset: "SHORTS", type: "LONG_FORM", options: { filename: "Cancel Me" } })
      .expect(201);
    expect(second.body).toMatchObject({
      preset: "STANDARD",
      type: "LONG_FORM",
      width: 1920,
      height: 1080,
      status: "QUEUED",
      options: { filename: "Cancel Me" },
    });
    const cancelled = await request(baseUrl)
      .post(`/api/render-jobs/${second.body.id}/cancel`)
      .expect(201);
    expect(cancelled.body.status).toBe("CANCELLED");
    expect(cancelled.body.finishedAt).not.toBeNull();
    await request(baseUrl).post(`/api/render-jobs/${second.body.id}/cancel`).expect(409);

    // A silent job with custom overlays and filename flows through the worker
    // protocol and exports under the requested filename.
    const third = await request(baseUrl)
      .post(`/api/races/${raceId}/render-jobs`)
      .send({
        preset: "DRAFT",
        options: {
          filename: "Final Cut",
          overlays: { labels: false },
          audio: { music: false, sfx: false },
        },
      })
      .expect(201);
    const thirdId = third.body.id as string;
    expect(third.body.options).toMatchObject({
      filename: "Final Cut",
      overlays: { labels: false, title: true, leaderboard: true },
      audio: { music: false, sfx: false, introTrackId: null, ducking: true },
    });
    const thirdClaim = await request(baseUrl)
      .post("/api/internal/jobs/claim")
      .set("x-worker-token", workerToken)
      .send({ workerId: "worker-c" })
      .expect(201);
    expect(thirdClaim.body.job.id).toBe(thirdId);
    expect(thirdClaim.body.job.options).toMatchObject({
      filename: "Final Cut",
      overlays: { labels: false },
      audio: { music: false, sfx: false },
    });
    const customBytes = Buffer.from("fake mp4 payload for the custom filename export");
    const customChecksum = createHash("sha256").update(customBytes).digest("hex");
    const customRelativePath = `exports/render-test/${thirdId}-final.mp4`;
    writeFileSync(path.join(storageRoot, ...customRelativePath.split("/")), customBytes);
    const thirdDurationSec = thirdClaim.body.job.expectedFrames / thirdClaim.body.job.fps;
    await request(baseUrl)
      .post(`/api/internal/jobs/${thirdId}/status`)
      .set("x-worker-token", workerToken)
      .send({
        workerId: "worker-c",
        status: "COMPLETED",
        stage: "COMPLETED",
        output: {
          relativePath: customRelativePath,
          bytes: customBytes.byteLength,
          checksum: customChecksum,
          durationSec: thirdDurationSec,
          width: third.body.width,
          height: third.body.height,
          fps: third.body.fps,
          format: "mp4",
        },
      })
      .expect(201);
    const customDownload = await fetch(`${baseUrl}/api/render-jobs/${thirdId}/download`);
    expect(customDownload.status).toBe(200);
    expect(customDownload.headers.get("content-disposition")).toContain("Final Cut.mp4");
    expect(Buffer.from(await customDownload.arrayBuffer()).byteLength).toBe(customBytes.byteLength);

    // Export records, checksums, totals and deletion through the storage API.
    const exportsList = await request(baseUrl)
      .get(`/api/exports?projectId=${projectId}`)
      .expect(200);
    expect(exportsList.body.totals).toEqual({
      count: 2,
      bytes: exportBytes.byteLength + customBytes.byteLength,
    });
    const exportRecords = exportsList.body.exports as Array<{
      id: string;
      renderJobId: string;
      raceId: string;
      raceName: string;
      projectId: string;
      projectName: string;
      relativePath: string;
      format: string;
      width: number;
      height: number;
      fps: number;
      durationSec: number;
      bytes: number;
      checksum: string;
      downloadUrl: string;
    }>;
    expect(exportRecords).toHaveLength(2);
    const firstExport = exportRecords.find((row) => row.renderJobId === jobId);
    expect(firstExport).toMatchObject({
      raceId,
      raceName: "Render Sprint",
      projectId,
      projectName: "Render Project",
      relativePath,
      format: "mp4",
      width: 1280,
      height: 720,
      fps: 30,
      durationSec,
      bytes: exportBytes.byteLength,
      checksum: exportChecksum,
      downloadUrl: `/api/render-jobs/${jobId}/download`,
    });
    const emptyProject = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Empty Export Project" })
      .expect(201);
    const emptyExports = await request(baseUrl)
      .get(`/api/exports?projectId=${emptyProject.body.id}`)
      .expect(200);
    expect(emptyExports.body).toEqual({ exports: [], totals: { count: 0, bytes: 0 } });
    await request(baseUrl).delete(`/api/projects/${emptyProject.body.id}`).expect(200);

    const deletedExport = await request(baseUrl)
      .delete(`/api/exports/${firstExport!.id}`)
      .expect(200);
    expect(deletedExport.body).toEqual({ ok: true, id: firstExport!.id, fileRemoved: true });
    expect(existsSync(path.join(storageRoot, ...relativePath.split("/")))).toBe(false);
    await request(baseUrl).delete(`/api/exports/${firstExport!.id}`).expect(404);
    const exportsAfterDelete = await request(baseUrl)
      .get(`/api/exports?projectId=${projectId}`)
      .expect(200);
    expect(exportsAfterDelete.body.totals).toEqual({
      count: 1,
      bytes: customBytes.byteLength,
    });
    expect(
      (exportsAfterDelete.body.exports as Array<{ renderJobId: string }>).map(
        (row) => row.renderJobId,
      ),
    ).toEqual([thirdId]);
    const jobAfterDelete = await request(baseUrl).get(`/api/render-jobs/${jobId}`).expect(200);
    expect(jobAfterDelete.body.export).toBeNull();
    expect(jobAfterDelete.body.downloadUrl).toBeNull();
    expect(jobAfterDelete.body.status).toBe("COMPLETED");
    await request(baseUrl).get(`/api/render-jobs/${jobId}/download`).expect(409);

    const jobsAfter = await request(baseUrl).get(`/api/render-jobs?raceId=${raceId}`).expect(200);
    expect(jobsAfter.body.map((row: { status: string }) => row.status).sort()).toEqual([
      "CANCELLED",
      "COMPLETED",
      "COMPLETED",
    ]);

    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
  });

  it("requeues a job whose worker heartbeat expired and lets another worker claim it", async () => {
    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Stale Worker Project" })
      .expect(201);
    const projectId = project.body.id as string;

    const finishLine = createTrackSegment("finish-line", "finish-stale", {
      x: 0,
      y: 0.05,
      z: 0,
    }) as Extract<TrackSegment, { type: "finish-line" }>;
    finishLine.parameters.width = 8;
    finishLine.parameters.depth = 6;
    const track = await request(baseUrl)
      .post(`/api/projects/${projectId}/tracks`)
      .send({
        name: "Stale Arena",
        config: {
          version: 1,
          environment: "stadium",
          segments: [finishLine],
          obstacles: [],
          models: [],
        },
      })
      .expect(201);
    const race = await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({
        name: "Stale Sprint",
        seed: "1122334455667788",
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
    await request(baseUrl)
      .put(`/api/races/${race.body.id}/participants`)
      .send({
        participants: COUNTRIES.slice(0, 2).map((country, index) => ({
          countryCode: country.code,
          colorPrimary: `#${(0x505050 + index * 0x101010).toString(16).padStart(6, "0").slice(-6)}`,
          colorSecondary: "#ddeeff",
          marbleSize: 0.2,
          marbleMass: 1,
          material: "glass" as const,
        })),
      })
      .expect(200);
    await request(baseUrl).post(`/api/races/${race.body.id}/simulate`).send({}).expect(201);

    const created = await request(baseUrl)
      .post(`/api/races/${race.body.id}/render-jobs`)
      .send({ preset: "DRAFT" })
      .expect(201);
    const jobId = created.body.id as string;

    const firstClaim = await request(baseUrl)
      .post("/api/internal/jobs/claim")
      .set("x-worker-token", workerToken)
      .send({ workerId: "worker-a" })
      .expect(201);
    expect(firstClaim.body.job.id).toBe(jobId);

    // The API requeues after 30 s without a heartbeat (docs/08 §8.5.7).
    await new Promise((resolve) => setTimeout(resolve, 32_000));

    const secondClaim = await request(baseUrl)
      .post("/api/internal/jobs/claim")
      .set("x-worker-token", workerToken)
      .send({ workerId: "worker-b" })
      .expect(201);
    expect(secondClaim.body.job).not.toBeNull();
    expect(secondClaim.body.job.id).toBe(jobId);
    expect(secondClaim.body.job.attempt).toBe(1);

    const requeued = await request(baseUrl).get(`/api/render-jobs/${jobId}`).expect(200);
    expect(requeued.body).toMatchObject({
      status: "PREPARING",
      workerId: "worker-b",
      attempt: 1,
    });

    // Free the single global slot for any later test run.
    await request(baseUrl)
      .post(`/api/internal/jobs/${jobId}/status`)
      .set("x-worker-token", workerToken)
      .send({ workerId: "worker-b", status: "FAILED", errorMessage: "stale worker test" })
      .expect(201);
    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
  }, 60_000);

  it("stores versioned thumbnail configs, exports exact 1280×720 images and serves assets", async () => {
    const pngFixture = (width: number, height: number, marker: number): Buffer => {
      const bytes = Buffer.alloc(36);
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      view.setUint32(8, 13, false);
      bytes.write("IHDR", 12, "ascii");
      view.setUint32(16, width, false);
      view.setUint32(20, height, false);
      bytes[24] = 8;
      bytes[25] = 2;
      bytes[35] = marker;
      return bytes;
    };
    const jpegFixture = (width: number, height: number, marker: number): Buffer => {
      const bytes = Buffer.alloc(24);
      bytes[0] = 0xff;
      bytes[1] = 0xd8;
      bytes[2] = 0xff;
      bytes[3] = 0xc0;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      view.setUint16(4, 17, false);
      bytes[6] = 8;
      view.setUint16(7, height, false);
      view.setUint16(9, width, false);
      bytes[11] = 3;
      bytes[20] = marker;
      bytes[21] = 0xff;
      bytes[22] = 0xd9;
      return bytes;
    };
    const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

    const project = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Thumbnail Project" })
      .expect(201);
    const projectId = project.body.id as string;
    const otherProject = await request(baseUrl)
      .post("/api/projects")
      .send({ name: "Other Project" })
      .expect(201);
    const otherProjectId = otherProject.body.id as string;
    const race = await request(baseUrl)
      .post(`/api/projects/${projectId}/races`)
      .send({ name: "Thumbnail Race", raceType: "FINISH_LINE", seed: "a1b2c3d4e5f60718" })
      .expect(201);
    const foreignRace = await request(baseUrl)
      .post(`/api/projects/${otherProjectId}/races`)
      .send({ name: "Foreign Race", raceType: "FINISH_LINE", seed: "0011223344556677" })
      .expect(201);

    // Default config creation.
    const created = await request(baseUrl)
      .post(`/api/projects/${projectId}/thumbnails`)
      .send({ name: "Default Thumbnail" })
      .expect(201);
    expect(created.body).toMatchObject({
      projectId,
      name: "Default Thumbnail",
      width: THUMBNAIL_WIDTH,
      height: THUMBNAIL_HEIGHT,
      configVersion: 1,
      raceId: null,
      exportFormat: null,
      exportUrl: null,
    });
    const defaultConfig = JSON.parse(created.body.configJson) as {
      canvas: { width: number; height: number };
      layers: unknown[];
    };
    expect(defaultConfig.canvas).toMatchObject({ width: 1280, height: 720 });
    expect(defaultConfig.layers.length).toBeGreaterThan(0);
    expect(created.body.configHash).toBe(
      await canonicalHash(createDefaultThumbnailConfig({ projectName: "Thumbnail Project" })),
    );

    // A race from another project is rejected on create and update.
    await request(baseUrl)
      .post(`/api/projects/${projectId}/thumbnails`)
      .send({ name: "Wrong race", raceId: foreignRace.body.id })
      .expect(404);
    await request(baseUrl)
      .patch(`/api/thumbnails/${created.body.id}`)
      .send({ raceId: foreignRace.body.id })
      .expect(404);
    await request(baseUrl).get(`/api/thumbnails/${created.body.id}/file`).expect(404);

    // Explicit config round-trip with a linked race.
    const explicitConfig = createDefaultThumbnailConfig({
      projectName: "Thumbnail Project",
      raceName: "Thumbnail Race",
    });
    const linked = await request(baseUrl)
      .post(`/api/projects/${projectId}/thumbnails`)
      .send({ name: "Linked Thumbnail", raceId: race.body.id, config: explicitConfig })
      .expect(201);
    expect(linked.body.raceId).toBe(race.body.id);
    expect(linked.body.race).toMatchObject({ id: race.body.id, name: "Thumbnail Race" });
    expect(linked.body.configHash).toBe(await canonicalHash(explicitConfig));
    expect(linked.body.configJson).toBe(canonicalize(explicitConfig));
    expect(JSON.parse(linked.body.configJson)).toEqual(JSON.parse(canonicalize(explicitConfig)));

    // Update edits the config, bumps the hash and clears any stale export.
    const changedConfig = structuredClone(explicitConfig);
    const titleLayer = changedConfig.layers.find((layer) => layer.id === "title");
    if (!titleLayer || titleLayer.type !== "text") {
      throw new Error("The default thumbnail config must contain a text title layer");
    }
    titleLayer.text = "GRAND FINAL";
    const updated = await request(baseUrl)
      .patch(`/api/thumbnails/${linked.body.id}`)
      .send({ name: "Renamed Thumbnail", config: changedConfig })
      .expect(200);
    expect(updated.body.name).toBe("Renamed Thumbnail");
    expect(updated.body.configHash).not.toBe(linked.body.configHash);
    expect(updated.body.configHash).toBe(await canonicalHash(changedConfig));
    expect(updated.body.configJson).toContain("GRAND FINAL");

    const list = await request(baseUrl).get(`/api/projects/${projectId}/thumbnails`).expect(200);
    expect(list.body).toHaveLength(2);
    expect(list.body.map((row: { id: string }) => row.id)).toContain(linked.body.id);
    const fetched = await request(baseUrl).get(`/api/thumbnails/${linked.body.id}`).expect(200);
    expect(fetched.body.configHash).toBe(updated.body.configHash);
    await request(baseUrl).get("/api/thumbnails/does-not-exist").expect(404);

    // Export validation: hash conflict, format mismatch, wrong dimensions, bad bytes.
    const hash = updated.body.configHash as string;
    await request(baseUrl)
      .post(`/api/thumbnails/${linked.body.id}/export`)
      .send({
        format: "png",
        width: THUMBNAIL_WIDTH,
        height: THUMBNAIL_HEIGHT,
        dataBase64: pngFixture(1280, 720, 2).toString("base64"),
        configHash: "0".repeat(64),
      })
      .expect(409);
    await request(baseUrl)
      .post(`/api/thumbnails/${linked.body.id}/export`)
      .send({
        format: "jpeg",
        width: THUMBNAIL_WIDTH,
        height: THUMBNAIL_HEIGHT,
        dataBase64: pngFixture(1280, 720, 3).toString("base64"),
        configHash: hash,
      })
      .expect(400);
    await request(baseUrl)
      .post(`/api/thumbnails/${linked.body.id}/export`)
      .send({
        format: "png",
        width: THUMBNAIL_WIDTH,
        height: THUMBNAIL_HEIGHT,
        dataBase64: pngFixture(640, 360, 4).toString("base64"),
        configHash: hash,
      })
      .expect(400);
    await request(baseUrl)
      .post(`/api/thumbnails/${linked.body.id}/export`)
      .send({
        format: "png",
        width: THUMBNAIL_WIDTH,
        height: THUMBNAIL_HEIGHT,
        dataBase64: Buffer.from("not an image").toString("base64"),
        configHash: hash,
      })
      .expect(400);
    await request(baseUrl)
      .post(`/api/thumbnails/${linked.body.id}/export`)
      .send({
        format: "png",
        width: 1280,
        height: 600,
        dataBase64: pngFixture(1280, 720, 5).toString("base64"),
        configHash: hash,
      })
      .expect(400);

    // Valid PNG export is stored, checksummed and downloadable with CORS access.
    const pngBytes = pngFixture(1280, 720, 6);
    const exported = await request(baseUrl)
      .post(`/api/thumbnails/${linked.body.id}/export`)
      .send({
        format: "png",
        width: THUMBNAIL_WIDTH,
        height: THUMBNAIL_HEIGHT,
        dataBase64: pngBytes.toString("base64"),
        configHash: hash,
      })
      .expect(201);
    expect(exported.body).toMatchObject({
      exportFormat: "png",
      exportBytes: pngBytes.length,
      exportChecksum: sha256(pngBytes),
      exportUrl: `/api/thumbnails/${linked.body.id}/file`,
    });
    expect(exported.body.exportedAt).toBeTruthy();
    const download = await fetch(`${baseUrl}/api/thumbnails/${linked.body.id}/file`, {
      headers: { Origin: "http://localhost:5173" },
    });
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toMatch(/^image\/png/);
    expect(download.headers.get("x-thumbnail-checksum")).toBe(sha256(pngBytes));
    expect(download.headers.get("access-control-expose-headers")).toContain("X-Thumbnail-Checksum");
    const downloadBytes = Buffer.from(await download.arrayBuffer());
    expect(Buffer.compare(downloadBytes, pngBytes)).toBe(0);

    // Changing the config invalidates the export record and removes the old file.
    const secondConfig = structuredClone(changedConfig);
    secondConfig.canvas.background = "#101010";
    const reconfigured = await request(baseUrl)
      .patch(`/api/thumbnails/${linked.body.id}`)
      .send({ config: secondConfig, raceId: null })
      .expect(200);
    expect(reconfigured.body.raceId).toBeNull();
    expect(reconfigured.body.exportUrl).toBeNull();
    expect(reconfigured.body.exportFormat).toBeNull();
    expect(reconfigured.body.exportBytes).toBeNull();
    await request(baseUrl).get(`/api/thumbnails/${linked.body.id}/file`).expect(404);

    // JPEG export against the new hash.
    const jpegBytes = jpegFixture(1280, 720, 7);
    const jpegExport = await request(baseUrl)
      .post(`/api/thumbnails/${linked.body.id}/export`)
      .send({
        format: "jpeg",
        width: THUMBNAIL_WIDTH,
        height: THUMBNAIL_HEIGHT,
        dataBase64: jpegBytes.toString("base64"),
        configHash: reconfigured.body.configHash,
      })
      .expect(201);
    expect(jpegExport.body).toMatchObject({
      exportFormat: "jpeg",
      exportBytes: jpegBytes.length,
      exportChecksum: sha256(jpegBytes),
    });
    const jpegDownload = await request(baseUrl)
      .get(`/api/thumbnails/${linked.body.id}/file`)
      .expect(200);
    expect(jpegDownload.headers["content-type"]).toMatch(/^image\/jpeg/);
    expect(jpegDownload.headers["x-thumbnail-checksum"]).toBe(sha256(jpegBytes));

    // Asset upload accepts PNG/JPEG, records metadata and serves through /api/media.
    const assetBytes = pngFixture(640, 360, 8);
    const uploaded = await request(baseUrl)
      .post(`/api/projects/${projectId}/thumbnails/assets`)
      .send({
        name: "arena-backdrop.png",
        mimeType: "image/png",
        dataBase64: assetBytes.toString("base64"),
        metadata: { source: "upload" },
      })
      .expect(201);
    expect(uploaded.body.asset).toMatchObject({
      projectId,
      name: "arena-backdrop.png",
      mimeType: "image/png",
      bytes: assetBytes.length,
      checksum: sha256(assetBytes),
      width: 640,
      height: 360,
      source: "upload",
      url: `/api/media/${uploaded.body.asset.id}`,
    });
    const media = await fetch(`${baseUrl}/api/media/${uploaded.body.asset.id}`, {
      headers: { Origin: "http://localhost:5173" },
    });
    expect(media.status).toBe(200);
    expect(media.headers.get("content-type")).toMatch(/^image\/png/);
    const mediaBytes = Buffer.from(await media.arrayBuffer());
    expect(Buffer.compare(mediaBytes, assetBytes)).toBe(0);

    const traceStill = await request(baseUrl)
      .post(`/api/projects/${projectId}/thumbnails/assets`)
      .send({
        name: "trace-still.jpg",
        mimeType: "image/jpeg",
        dataBase64: jpegFixture(1280, 720, 9).toString("base64"),
        metadata: {
          source: "trace-still",
          raceId: race.body.id,
          runId: "run-trace-still",
          tick: 120,
        },
      })
      .expect(201);
    expect(traceStill.body.asset).toMatchObject({
      mimeType: "image/jpeg",
      width: 1280,
      height: 720,
      source: "trace-still",
    });
    await request(baseUrl)
      .post(`/api/projects/${projectId}/thumbnails/assets`)
      .send({
        name: "mismatch.png",
        mimeType: "image/png",
        dataBase64: jpegFixture(1280, 720, 10).toString("base64"),
      })
      .expect(400);
    await request(baseUrl)
      .post(`/api/projects/${projectId}/thumbnails/assets`)
      .send({
        name: "bad.png",
        mimeType: "image/png",
        dataBase64: Buffer.from("definitely not a png").toString("base64"),
      })
      .expect(400);

    // Deleting removes records and stored export files.
    const removed = await request(baseUrl).delete(`/api/thumbnails/${linked.body.id}`).expect(200);
    expect(removed.body).toMatchObject({ ok: true, id: linked.body.id });
    expect(removed.body.filesRemoved).toBeGreaterThanOrEqual(1);
    await request(baseUrl).get(`/api/thumbnails/${linked.body.id}`).expect(404);
    expect(existsSync(path.join(storageRoot, "thumbnails", `${linked.body.id}.jpg`))).toBe(false);
    expect(existsSync(path.join(storageRoot, "thumbnails", `${linked.body.id}.png`))).toBe(false);

    await request(baseUrl).delete(`/api/projects/${projectId}`).expect(200);
    await request(baseUrl).delete(`/api/projects/${otherProjectId}`).expect(200);
  });
});
