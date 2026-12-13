import { expect, test } from "@playwright/test";
import { createTrackSegment, type TrackSegment } from "@marble-studio/shared-types";

const API_ORIGIN = "http://127.0.0.1:4400";

interface TrackRecord {
  id: string;
  name: string;
  configHash: string;
}

interface RaceRecord {
  id: string;
  name: string;
  trackId: string | null;
  configHash: string;
}

interface RunRecord {
  id: string;
  status: string;
  traceUrl: string;
  traceChecksum: string;
  frameCount: number;
  result: {
    completionReason: string;
    winner: { displayName: string; countryCode: string } | null;
    standings: Array<{ placement: number; status: string }>;
  };
}

const ROSTER = ["US", "JP", "BR", "DE", "FR", "GB", "IT", "ES", "CA", "MX"] as const;

test.setTimeout(300_000);

/**
 * Phase 5 exit criteria: a saved 10-country track race is simulated at 60 Hz,
 * the replay renders the persisted trace, the winner is shown, and re-running
 * the same inputs reuses the run while a forced run keeps the same checksum.
 */
test("simulates a 10-country finish-line race and replays persisted results", async ({
  page,
  request,
}) => {
  const projectResponse = await request.post(`${API_ORIGIN}/api/projects`, {
    data: { name: `Race Day E2E ${Date.now()}` },
  });
  expect(projectResponse.ok()).toBeTruthy();
  const project = (await projectResponse.json()) as { id: string; name: string };

  const finishLine = createTrackSegment("finish-line", "finish-1", {
    x: 0,
    y: 0.05,
    z: 0,
  }) as Extract<TrackSegment, { type: "finish-line" }>;
  finishLine.parameters.width = 10;
  finishLine.parameters.depth = 6;
  finishLine.parameters.height = 0.1;
  // Obstacle defaults come from the seeded registry through the API; importing
  // the ESM obstacle package directly is not available to Playwright's loader.
  const obstaclesResponse = await request.get(`${API_ORIGIN}/api/obstacles`);
  expect(obstaclesResponse.ok()).toBeTruthy();
  const seeded = (await obstaclesResponse.json()) as Array<{
    key: string;
    defaultConfigJson: string;
  }>;
  const hammerDefinition = seeded.find((entry) => entry.key === "rotating-hammer");
  if (!hammerDefinition) {
    throw new Error("The rotating-hammer obstacle is not seeded");
  }
  const hammer = {
    id: "hammer-1",
    key: "rotating-hammer",
    position: { x: 6, y: 1.1, z: 6 },
    rotationYawDegrees: 0,
    parameters: JSON.parse(hammerDefinition.defaultConfigJson) as Record<string, number | boolean>,
  };
  const trackResponse = await request.post(`${API_ORIGIN}/api/projects/${project.id}/tracks`, {
    data: {
      name: "Finish Arena",
      config: {
        version: 1,
        environment: "stadium",
        segments: [finishLine],
        obstacles: [hammer],
        models: [],
      },
    },
  });
  expect(trackResponse.ok()).toBeTruthy();
  const track = (await trackResponse.json()) as TrackRecord;

  const raceResponse = await request.post(`${API_ORIGIN}/api/projects/${project.id}/races`, {
    data: {
      name: "Ten Country Opener",
      seed: "0123456789abcdef",
      trackId: track.id,
      templateKey: "impossible-obstacle-challenge",
      config: {
        rules: {
          maxDurationSec: 30,
          finishLineRequired: true,
          eliminationMode: "NONE",
          countdownSec: 0,
        },
      },
    },
  });
  expect(raceResponse.ok()).toBeTruthy();
  const race = (await raceResponse.json()) as RaceRecord;
  expect(race.trackId).toBe(track.id);

  const participants = ROSTER.map((countryCode, index) => ({
    countryCode,
    colorPrimary: `#${(0x101010 + index * 0x030303).toString(16).padStart(6, "0").slice(-6)}`,
    colorSecondary: "#445566",
    marbleSize: 0.2,
    marbleMass: 1,
    material: "glass",
  }));
  const participantsResponse = await request.put(
    `${API_ORIGIN}/api/races/${race.id}/participants`,
    { data: { participants } },
  );
  expect(participantsResponse.ok()).toBeTruthy();

  await page.goto(`/projects/${project.id}`);
  await expect(page.getByRole("heading", { name: project.name })).toBeVisible();
  await page.getByRole("link", { name: /Race Day/ }).click();
  await expect(page.getByRole("heading", { name: "Race Day" })).toBeVisible({
    timeout: 120_000,
  });

  const row = page.getByTestId(`race-row-${race.id}`);
  await expect(row).toContainText("10 countries");
  await expect(row).toContainText("Finish Arena");

  await page.getByTestId(`race-simulate-${race.id}`).click();
  await expect(page.getByTestId("race-replay-page")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("race-run-status")).toHaveText("COMPLETED");
  // The trace only enables the scrubber once it is fetched and verified.
  await expect(page.getByTestId("race-scrub")).toBeEnabled({ timeout: 120_000 });

  const winnerCard = page.getByTestId("race-winner");
  await expect(winnerCard).toContainText("Winner");
  const standings = page.getByTestId("race-standings");
  await expect(standings.locator("tbody tr")).toHaveCount(10);
  await expect(standings.locator("tbody tr").filter({ hasText: "WINNER" })).toHaveCount(1);

  // Jumping to the end drives the playhead to the last trace frame.
  await page.getByTestId("race-skip").click();
  await expect(page.getByTestId("race-tick")).toContainText("Tick");
  await expect(page.getByTestId("race-scrub")).toHaveValue(/.+/);

  await page.screenshot({ path: "test-results/race-replay.png" });

  // Database-level verification of the persisted run and standings.
  const runsResponse = await request.get(`${API_ORIGIN}/api/races/${race.id}/runs`);
  expect(runsResponse.ok()).toBeTruthy();
  const runs = (await runsResponse.json()) as RunRecord[];
  expect(runs).toHaveLength(1);
  const run = runs[0]!;
  expect(run.status).toBe("COMPLETED");
  expect(run.result.completionReason).toBe("ALL_FINISHED");
  expect(run.result.winner).not.toBeNull();
  expect(run.traceChecksum).toMatch(/^[0-9a-f]{64}$/);

  const traceResponse = await request.get(`${API_ORIGIN}${run.traceUrl}`);
  expect(traceResponse.ok()).toBeTruthy();
  expect(traceResponse.headers()["x-trace-checksum"]).toBe(run.traceChecksum);
  const traceBytes = await traceResponse.body();
  expect(traceBytes.subarray(0, 4).toString("ascii")).toBe("MST1");

  const savedParticipants = await request.get(`${API_ORIGIN}/api/races/${race.id}/participants`);
  expect(savedParticipants.ok()).toBeTruthy();
  const rows = (await savedParticipants.json()) as Array<{
    placement: number;
    isWinner: boolean;
    eliminatedTick: number | null;
  }>;
  expect(rows).toHaveLength(10);
  expect(rows.filter((entry) => entry.isWinner)).toHaveLength(1);
  expect(rows.map((entry) => entry.placement).sort((left, right) => left - right)).toEqual([
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
  ]);
  expect(rows.every((entry) => entry.eliminatedTick === null)).toBe(true);

  // Repeating the same inputs reuses the run; forcing a new run keeps the
  // trace checksum, proving deterministic replay.
  const reuseResponse = await request.post(`${API_ORIGIN}/api/races/${race.id}/simulate`, {
    data: {},
  });
  expect(reuseResponse.ok()).toBeTruthy();
  const reused = (await reuseResponse.json()) as RunRecord & { reused: boolean };
  expect(reused.id).toBe(run.id);
  expect(reused.reused).toBe(true);

  const forcedResponse = await request.post(`${API_ORIGIN}/api/races/${race.id}/simulate`, {
    data: { force: true },
  });
  expect(forcedResponse.ok()).toBeTruthy();
  const forced = (await forcedResponse.json()) as RunRecord;
  expect(forced.id).not.toBe(run.id);
  expect(forced.traceChecksum).toBe(run.traceChecksum);

  await request.delete(`${API_ORIGIN}/api/projects/${project.id}`);
});
