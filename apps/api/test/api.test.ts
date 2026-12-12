import { execSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { COUNTRIES } from "@marble-studio/shared-types";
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
});
