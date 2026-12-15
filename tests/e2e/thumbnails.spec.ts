import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createTrackSegment, type TrackSegment } from "@marble-studio/shared-types";

const API_ORIGIN = "http://127.0.0.1:4400";
const ROSTER = ["US", "JP", "BR", "DE", "FR", "GB", "IT", "ES", "CA", "MX"] as const;

interface TrackRecord {
  id: string;
  name: string;
}

interface RaceRecord {
  id: string;
  name: string;
}

interface RunRecord {
  id: string;
  status: string;
  configHash: string;
  result: {
    durationTicks: number;
    raceStartTick: number;
    trace: { snapshotCount: number };
  } | null;
}

interface ThumbnailRecord {
  id: string;
  projectId: string;
  raceId: string | null;
  name: string;
  width: number;
  height: number;
  configVersion: number;
  configJson: string;
  configHash: string;
  exportFormat: string | null;
  exportBytes: number | null;
  exportChecksum: string | null;
  exportUrl: string | null;
  exportedAt: string | null;
}

interface ThumbnailLayer {
  id: string;
  type: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
  fontKey?: string;
  fontSize?: number;
  countryCode?: string;
  title?: string;
  subtitle?: string;
  assetId?: string;
  alt?: string;
  glow?: { blur: number; color: string } | null;
  shadow?: { blur: number; offsetX: number; offsetY: number; color: string } | null;
}

interface ThumbnailConfig {
  version: number;
  canvas: { width: number; height: number; background: string };
  layers: ThumbnailLayer[];
  guides: Array<{ id: string; axis: "x" | "y"; position: number }>;
}

interface StudioDiagnostics {
  thumbnailId: string | null;
  dirty: boolean;
  layerCount: number;
  selectedId: string | null;
  savedConfigHash: string;
  fontsLoaded: boolean;
  draftSavedAt: string | null;
  lastExport: {
    format: string;
    bytes: number;
    checksum: string;
    width: number;
    height: number;
    url: string | null;
    exportedAt: string | null;
  } | null;
}

test.setTimeout(300_000);

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function pngDimensions(bytes: Buffer): { width: number; height: number } {
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(bytes.subarray(12, 16).toString("ascii")).toBe("IHDR");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function jpegDimensions(bytes: Buffer): { width: number; height: number } {
  expect(bytes[0]).toBe(0xff);
  expect(bytes[1]).toBe(0xd8);
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (bytes[offset] === 0xff) {
      offset += 1;
    }
    const marker = bytes[offset];
    if (marker === undefined) {
      break;
    }
    offset += 1;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    const length = bytes.readUInt16BE(offset);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: bytes.readUInt16BE(offset + 3), width: bytes.readUInt16BE(offset + 5) };
    }
    offset += length;
  }
  throw new Error("JPEG SOF marker not found");
}

function participantPayload(codes: readonly string[], base: number) {
  return codes.map((countryCode, index) => ({
    countryCode,
    colorPrimary: `#${(base + index * 0x030303).toString(16).padStart(6, "0").slice(-6)}`,
    colorSecondary: "#445566",
    marbleSize: 0.2,
    marbleMass: 1,
    material: "glass" as const,
  }));
}

async function createProject(
  request: APIRequestContext,
  label: string,
): Promise<{ id: string; name: string }> {
  const name = `${label} ${Date.now()}`;
  const response = await request.post(`${API_ORIGIN}/api/projects`, { data: { name } });
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as { id: string };
  return { id: body.id, name };
}

