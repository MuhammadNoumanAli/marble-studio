import { execSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { COUNTRIES, TRACK_SEGMENT_TYPES, createTrackSegment } from "@marble-studio/shared-types";
import { createObstacleInstance, obstacleKeys } from "@marble-studio/obstacle-library";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUILT_IN_OBSTACLES } from "../prisma/seed-data.js";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(testDirectory, "..");
const port = 4300 + Math.floor(Math.random() * 500);
const baseUrl = `http://127.0.0.1:${port}`;

let tempDir: string;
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
  const storageRoot = path.join(tempDir, "storage");
  mkdirSync(storageRoot, { recursive: true });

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

  await waitForHealth(30_000);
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
});
