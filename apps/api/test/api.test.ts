import { execSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
});
