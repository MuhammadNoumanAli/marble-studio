import { expect, test } from "@playwright/test";

const API_ORIGIN = "http://127.0.0.1:4400";

interface TrackConfigRecord {
  version: number;
  environment: string;
  segments: Array<{ id: string; type: string }>;
  obstacles: Array<{ id: string; key: string }>;
  models: Array<{ id: string; name: string }>;
}

interface TrackRecord {
  id: string;
  name: string;
  configHash: string;
  configJson: string;
}

function buildGlb(magic = 0x46546c67): Buffer {
  const json = {
    asset: { version: "2.0", generator: "marble-studio-e2e" },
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
  const jsonBytes = Buffer.from(JSON.stringify(json), "utf8");
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const jsonLength = jsonBytes.length + jsonPad;
  const binLength = 56;
  const total = 12 + 8 + jsonLength + 8 + binLength;
  const bytes = Buffer.alloc(total);
  bytes.writeUInt32LE(magic, 0);
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(total, 8);
  bytes.writeUInt32LE(jsonLength, 12);
  bytes.writeUInt32LE(0x4e4f534a, 16);
  jsonBytes.copy(bytes, 20);
  bytes.fill(0x20, 20 + jsonBytes.length, 20 + jsonLength);
  bytes.writeUInt32LE(binLength, 20 + jsonLength);
  bytes.writeUInt32LE(0x004e4942, 24 + jsonLength);
  return bytes;
}

test.setTimeout(300_000);

/**
 * Phase 4 exit criteria: a track with at least eight component types and five
 * obstacles has to persist through the builder, and an invalid GLB must be
 * rejected with a reviewable validation report.
 */
test("builds, saves and reloads an 8-segment 5-obstacle track with a GLB model", async ({
  page,
  request,
}) => {
  const projectResponse = await request.post(`${API_ORIGIN}/api/projects`, {
    data: { name: `Track E2E ${Date.now()}` },
  });
  expect(projectResponse.ok()).toBeTruthy();
  const project = (await projectResponse.json()) as { id: string; name: string };

  await page.goto(`/projects/${project.id}`);
  await expect(page.getByRole("heading", { name: project.name })).toBeVisible();
  await page.getByRole("link", { name: /Track Builder/ }).click();
  await expect(page.getByRole("heading", { name: "Track Builder" })).toBeVisible({
    timeout: 120_000,
  });

  // The project starts without a track; the empty state creates the document.
  await page.getByRole("button", { name: "Create first track" }).click();
  await expect(page.getByTestId("track-name")).toBeVisible({ timeout: 60_000 });

  const segmentTypes = [
    "straight",
    "curve",
    "spiral",
    "funnel",
    "slope",
    "loop",
    "bridge",
    "start-gate",
  ] as const;
  for (const type of segmentTypes) {
    await page.getByTestId(`add-segment-${type}`).click();
  }

  const obstacleKeys = [
    "rotating-hammer",
    "spinning-wheel",
    "falling-platform",
    "bouncing-pad",
    "elimination-hole",
  ] as const;
  for (const key of obstacleKeys) {
    await page.getByTestId(`add-obstacle-${key}`).click();
  }

  await expect(page.locator("[data-testid^='scene-item-']")).toHaveCount(13);
  await expect(page.getByTestId("track-canvas")).toBeVisible();
  await expect
    .poll(async () => Number(await page.getByTestId("stat-draw-calls").textContent()), {
      timeout: 60_000,
    })
    .toBeGreaterThan(10);

  // A non-GLB file is rejected client-side with an actionable report.
  await page.getByTestId("glb-input").setInputFiles({
    name: "broken.glb",
    mimeType: "model/gltf-binary",
    buffer: buildGlb(0x12345678),
  });
  const report = page.getByTestId("glb-report");
  await expect(report).toContainText("invalid GLB");
  await expect(report).toContainText("header.magic");
  await expect(page.locator("[data-testid^='scene-item-']")).toHaveCount(13);

  // A valid GLB is uploaded before it is added to the scene.
  const uploadResponsePromise = page.waitForResponse(
    (response) => response.url().includes("/media/glb") && response.request().method() === "POST",
  );
  await page.getByTestId("glb-input").setInputFiles({
    name: "sculpture.glb",
    mimeType: "model/gltf-binary",
    buffer: buildGlb(),
  });
  const uploadResponse = await uploadResponsePromise;
  expect(uploadResponse.ok()).toBeTruthy();
  await expect(report).toContainText("valid GLB");
  await expect(page.locator("[data-testid^='scene-item-']")).toHaveCount(14);

  const saveResponsePromise = page.waitForResponse(
    (response) =>
      response.url().includes("/api/tracks/") && response.request().method() === "PATCH",
  );
  await page.getByTestId("save-track").click();
  const saveResponse = await saveResponsePromise;
  expect(saveResponse.ok()).toBeTruthy();
  const saved = (await saveResponse.json()) as TrackRecord;
  expect(saved.configHash).toMatch(/^[0-9a-f]{64}$/);

  await expect(page.getByTestId("track-saved-hash")).toHaveAttribute("title", saved.configHash);
  await expect(page.getByTestId("save-track")).toBeDisabled();
  await expect(page.getByText("Unsaved changes")).toHaveCount(0);

  // Full reload: config and hash must survive the round trip.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Track Builder" })).toBeVisible({
    timeout: 120_000,
  });
  await expect(page.locator("[data-testid^='scene-item-']")).toHaveCount(14, {
    timeout: 60_000,
  });
  await expect(page.getByTestId("track-saved-hash")).toHaveAttribute("title", saved.configHash);
  // The reloaded document must actually reach the renderer, not only the DOM.
  await expect
    .poll(async () => Number(await page.getByTestId("stat-draw-calls").textContent()), {
      timeout: 60_000,
    })
    .toBeGreaterThan(10);

  await page.screenshot({ path: "test-results/track-builder.png" });

  // Database-level verification of the same document.
  const trackResponse = await request.get(`${API_ORIGIN}/api/tracks/${saved.id}`);
  expect(trackResponse.ok()).toBeTruthy();
  const track = (await trackResponse.json()) as TrackRecord;
  expect(track.configHash).toBe(saved.configHash);
  const config = JSON.parse(track.configJson) as TrackConfigRecord;
  expect(config.version).toBe(1);
  expect(config.segments).toHaveLength(8);
  expect(config.obstacles).toHaveLength(5);
  expect(config.models).toHaveLength(1);
  expect(config.models[0]?.name).toBe("sculpture.glb");
  expect(config.obstacles.map((obstacle) => obstacle.key)).toEqual([...obstacleKeys]);

  await request.delete(`${API_ORIGIN}/api/projects/${project.id}`);
});
