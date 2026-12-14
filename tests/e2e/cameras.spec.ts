import { expect, test, type APIRequestContext } from "@playwright/test";
import { createTrackSegment } from "@marble-studio/shared-types";

const API_ORIGIN = "http://127.0.0.1:4400";

interface TrackRecord {
  id: string;
  name: string;
}

interface RaceRecord {
  id: string;
  name: string;
}

interface CameraRecord {
  raceId: string;
  aspect: string;
  configHash: string;
  configJson: string;
}

const ROSTER = ["US", "JP", "BR", "DE", "FR", "GB", "IT", "ES", "CA", "MX"] as const;

test.setTimeout(300_000);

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

async function createProject(request: APIRequestContext, label: string): Promise<string> {
  const response = await request.post(`${API_ORIGIN}/api/projects`, {
    data: { name: `${label} ${Date.now()}` },
  });
  expect(response.ok()).toBeTruthy();
  return ((await response.json()) as { id: string }).id;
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
  }) as Extract<ReturnType<typeof createTrackSegment>, { type: "finish-line" }>;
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

/**
 * Phase 6 exit criteria: a six-shot timeline previews against the stored trace,
 * vertical framing uses 9:16, and save/load round-trips exactly through the API.
 */
test("workflow 6: edits, previews and round-trips a six-shot camera timeline", async ({
  page,
  request,
}) => {
  const projectId = await createProject(request, "Camera E2E");
  const track = await createFinishTrack(request, projectId, "Camera Arena");

  const raceResponse = await request.post(`${API_ORIGIN}/api/projects/${projectId}/races`, {
    data: {
      name: "Camera Opener",
      seed: "0f1e2d3c4b5a6978",
      trackId: track.id,
      raceType: "FINISH_LINE",
      config: {
        rules: {
          maxDurationSec: 20,
          countdownSec: 0,
          eliminationMode: "NONE",
          finishLineRequired: true,
        },
      },
    },
  });
  expect(raceResponse.ok()).toBeTruthy();
  const race = (await raceResponse.json()) as RaceRecord;

  const participants = await request.put(`${API_ORIGIN}/api/races/${race.id}/participants`, {
    data: { participants: participantPayload(ROSTER, 0x202020) },
  });
  expect(participants.ok()).toBeTruthy();

  const simulated = await request.post(`${API_ORIGIN}/api/races/${race.id}/simulate`, {
    data: {},
  });
  expect(simulated.ok()).toBeTruthy();
  expect(((await simulated.json()) as { status: string }).status).toBe("COMPLETED");

  const missing = await request.get(`${API_ORIGIN}/api/races/${race.id}/camera`);
  expect(missing.status()).toBe(404);

  await page.goto(`/projects/${projectId}/cameras?race=${race.id}`);
  await expect(page.getByTestId("camera-page")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("camera-shot-list")).toBeVisible();
  await expect(page.getByTestId(/^camera-shot-\d+$/)).toHaveCount(6);
  await expect(page.getByTestId("camera-preview")).toHaveAttribute("data-aspect", "landscape");
  await expect(page.getByTestId("camera-timeline").locator("button")).toHaveCount(6);
  await expect(page.getByTestId("camera-status")).toContainText("Not saved yet");

  // Vertical framing is a canvas preset, not a different timeline.
  await page.getByTestId("camera-aspect-vertical").click();
  await expect(page.getByTestId("camera-preview")).toHaveAttribute("data-aspect", "vertical");
  await expect(page.getByTestId("camera-time")).toContainText("1080×1920");

  // Edit the first shot, then save the sequence with the race.
  await page.getByTestId("camera-shot-0").click();
  await expect(page.getByTestId("camera-shot-readout")).toContainText("Shot 1");
  await page.getByTestId("camera-shot-duration").fill("6.5");
  await page.getByTestId("camera-shot-rig").selectOption("top-down");
  await expect(page.getByTestId("camera-status")).toContainText("Unsaved changes");
  await page.getByTestId("camera-save").click();
  await expect(page.getByTestId("camera-status")).toContainText("Saved ·", {
    timeout: 30_000,
  });

  const stored = await request.get(`${API_ORIGIN}/api/races/${race.id}/camera`);
  expect(stored.ok()).toBeTruthy();
  const record = (await stored.json()) as CameraRecord;
  const config = JSON.parse(record.configJson) as {
    aspect: string;
    shots: Array<{ id: string; rig: string; durationSec: number; name: string }>;
  };
  expect(record.aspect).toBe("vertical");
  expect(record.configHash).toMatch(/^[0-9a-f]{64}$/);
  expect(config.aspect).toBe("vertical");
  expect(config.shots).toHaveLength(6);
  expect(config.shots[0]).toMatchObject({
    id: "shot-establish",
    rig: "top-down",
    durationSec: 6.5,
  });

  // Reload proves the saved document is what the editor renders again.
  await page.reload();
  await expect(page.getByTestId("camera-page")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId(/^camera-shot-\d+$/)).toHaveCount(6);
  await expect(page.getByTestId("camera-preview")).toHaveAttribute("data-aspect", "vertical");
  await expect(page.getByTestId("camera-status")).toContainText("Saved ·");
  await page.getByTestId("camera-shot-0").click();
  await expect(page.getByTestId("camera-shot-duration")).toHaveValue("6.5");
  await expect(page.getByTestId("camera-shot-rig")).toHaveValue("top-down");
  await expect(page.getByTestId("camera-shot-0")).toContainText("Top down");

  // Playback keeps running over the stored trace with the edited timeline.
  await page.getByTestId("camera-play").click();
  await expect(page.getByTestId("camera-time")).not.toContainText("Camera 0.00", {
    timeout: 20_000,
  });
});
