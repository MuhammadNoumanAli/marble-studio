import { expect, test, type APIRequestContext } from "@playwright/test";
import { createHash } from "node:crypto";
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

interface SeriesHeat {
  round: number;
  heat: number;
  bye: boolean;
  startTick: number;
  endTick: number;
  countdownTicks: number;
  participantIds: string[];
  advancedParticipantIds: string[];
}

interface RunRecord {
  id: string;
  status: string;
  traceUrl: string;
  eventsUrl: string;
  eventsFileUrl: string;
  heatsUrl: string;
  traceChecksum: string;
  traceBytes: number;
  frameCount: number;
  durationTicks: number;
  result: {
    completionReason: string;
    countdownTicks: number;
    winner: { displayName: string; countryCode: string; participantId: string } | null;
    standings: Array<{ placement: number; status: string }>;
    trace: {
      checksum: string;
      footerChecksum: string;
      frameCount: number;
      snapshotCount: number;
    };
    series?: {
      roundsExecuted: number;
      heatCount: number;
      heats: SeriesHeat[];
    };
  };
}

const ROSTER = ["US", "JP", "BR", "DE", "FR", "GB", "IT", "ES", "CA", "MX"] as const;

test.setTimeout(300_000);

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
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

/** Fetches both trace files and proves the footer and combined checksums match. */
async function assertVerifiedBundle(
  request: APIRequestContext,
  run: RunRecord,
): Promise<{ mst: Buffer; events: Buffer }> {
  const traceResponse = await request.get(`${API_ORIGIN}${run.traceUrl}`);
  expect(traceResponse.ok()).toBeTruthy();
  expect(traceResponse.headers()["x-trace-checksum"]).toBe(run.traceChecksum);
  const mst = await traceResponse.body();
  expect(mst.subarray(0, 4).toString("ascii")).toBe("MST1");

  const eventsResponse = await request.get(`${API_ORIGIN}${run.eventsFileUrl}`);
  expect(eventsResponse.ok()).toBeTruthy();
  const events = await eventsResponse.body();

  expect(mst.length + events.length).toBe(run.traceBytes);
  const footer = mst.subarray(mst.length - 32).toString("hex");
  expect(footer).toBe(run.result.trace.footerChecksum);
  expect(sha256(mst.subarray(0, mst.length - 32))).toBe(run.result.trace.footerChecksum);
  expect(sha256(Buffer.concat([Buffer.from("MST-TRACE\0"), mst, events]))).toBe(run.traceChecksum);
  expect(run.result.trace.checksum).toBe(run.traceChecksum);
  return { mst, events };
}

/**
 * Phase 5 exit criteria, workflow 1: a saved 10-country track race with a
 * three-second countdown is simulated at 60 Hz, the replay verifies the stored
 * trace bundle, shows the countdown and winner, and a rerun keeps the checksum.
 */
test("workflow 1: simulates and replays a 10-country finish-line race with countdown", async ({
  page,
  request,
}) => {
  const projectId = await createProject(request, "Race Day E2E");
  const track = await createFinishTrack(request, projectId, "Finish Arena");
  const race = await createRace(request, projectId, {
    name: "Ten Country Opener",
    seed: "0123456789abcdef",
    trackId: track.id,
    templateKey: "impossible-obstacle-challenge",
    config: {
      rules: {
        maxDurationSec: 30,
        finishLineRequired: true,
        eliminationMode: "NONE",
        countdownSec: 3,
      },
    },
  });
  expect(race.trackId).toBe(track.id);
  await saveParticipants(request, race.id, participantPayload(ROSTER, 0x101010));

  await page.goto(`/projects/${projectId}`);
  await expect(page.getByRole("heading", { name: /Race Day E2E/ })).toBeVisible();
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
  // The scrubber only enables after both trace files fetched and verified.
  await expect(page.getByTestId("race-scrub")).toBeEnabled({ timeout: 120_000 });

  // Countdown replay timing: the trace holds the spawn pose for three seconds.
  await expect(page.getByTestId("race-countdown")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("race-countdown")).toHaveText("3");

  const winnerCard = page.getByTestId("race-winner");
  await expect(winnerCard).toContainText("Winner");
  const standings = page.getByTestId("race-standings");
  await expect(standings.locator("tbody tr")).toHaveCount(10);
  await expect(standings.locator("tbody tr").filter({ hasText: "WINNER" })).toHaveCount(1);

  // Jumping to the end drives the playhead to the last trace tick.
  await page.getByTestId("race-skip").click();
  await expect(page.getByTestId("race-tick")).toContainText("Tick");
  await expect(page.getByTestId("race-countdown")).toHaveCount(0);

  await page.screenshot({ path: "test-results/race-replay.png" });

  // Database-level verification of the persisted run and standings.
  const runsResponse = await request.get(`${API_ORIGIN}/api/races/${race.id}/runs`);
  expect(runsResponse.ok()).toBeTruthy();
  const runs = (await runsResponse.json()) as RunRecord[];
  expect(runs).toHaveLength(1);
  const run = runs[0]!;
  expect(run.status).toBe("COMPLETED");
  expect(run.result.completionReason).toBe("ALL_FINISHED");
  expect(run.result.countdownTicks).toBe(180);
  expect(run.result.winner).not.toBeNull();
  expect(run.traceChecksum).toMatch(/^[0-9a-f]{64}$/);
  await assertVerifiedBundle(request, run);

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
  // combined checksum, proving deterministic replay.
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
  expect(forced.result.standings).toEqual(run.result.standings);

  await request.delete(`${API_ORIGIN}/api/projects/${projectId}`);
});