async function createFinishTrack(
  request: APIRequestContext,
  projectId: string,
  name: string,
): Promise<TrackRecord> {
  const finishLine = createTrackSegment("finish-line", "finish-1", {
    x: 0,
    y: 0.05,
    z: 0,
  }) as Extract<TrackSegment, { type: "finish-line" }>;
  finishLine.parameters.width = 12;
  finishLine.parameters.depth = 6;
  finishLine.parameters.height = 0.1;
  const response = await request.post(`${API_ORIGIN}/api/projects/${projectId}/tracks`, {
    data: {
      name,
      config: {
        version: 1,
        environment: "stadium",
        segments: [finishLine],
        obstacles: [],
        models: [],
      },
    },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as TrackRecord;
}

async function createRace(
  request: APIRequestContext,
  projectId: string,
  data: Record<string, unknown>,
): Promise<RaceRecord> {
  const response = await request.post(`${API_ORIGIN}/api/projects/${projectId}/races`, { data });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as RaceRecord;
}

async function saveParticipants(
  request: APIRequestContext,
  raceId: string,
  participants: ReturnType<typeof participantPayload>,
): Promise<void> {
  const response = await request.put(`${API_ORIGIN}/api/races/${raceId}/participants`, {
    data: { participants },
  });
  expect(response.ok()).toBeTruthy();
}

async function simulate(request: APIRequestContext, raceId: string): Promise<RunRecord> {
  const response = await request.post(`${API_ORIGIN}/api/races/${raceId}/simulate`, { data: {} });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as RunRecord;
}

async function getThumbnail(request: APIRequestContext, id: string): Promise<ThumbnailRecord> {
  const response = await request.get(`${API_ORIGIN}/api/thumbnails/${id}`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as ThumbnailRecord;
}

async function fetchThumbnailFile(
  request: APIRequestContext,
  id: string,
): Promise<{ bytes: Buffer; headers: Record<string, string>; contentType: string }> {
  const response = await request.get(`${API_ORIGIN}/api/thumbnails/${id}/file`);
  expect(response.ok()).toBeTruthy();
  const headers = response.headers();
  return {
    bytes: await response.body(),
    headers,
    contentType: headers["content-type"] ?? "",
  };
}

async function studioState(page: Page): Promise<StudioDiagnostics | null> {
  return page.evaluate(
    () =>
      (window as unknown as { __thumbnailStudio?: StudioDiagnostics }).__thumbnailStudio ?? null,
  );
}

async function waitForStudioReady(page: Page): Promise<StudioDiagnostics> {
  await expect(page.getByTestId("thumbnail-studio")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("thumbnail-stage-canvas")).toBeVisible({ timeout: 120_000 });
  await expect
    .poll(
      async () => {
        const state = await studioState(page);
        return Boolean(state && state.fontsLoaded && state.layerCount > 0);
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  const state = await studioState(page);
  if (!state) {
    throw new Error("Thumbnail studio diagnostics did not initialize");
  }
  return state;
}

async function assertBundledFonts(page: Page): Promise<void> {
  const faces = await page.evaluate(() =>
    Array.from(document.fonts).map((face) => ({
      family: face.family.replaceAll('"', ""),
      weight: face.weight,
      status: face.status,
    })),
  );
  expect(faces.map((face) => face.family)).toEqual(
    expect.arrayContaining(["Bebas Neue", "Archivo Black", "Inter"]),
  );
  expect(faces.every((face) => face.status === "loaded")).toBe(true);
  const checks = await page.evaluate(() => ({
    bebas: document.fonts.check('400 48px "Bebas Neue"'),
    archivo: document.fonts.check('400 48px "Archivo Black"'),
    inter: document.fonts.check('700 24px "Inter"'),
  }));
  expect(checks).toEqual({ bebas: true, archivo: true, inter: true });
}

/**
 * Phase 9 exit criteria, workflow 1: a layered 1280×720 thumbnail is composed
 * with the bundled OFL fonts, guides, undo/redo, drag/resize and zoom, saved,
 * exported as PNG/JPG with exact dimensions and checksums, and reloads
 * identically from its persisted config (proved by matching export checksums).
 */
test("workflow 1: composes, exports and reloads a layered thumbnail identically", async ({
  page,
  request,
}) => {
  const project = await createProject(request, "Thumbnail Studio E2E");
  const projectId = project.id;
  const race = await createRace(request, projectId, {
    name: "Thumbnail Final",
    raceType: "FINISH_LINE",
    seed: "1234567890abcdef",
  });

  await page.goto(`/projects/${projectId}`);
  await expect(page.getByRole("heading", { level: 1, name: project.name })).toBeVisible({
    timeout: 120_000,
  });
  await page.getByRole("link", { name: /Thumbnail Studio/ }).click();
  await expect(page.getByRole("heading", { name: "Thumbnail Studio" })).toBeVisible({
    timeout: 120_000,
  });
  const initial = await waitForStudioReady(page);
  expect(initial.thumbnailId).toBeNull();
  expect(initial.layerCount).toBe(8);
  await assertBundledFonts(page);
  await expect(page.getByTestId("thumbnail-race")).toHaveValue(race.id);
  const stageSize = await page.getByTestId("thumbnail-stage-canvas").evaluate((node) => {
    const canvas = node as HTMLCanvasElement;
    return { width: canvas.width, height: canvas.height };
  });
  expect(stageSize).toEqual({ width: 1280, height: 720 });

  // Add a text layer, apply a typography preset and edit its properties.
  await page.getByTestId("add-layer-text").click();
  await expect.poll(async () => (await studioState(page))?.layerCount).toBe(9);
  await expect.poll(async () => (await studioState(page))?.selectedId).toBe("text");
  await expect(page.getByTestId("thumbnail-inspector")).toBeVisible();
  await page.getByTestId("prop-text").fill("PHASE 9 CHAMPIONS");
  await page.getByTestId("text-preset-impact").click();
  await expect(page.getByTestId("prop-fontKey")).toHaveValue("archivo-black");
  await expect(page.getByTestId("prop-fontSize")).toHaveValue("92");
  await expect(page.getByTestId("prop-color")).toHaveValue("#ffe066");
  await expect(page.getByTestId("prop-glow-blur")).toHaveValue("24");
  await page.getByTestId("prop-glow-blur").fill("32");
  await expect(page.getByTestId("prop-glow-blur")).toHaveValue("32");

  // Undo/redo restores property edits.
  await page.getByTestId("undo").click();
  await expect(page.getByTestId("prop-glow-blur")).toHaveValue("24");
  await page.getByTestId("redo").click();
  await expect(page.getByTestId("prop-glow-blur")).toHaveValue("32");
  await page.getByTestId("prop-x").fill("140");
  await page.getByTestId("prop-y").fill("100");
  await expect(page.getByTestId("prop-x")).toHaveValue("140");
  await expect(page.getByTestId("prop-y")).toHaveValue("100");

  // Duplicate and delete layers.
  await page.getByTestId("layer-duplicate").click();
  await expect.poll(async () => (await studioState(page))?.layerCount).toBe(10);
  await expect.poll(async () => (await studioState(page))?.selectedId).toBe("text-copy");
  await expect(page.getByTestId("prop-x")).toHaveValue("164");
  await expect(page.getByTestId("prop-y")).toHaveValue("124");
  await page.getByTestId("layer-delete").click();
  await expect.poll(async () => (await studioState(page))?.layerCount).toBe(9);
  await expect.poll(async () => (await studioState(page))?.selectedId).toBeNull();
  await expect(page.getByTestId("thumbnail-inspector")).toHaveCount(0);

  // Re-select, then exercise reorder.
  await page.getByTestId("layer-item-text").locator("button").first().click();
  await expect.poll(async () => (await studioState(page))?.selectedId).toBe("text");
  const layerOrder = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid^="layer-item-"]')).map((node) =>
        node.getAttribute("data-testid"),
      ),
    );
  await expect.poll(async () => (await layerOrder())[0]).toBe("layer-item-text");
  await page.getByTestId("layer-move-down").click();
  await expect.poll(async () => (await layerOrder())[0]).toBe("layer-item-marble-winner");
  await expect.poll(async () => (await layerOrder())[1]).toBe("layer-item-text");
  await page.getByTestId("layer-move-up").click();
  await expect.poll(async () => (await layerOrder())[0]).toBe("layer-item-text");

  // Locked layers ignore arrow-key nudges; unlocked layers nudge by 1/10 px.
  const overlay = page.getByTestId("thumbnail-overlay-canvas");
  await page.getByTestId("layer-item-text").getByTestId("layer-toggle-lock").click();
  await overlay.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("prop-x")).toHaveValue("140");
  await page.getByTestId("layer-item-text").getByTestId("layer-toggle-lock").click();
  await overlay.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("prop-x")).toHaveValue("141");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(page.getByTestId("prop-y")).toHaveValue("110");
  await page.getByTestId("prop-x").fill("140");
  await page.getByTestId("prop-y").fill("100");

  // Drag to move and drag a corner to resize; snap is disabled for exact deltas.
  await page.getByTestId("toggle-snap").click();
  await expect(page.getByTestId("toggle-snap")).toHaveAttribute("aria-pressed", "false");
  await overlay.scrollIntoViewIfNeeded();
  let box = await overlay.boundingBox();
  expect(box).toBeTruthy();
  box = box!;
  const toPage = (x: number, y: number) => ({
    x: box.x + (x / 1280) * box.width,
    y: box.y + (y / 720) * box.height,
  });
  const center = toPage(460, 175);
  const dragEnd = toPage(560, 225);
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(dragEnd.x, dragEnd.y, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(async () => Number(await page.getByTestId("prop-x").inputValue()))
    .toBeGreaterThanOrEqual(239);
  const movedX = Number(await page.getByTestId("prop-x").inputValue());
  const movedY = Number(await page.getByTestId("prop-y").inputValue());
  expect(movedX).toBeLessThanOrEqual(241);
  expect(movedY).toBeGreaterThanOrEqual(149);
  expect(movedY).toBeLessThanOrEqual(151);
  expect(movedX).toBe(240);
  expect(movedY).toBe(150);
  await page.getByTestId("undo").click();
  await expect(page.getByTestId("prop-x")).toHaveValue("140");
  await expect(page.getByTestId("prop-y")).toHaveValue("100");
  await page.getByTestId("redo").click();
  await expect(page.getByTestId("prop-x")).toHaveValue(String(movedX));
  await expect(page.getByTestId("prop-y")).toHaveValue(String(movedY));

  const seCorner = toPage(movedX + 640, movedY + 150);
  const seEnd = toPage(movedX + 700, movedY + 190);
  await page.mouse.move(seCorner.x, seCorner.y);
  await page.mouse.down();
  await page.mouse.move(seEnd.x, seEnd.y, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(async () => Number(await page.getByTestId("prop-width").inputValue()))
    .toBeGreaterThanOrEqual(699);
  const finalX = Number(await page.getByTestId("prop-x").inputValue());
  const finalY = Number(await page.getByTestId("prop-y").inputValue());
  const finalW = Number(await page.getByTestId("prop-width").inputValue());
  const finalH = Number(await page.getByTestId("prop-height").inputValue());
  expect(finalW).toBe(700);
  expect(finalH).toBe(190);
  expect(finalX).toBe(movedX);
  expect(finalY).toBe(movedY);

  // Add flag and winner emphasis layers.
  await page.getByTestId("add-layer-flag").click();
  await expect.poll(async () => (await studioState(page))?.selectedId).toBe("flag");
  await page.getByTestId("prop-flag-country").selectOption("BR");
  await page.getByTestId("add-layer-winner").click();
  await expect.poll(async () => (await studioState(page))?.selectedId).toBe("winner");
  await page.getByTestId("prop-winner-title").fill("CHAMPION");
  await page.getByTestId("prop-winner-country").selectOption("BR");
  await expect.poll(async () => (await studioState(page))?.layerCount).toBe(11);

  // Guides and snapping toggles.
  await page.getByTestId("add-guide-v").click();
  await page.getByTestId("add-guide-v").click();
  await page.getByTestId("add-guide-h").click();
  await expect(page.getByTestId("clear-guides")).toBeVisible();
  await expect(page.getByTestId("toggle-guides")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("toggle-guides").click();
  await expect(page.getByTestId("toggle-guides")).toHaveAttribute("aria-pressed", "false");
  await page.getByTestId("toggle-guides").click();
  await expect(page.getByTestId("toggle-guides")).toHaveAttribute("aria-pressed", "true");

  // Zoom controls always report the 1280×720 canvas.
  await page.getByTestId("zoom-50").click();
  await expect(page.getByTestId("thumbnail-scale")).toHaveText("50% · 1280×720");
  await page.getByTestId("zoom-100").click();
  await expect(page.getByTestId("thumbnail-scale")).toHaveText("100% · 1280×720");
  await expect(page.getByTestId("zoom-in")).toBeDisabled();
  await page.getByTestId("zoom-out").click();
  await expect(page.getByTestId("thumbnail-scale")).toHaveText("75% · 1280×720");
  await page.getByTestId("zoom-fit").click();
  await expect(page.getByTestId("thumbnail-scale")).toContainText("1280×720");

  // Save the versioned config and verify the persisted JSON.
  await page.getByTestId("thumbnail-name").fill("Champions Thumbnail");
  await page.getByTestId("thumbnail-save").click();
  await expect(page.getByTestId("thumbnail-notice")).toContainText('Saved "Champions Thumbnail"', {
    timeout: 30_000,
  });
  await expect.poll(async () => (await studioState(page))?.dirty).toBe(false);
  await expect(page.getByTestId("thumbnail-dirty-badge")).toHaveText("Saved");
  const afterSave = await studioState(page);
  const savedId = afterSave?.thumbnailId;
  expect(savedId).toBeTruthy();
  expect(afterSave?.savedConfigHash).toMatch(/^[0-9a-f]{64}$/);
  await expect(page).toHaveURL(new RegExp(`thumbnail=${savedId}`));

  const saved = await getThumbnail(request, savedId!);
  expect(saved.name).toBe("Champions Thumbnail");
  expect(saved.projectId).toBe(projectId);
  expect(saved.raceId).toBe(race.id);
  expect(saved.configVersion).toBe(1);
  expect(saved.width).toBe(1280);
  expect(saved.height).toBe(720);
  expect(saved.configHash).toBe(afterSave?.savedConfigHash);
  const savedConfig = JSON.parse(saved.configJson) as ThumbnailConfig;
  expect(savedConfig.version).toBe(1);
  expect(savedConfig.canvas).toMatchObject({ width: 1280, height: 720 });
  expect(savedConfig.layers).toHaveLength(11);
  expect(
    savedConfig.guides.map((guide) => ({ axis: guide.axis, position: guide.position })),
  ).toEqual([
    { axis: "x", position: 640 },
    { axis: "x", position: 480 },
    { axis: "y", position: 360 },
  ]);
  const textLayer = savedConfig.layers.find((layer) => layer.id === "text");
  expect(textLayer).toBeTruthy();
  expect(textLayer).toMatchObject({
    type: "text",
    text: "PHASE 9 CHAMPIONS",
    fontKey: "archivo-black",
    fontSize: 92,
    x: finalX,
    y: finalY,
    width: finalW,
    height: finalH,
  });
  expect(textLayer?.glow?.blur).toBe(32);
  expect(textLayer?.shadow?.offsetY).toBe(6);
  expect(savedConfig.layers.find((layer) => layer.id === "flag")).toMatchObject({
    type: "flag",
    countryCode: "BR",
  });
  expect(savedConfig.layers.find((layer) => layer.id === "winner")).toMatchObject({
    type: "winner",
    title: "CHAMPION",
    countryCode: "BR",
  });

  // Export PNG: exact 1280×720, under 2 MB, checksum matches download.
  const pngDownloadPromise = page.waitForEvent("download");
  await page.getByTestId("export-png").click();
  const pngDownload = await pngDownloadPromise;
  expect(pngDownload.suggestedFilename()).toBe("Champions-Thumbnail.png");
  await expect(page.getByTestId("thumbnail-notice")).toContainText(
    "Exported PNG exactly 1280×720",
    { timeout: 60_000 },
  );
  await expect(page.getByTestId("latest-export-link")).toContainText("Latest PNG");
  const pngRecord = await getThumbnail(request, savedId!);
  expect(pngRecord.exportFormat).toBe("png");
  expect(pngRecord.exportUrl).toBe(`/api/thumbnails/${savedId}/file`);
  expect(pngRecord.exportChecksum).toMatch(/^[0-9a-f]{64}$/);
  expect(pngRecord.exportBytes).toBeLessThan(2 * 1024 * 1024);
  const pngFile = await fetchThumbnailFile(request, savedId!);
  expect(pngFile.contentType).toMatch(/^image\/png/);
  expect(pngFile.headers["x-thumbnail-checksum"]).toBe(pngRecord.exportChecksum);
  expect(pngFile.bytes.length).toBe(pngRecord.exportBytes);
  expect(sha256(pngFile.bytes)).toBe(pngRecord.exportChecksum);
  expect(pngDimensions(pngFile.bytes)).toEqual({ width: 1280, height: 720 });
  const pngDownloadPath = await pngDownload.path();
  expect(pngDownloadPath).toBeTruthy();
  const downloadedPng = await readFile(pngDownloadPath!);
  expect(sha256(downloadedPng)).toBe(pngRecord.exportChecksum);
  expect(pngDimensions(downloadedPng)).toEqual({ width: 1280, height: 720 });
  const firstPngChecksum = pngRecord.exportChecksum!;
  const firstPngBytes = pngRecord.exportBytes!;

  // Export JPEG: exact 1280×720 and stored with its checksum.
  const jpgDownloadPromise = page.waitForEvent("download");
  await page.getByTestId("export-jpeg").click();
  const jpgDownload = await jpgDownloadPromise;
  expect(jpgDownload.suggestedFilename()).toBe("Champions-Thumbnail.jpg");
  await expect(page.getByTestId("thumbnail-notice")).toContainText(
    "Exported JPEG exactly 1280×720",
    { timeout: 60_000 },
  );
  const jpegRecord = await getThumbnail(request, savedId!);
  expect(jpegRecord.exportFormat).toBe("jpeg");
  expect(jpegRecord.exportChecksum).not.toBe(firstPngChecksum);
  const jpegFile = await fetchThumbnailFile(request, savedId!);
  expect(jpegFile.contentType).toMatch(/^image\/jpeg/);
  expect(jpegFile.headers["x-thumbnail-checksum"]).toBe(jpegRecord.exportChecksum);
  expect(sha256(jpegFile.bytes)).toBe(jpegRecord.exportChecksum);
  expect(jpegDimensions(jpegFile.bytes)).toEqual({ width: 1280, height: 720 });

  // Reload from the saved config: layers, fonts and exports are identical.
  const preReload = await getThumbnail(request, savedId!);
  expect(preReload.configHash).toBe(saved.configHash);
  await page.reload();
  await waitForStudioReady(page);
  await expect
    .poll(
      async () => {
        const current = await studioState(page);
        return current
          ? `${current.thumbnailId}|${current.layerCount}|${current.dirty}|${current.fontsLoaded}`
          : "";
      },
      { timeout: 30_000 },
    )
    .toBe(`${savedId}|11|false|true`);
  await expect(page.getByTestId("thumbnail-dirty-badge")).toHaveText("Saved");
  await expect(page.getByTestId("latest-export-link")).toContainText("Latest JPEG");
  const reloaded = await studioState(page);
  expect(reloaded?.savedConfigHash).toBe(preReload.configHash);
  await assertBundledFonts(page);

  await page.getByTestId("layer-item-text").locator("button").first().click();
  await expect(page.getByTestId("prop-text")).toHaveValue("PHASE 9 CHAMPIONS");
  await expect(page.getByTestId("prop-fontKey")).toHaveValue("archivo-black");
  await expect(page.getByTestId("prop-fontSize")).toHaveValue("92");
  await expect(page.getByTestId("prop-x")).toHaveValue(String(finalX));
  await expect(page.getByTestId("prop-y")).toHaveValue(String(finalY));
  await expect(page.getByTestId("prop-width")).toHaveValue(String(finalW));
  await expect(page.getByTestId("prop-height")).toHaveValue(String(finalH));
  await expect(page.getByTestId("prop-glow-blur")).toHaveValue("32");
  await page.getByTestId("layer-item-flag").locator("button").first().click();
  await expect(page.getByTestId("prop-flag-country")).toHaveValue("BR");
  await page.getByTestId("layer-item-winner").locator("button").first().click();
  await expect(page.getByTestId("prop-winner-title")).toHaveValue("CHAMPION");
  await expect(page.getByTestId("prop-winner-country")).toHaveValue("BR");

  const secondDownloadPromise = page.waitForEvent("download");
  await page.getByTestId("export-png").click();
  const secondDownload = await secondDownloadPromise;
  expect(secondDownload.suggestedFilename()).toBe("Champions-Thumbnail.png");
  await expect(page.getByTestId("thumbnail-notice")).toContainText(
    "Exported PNG exactly 1280×720",
    { timeout: 60_000 },
  );
  await expect(page.getByTestId("thumbnail-notice")).toContainText(firstPngChecksum.slice(0, 16));
  const secondRecord = await getThumbnail(request, savedId!);
  expect(secondRecord.configHash).toBe(preReload.configHash);
  expect(secondRecord.exportFormat).toBe("png");
  expect(secondRecord.exportChecksum).toBe(firstPngChecksum);
  expect(secondRecord.exportBytes).toBe(firstPngBytes);
  const secondFile = await fetchThumbnailFile(request, savedId!);
  expect(sha256(secondFile.bytes)).toBe(firstPngChecksum);
  expect(pngDimensions(secondFile.bytes)).toEqual({ width: 1280, height: 720 });

  // Deleting the saved thumbnail removes it from the list and the API.
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByTestId(`delete-thumbnail-${savedId}`).click();
  await expect.poll(async () => (await studioState(page))?.thumbnailId).toBeNull();
  await expect(page.getByTestId("saved-thumbnail-list")).toHaveCount(0);
  expect((await request.get(`${API_ORIGIN}/api/thumbnails/${savedId}`)).status()).toBe(404);

  const cleanup = await request.delete(`${API_ORIGIN}/api/projects/${projectId}`);
  expect(cleanup.ok()).toBeTruthy();
});

/**
 * Phase 9 exit criteria, workflow 2: an edited thumbnail survives accidental
 * navigation through draft autosave plus a beforeunload warning, restores and
 * discards cleanly, and a still captured from a completed run trace uploads a
 * 1280×720 JPEG asset that becomes an image layer.
 */
test("workflow 2: autosaves drafts, warns on unload and captures a trace still", async ({
  page,
  request,
}) => {
  const project = await createProject(request, "Thumbnail Draft E2E");
  const projectId = project.id;
  const track = await createFinishTrack(request, projectId, "Draft Arena");
  const race = await createRace(request, projectId, {
    name: "Draft Final",
    seed: "9a8b7c6d5e4f3021",
    trackId: track.id,
    raceType: "FINISH_LINE",
    config: {
      rules: {
        maxDurationSec: 30,
        countdownSec: 2,
        eliminationMode: "NONE",
        finishLineRequired: true,
      },
    },
  });
  await saveParticipants(request, race.id, participantPayload(ROSTER, 0x505050));
  const run = await simulate(request, race.id);
  expect(run.status).toBe("COMPLETED");
  expect(run.result).not.toBeNull();
  expect(run.result!.trace.snapshotCount).toBeGreaterThan(0);

  await page.goto(`/projects/${projectId}/thumbnails`);
  const initial = await waitForStudioReady(page);
  expect(initial.thumbnailId).toBeNull();
  expect(initial.layerCount).toBe(8);
  await expect(page.getByTestId("thumbnail-race")).toHaveValue(race.id);

  // Capture a still from the completed run trace and upload it as an asset.
  await expect(page.getByTestId("trace-run-select")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("trace-run-select")).toHaveValue(run.id);
  const tick = Number(await page.getByTestId("trace-still-tick").inputValue());
  expect(Number.isFinite(tick)).toBe(true);
  expect(tick).toBeGreaterThanOrEqual(0);
  await page.getByTestId("thumbnail-capture-still").click();
  await expect(page.getByTestId("thumbnail-notice")).toContainText("Added image", {
    timeout: 120_000,
  });
  await expect(page.getByTestId("thumbnail-notice")).toContainText("1280×720");
  await expect.poll(async () => (await studioState(page))?.layerCount).toBe(9);
  await expect.poll(async () => (await studioState(page))?.selectedId).toBe("image");
  await expect(page.getByTestId("prop-image-alt")).toHaveValue(
    new RegExp(`^trace-still-.*-t${tick}\\.jpg$`),
  );
  const assetName = await page.getByTestId("prop-image-alt").inputValue();

  await page.getByTestId("thumbnail-save").click();
  await expect(page.getByTestId("thumbnail-notice")).toContainText('Saved "', {
    timeout: 30_000,
  });
  await expect.poll(async () => (await studioState(page))?.dirty).toBe(false);
  const savedId = (await studioState(page))?.thumbnailId;
  expect(savedId).toBeTruthy();

  const savedRecord = await getThumbnail(request, savedId!);
  expect(savedRecord.raceId).toBe(race.id);
  const savedConfig = JSON.parse(savedRecord.configJson) as ThumbnailConfig;
  expect(savedConfig.layers).toHaveLength(9);
  const imageLayer = savedConfig.layers.find((layer) => layer.type === "image");
  expect(imageLayer).toMatchObject({
    id: "image",
    type: "image",
    width: 560,
    height: 315,
    alt: assetName,
  });
  expect(imageLayer?.assetId).toBeTruthy();
  const mediaResponse = await request.get(`${API_ORIGIN}/api/media/${imageLayer!.assetId!}`);
  expect(mediaResponse.ok()).toBeTruthy();
  expect(mediaResponse.headers()["content-type"]).toMatch(/^image\/jpeg/);
  const mediaBytes = await mediaResponse.body();
  expect(jpegDimensions(mediaBytes)).toEqual({ width: 1280, height: 720 });
  expect(mediaBytes.length).toBeGreaterThan(2000);

  // Edit after saving; the debounced draft autosave stores the extra layer.
  await page.getByTestId("add-layer-shape").click();
  await expect.poll(async () => (await studioState(page))?.layerCount).toBe(10);
  await expect.poll(async () => (await studioState(page))?.dirty).toBe(true);
  const draftStorageKey = `marble:thumbnail-draft:${projectId}:${savedId}`;
  await expect
    .poll(
      async () =>
        page.evaluate((storageKey) => {
          const raw = window.localStorage.getItem(storageKey);
          if (!raw) {
            return 0;
          }
          try {
            const parsed = JSON.parse(raw) as { config?: { layers?: unknown[] } };
            return parsed.config?.layers?.length ?? 0;
          } catch {
            return 0;
          }
        }, draftStorageKey),
      { timeout: 10_000 },
    )
    .toBe(10);
  await expect.poll(async () => (await studioState(page))?.draftSavedAt).not.toBeNull();
  await expect(page.getByTestId("thumbnail-status")).toContainText("Draft saved locally");
  const draftRaw = await page.evaluate(
    (storageKey) => window.localStorage.getItem(storageKey),
    draftStorageKey,
  );
  expect(draftRaw).toBeTruthy();
  const draft = JSON.parse(draftRaw!) as {
    thumbnailId: string | null;
    baseConfigHash: string;
    config: { layers: unknown[] };
  };
  expect(draft.thumbnailId).toBe(savedId);
  expect(draft.baseConfigHash).toBe(savedRecord.configHash);
  expect(draft.config.layers).toHaveLength(10);

  // Leaving the document warns before unload; dismissing keeps the editor open.
  let dialogType: string | null = null;
  page.once("dialog", async (dialog) => {
    dialogType = dialog.type();
    await dialog.dismiss();
  });
  await page.evaluate(() => {
    window.location.href = "/projects";
  });
  await expect.poll(() => dialogType, { timeout: 10_000 }).toBe("beforeunload");
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/thumbnails`));
  await expect.poll(async () => (await studioState(page))?.layerCount).toBe(10);

  // In-app navigation away and back restores the unsaved draft.
  await page.getByTestId("thumbnail-studio").getByRole("link").first().click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}$`));
  await expect(page.getByRole("heading", { level: 1, name: project.name })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole("link", { name: /Thumbnail Studio/ }).click();
  await waitForStudioReady(page);
  await expect.poll(async () => (await studioState(page))?.thumbnailId).toBe(savedId);
  await expect.poll(async () => (await studioState(page))?.layerCount).toBe(10);
  await expect.poll(async () => (await studioState(page))?.dirty).toBe(true);
  await expect(page.getByTestId("thumbnail-notice")).toContainText(
    "Restored an unsaved local draft",
  );
  await expect(page.getByTestId("thumbnail-dirty-badge")).toHaveText("Unsaved changes");
  await expect(page.getByTestId("discard-draft")).toBeVisible();
  await expect(page.getByTestId("layer-item-shape")).toBeVisible();

  // Discarding the draft reverts to the saved config and clears storage.
  await page.getByTestId("discard-draft").click();
  await expect.poll(async () => (await studioState(page))?.layerCount).toBe(9);
  await expect.poll(async () => (await studioState(page))?.dirty).toBe(false);
  await expect(page.getByTestId("thumbnail-dirty-badge")).toHaveText("Saved");
  await expect(page.getByTestId("layer-item-shape")).toHaveCount(0);
  await expect(page.getByTestId("thumbnail-status")).toHaveText("All changes saved");
  const draftAfterDiscard = await page.evaluate(
    (storageKey) => window.localStorage.getItem(storageKey),
    draftStorageKey,
  );
  expect(draftAfterDiscard).toBeNull();

  // Regression: an edit made immediately before in-app navigation is flushed
  // even when the 250 ms draft debounce has not fired yet.
  await page.evaluate(() => {
    const original = window.setTimeout;
    (
      window as unknown as { __thumbnailOriginalSetTimeout: typeof window.setTimeout }
    ).__thumbnailOriginalSetTimeout = original;
    window.setTimeout = ((handler: TimerHandler, timeout?: number) =>
      original.call(
        window,
        handler,
        timeout === 250 ? 60_000 : timeout,
      )) as typeof window.setTimeout;
  });
  await page.getByTestId("add-layer-shape").click();
  await expect.poll(async () => (await studioState(page))?.layerCount).toBe(10);
  await expect.poll(async () => (await studioState(page))?.dirty).toBe(true);
  const draftBeforeNavigation = await page.evaluate(
    (storageKey) => window.localStorage.getItem(storageKey),
    draftStorageKey,
  );
  expect(draftBeforeNavigation).toBeNull();

  await page.getByTestId("thumbnail-studio").getByRole("link").first().click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}$`));
  await expect(page.getByRole("heading", { level: 1, name: project.name })).toBeVisible({
    timeout: 30_000,
  });
  const draftAfterNavigation = await page.evaluate(
    ({ storageKey, thumbnailId }) => {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw) as {
        thumbnailId: string | null;
        config: { layers: unknown[] };
      };
      return {
        thumbnailId: parsed.thumbnailId,
        layers: parsed.config.layers.length,
        expectedId: thumbnailId,
      };
    },
    { storageKey: draftStorageKey, thumbnailId: savedId },
  );
  expect(draftAfterNavigation).toEqual({
    thumbnailId: savedId,
    layers: 10,
    expectedId: savedId,
  });

  await page.evaluate(() => {
    const original = (
      window as unknown as { __thumbnailOriginalSetTimeout?: typeof window.setTimeout }
    ).__thumbnailOriginalSetTimeout;
    if (original) {
      window.setTimeout = original;
    }
  });
  await page.getByRole("link", { name: /Thumbnail Studio/ }).click();
  await waitForStudioReady(page);
  await expect.poll(async () => (await studioState(page))?.layerCount).toBe(10);
  await expect(page.getByTestId("thumbnail-notice")).toContainText(
    "Restored an unsaved local draft",
  );
  await page.getByTestId("discard-draft").click();
  await expect.poll(async () => (await studioState(page))?.layerCount).toBe(9);
  await expect.poll(async () => (await studioState(page))?.dirty).toBe(false);

  // Corrupt drafts are ignored, reported as absent and removed from storage.
  await page.evaluate(({ storageKey }) => window.localStorage.setItem(storageKey, "{not-json"), {
    storageKey: draftStorageKey,
  });
  await page.reload();
  await waitForStudioReady(page);
  await expect.poll(async () => (await studioState(page))?.layerCount).toBe(9);
  await expect(page.getByTestId("thumbnail-notice")).toHaveCount(0);
  expect(
    await page.evaluate((storageKey) => window.localStorage.getItem(storageKey), draftStorageKey),
  ).toBeNull();

  const removedThumbnail = await request.delete(`${API_ORIGIN}/api/thumbnails/${savedId}`);
  expect(removedThumbnail.ok()).toBeTruthy();
  const cleanup = await request.delete(`${API_ORIGIN}/api/projects/${projectId}`);
  expect(cleanup.ok()).toBeTruthy();
});