/**
 * Workflow 2: ten countries race a qualifying round, the top half advances
 * through round 2 into the final, and the final heat produces one winner.
 */
test("workflow 2: executes multi-round heats, advances qualifiers and replays the series", async ({
  request,
  page,
}) => {
  const projectId = await createProject(request, "Multi Round E2E");
  const track = await createFinishTrack(request, projectId, "Round Arena");
  const race = await createRace(request, projectId, {
    name: "Three Round Series",
    seed: "1111222233334444",
    raceType: "MULTI_ROUND",
    trackId: track.id,
    config: {
      rules: { rounds: 3, countdownSec: 0, maxDurationSec: 6, eliminationMode: "NONE" },
    },
  });
  await saveParticipants(request, race.id, participantPayload(ROSTER, 0x404040));

  const run = await simulate(request, race.id);
  const series = run.result.series;
  expect(series).toBeDefined();
  expect(series!.roundsExecuted).toBe(3);
  expect(series!.heatCount).toBe(3);
  expect(series!.heats.map((heat) => heat.participantIds.length)).toEqual([10, 5, 3]);
  expect(series!.heats.map((heat) => heat.advancedParticipantIds.length)).toEqual([5, 3, 1]);
  expect(series!.heats[1]!.participantIds.sort()).toEqual(
    [...series!.heats[0]!.advancedParticipantIds].sort(),
  );
  expect(series!.heats[2]!.participantIds.sort()).toEqual(
    [...series!.heats[1]!.advancedParticipantIds].sort(),
  );
  expect(series!.heats[0]!.startTick).toBe(0);
  expect(series!.heats[1]!.startTick).toBe(series!.heats[0]!.endTick + 1);
  expect(series!.heats[2]!.startTick).toBe(series!.heats[1]!.endTick + 1);
  expect(run.result.winner?.participantId).toBe(series!.heats[2]!.advancedParticipantIds[0]);
  expect(run.result.standings.map((entry) => entry.placement)).toEqual([
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
  ]);

  const heatRows = await request.get(`${API_ORIGIN}${run.heatsUrl}`);
  expect(heatRows.ok()).toBeTruthy();
  const persistedHeats = (await heatRows.json()) as Array<{ round: number; heat: number }>;
  expect(persistedHeats.map((row) => [row.round, row.heat])).toEqual([
    [1, 0],
    [2, 0],
    [3, 0],
  ]);

  await assertVerifiedBundle(request, run);

  await page.goto(`/projects/${projectId}/races/${race.id}?run=${run.id}`);
  await expect(page.getByTestId("race-replay-page")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("race-scrub")).toBeEnabled({ timeout: 120_000 });
  await expect(page.getByTestId("race-series")).toBeVisible();
  await expect(page.getByTestId("series-heat-1-0")).toBeVisible();
  await expect(page.getByTestId("series-heat-2-0")).toBeVisible();
  await expect(page.getByTestId("series-heat-3-0")).toBeVisible();
  await expect(page.getByTestId("race-current-heat")).toContainText("Round 1 · Heat 1");
  await expect(page.getByTestId("race-winner")).toContainText("Champion");

  // Scrubbing to the final heat switches the replay to the deciding roster.
  const finalHeat = series!.heats[2]!;
  const finalPlayhead = finalHeat.startTick + finalHeat.countdownTicks;
  await page.getByTestId("race-scrub").evaluate((node, value) => {
    const input = node as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, finalPlayhead);
  await expect(page.getByTestId("race-current-heat")).toContainText("Round 3 · Heat 1");

  // The same seed and configuration reproduce identical final results and trace.
  const forcedResponse = await request.post(`${API_ORIGIN}/api/races/${race.id}/simulate`, {
    data: { force: true },
  });
  expect(forcedResponse.ok()).toBeTruthy();
  const forced = (await forcedResponse.json()) as RunRecord;
  expect(forced.traceChecksum).toBe(run.traceChecksum);
  expect(forced.result.standings).toEqual(run.result.standings);
  expect(forced.result.series).toEqual(run.result.series);

  await request.delete(`${API_ORIGIN}/api/projects/${projectId}`);
});

/**
 * Workflow 3: five participants enter a bracket with byes, each heat advances a
 * single winner, and the final heat determines the champion.
 */
test("workflow 3: executes a tournament bracket with byes and replays the champion", async ({
  request,
  page,
}) => {
  const projectId = await createProject(request, "Tournament E2E");
  const track = await createFinishTrack(request, projectId, "Bracket Arena");
  const race = await createRace(request, projectId, {
    name: "Five Marble Bracket",
    seed: "aaaabbbbccccdddd",
    raceType: "TOURNAMENT",
    trackId: track.id,
    config: {
      rules: {
        tournamentHeatSize: 2,
        countdownSec: 0,
        maxDurationSec: 6,
        eliminationMode: "FALL_BELOW_Y",
      },
    },
  });
  await saveParticipants(request, race.id, participantPayload(ROSTER.slice(0, 5), 0x505050));

  const run = await simulate(request, race.id);
  const series = run.result.series;
  expect(series).toBeDefined();
  expect(series!.roundsExecuted).toBe(3);
  expect(series!.heatCount).toBe(6);
  expect(series!.heats.filter((heat) => heat.bye).length).toBeGreaterThanOrEqual(2);

  const rounds = new Map<number, SeriesHeat[]>();
  for (const heat of series!.heats) {
    const bucket = rounds.get(heat.round) ?? [];
    bucket.push(heat);
    rounds.set(heat.round, bucket);
  }
  expect([...rounds.keys()].sort()).toEqual([1, 2, 3]);
  for (const heats of rounds.values()) {
    const participants = heats.flatMap((heat) => heat.participantIds);
    expect(new Set(participants).size).toBe(participants.length);
    const advanced = heats.flatMap((heat) => heat.advancedParticipantIds);
    expect(advanced).toHaveLength(heats.length);
    expect(new Set(advanced).size).toBe(advanced.length);
  }
  const finalHeat = series!.heats[series!.heats.length - 1]!;
  expect(finalHeat.round).toBe(3);
  expect(finalHeat.advancedParticipantIds).toHaveLength(1);
  expect(run.result.winner?.participantId).toBe(finalHeat.advancedParticipantIds[0]);
  expect(run.result.standings.map((entry) => entry.placement)).toEqual([1, 2, 3, 4, 5]);

  const heatRows = await request.get(`${API_ORIGIN}${run.heatsUrl}`);
  expect(heatRows.ok()).toBeTruthy();
  const persistedHeats = (await heatRows.json()) as Array<{ round: number }>;
  expect(persistedHeats.map((row) => row.round)).toEqual([1, 1, 1, 2, 2, 3]);

  const eventsResponse = await request.get(`${API_ORIGIN}${run.eventsUrl}`);
  expect(eventsResponse.ok()).toBeTruthy();
  const eventTypes = (
    (await eventsResponse.json()) as {
      events: Array<{ type: string }>;
    }
  ).events.map((entry) => entry.type);
  expect(eventTypes.filter((type) => type === "series.heat")).toHaveLength(6);
  expect(eventTypes).toContain("series.end");

  await assertVerifiedBundle(request, run);

  await page.goto(`/projects/${projectId}/races/${race.id}?run=${run.id}`);
  await expect(page.getByTestId("race-replay-page")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("race-scrub")).toBeEnabled({ timeout: 120_000 });
  await expect(page.getByTestId("race-series")).toBeVisible();
  await expect(page.getByTestId("race-series").locator("tbody tr")).toHaveCount(6);
  await expect(page.getByTestId("race-winner")).toContainText("Champion");
  const standings = page.getByTestId("race-standings");
  await expect(standings.locator("tbody tr")).toHaveCount(5);

  await request.delete(`${API_ORIGIN}/api/projects/${projectId}`);
});
