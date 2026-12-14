import { describe, expect, it } from "vitest";
import {
  advanceFromHeat,
  advancingCount,
  aggregateSeries,
  buildSeriesOutcome,
  deriveHeatSeed,
  multiRoundSurvivors,
  planMultiRoundHeat,
  planTournamentHeats,
  splitIntoHeats,
  tournamentAdvance,
  type SeriesHeatOutcome,
} from "./series.js";
import type { RaceParticipantIdentity, RaceResult, RaceStanding, StandingStatus } from "./types.js";

describe("tournament planning", () => {
  it("deals seeds into balanced heats with snake order", () => {
    expect(splitIntoHeats([0, 1, 2, 3, 4, 5, 6, 7], 4)).toEqual([
      [0, 7],
      [1, 6],
      [2, 5],
      [3, 4],
    ]);
  });

  it("plans the same bracket for the same roster", () => {
    const roster = Array.from({ length: 32 }, (_, index) => index);
    expect(planTournamentHeats(roster, 1)).toEqual(planTournamentHeats(roster, 1));
    const heats = planTournamentHeats(roster, 1);
    expect(heats).toHaveLength(4);
    expect(heats.every((heat) => heat.participantIndices.length === 8)).toBe(true);
  });

  it("keeps a single heat when the roster already fits", () => {
    const heats = planTournamentHeats([0, 1, 2, 3, 4, 5], 3, { heatSize: 8 });
    expect(heats).toEqual([{ round: 3, heat: 0, participantIndices: [0, 1, 2, 3, 4, 5] }]);
  });

  it("advances a fixed number of marbles from each heat", () => {
    expect(advancingCount(8)).toBe(2);
    expect(advancingCount(3)).toBe(2);
    expect(advancingCount(1)).toBe(1);
    expect(advanceFromHeat([7, 3, 5], { advancePerHeat: 2 })).toEqual([7, 3]);
  });

  it("rejects invalid rounds, empty rosters and duplicate indices", () => {
    expect(() => planTournamentHeats([0], 0)).toThrow(/Round must be a positive/);
    expect(() => planTournamentHeats([], 1)).toThrow(/at least one participant/);
    expect(() => planTournamentHeats([1, 1], 1)).toThrow(/Duplicate participant/);
    expect(() => splitIntoHeats([-1], 1)).toThrow(/invalid/);
  });
});

describe("multi-round planning", () => {
  it("puts every survivor in one heat per round", () => {
    const heat = planMultiRoundHeat([4, 2, 9], 2);
    expect(heat).toEqual({ round: 2, heat: 0, participantIndices: [4, 2, 9] });
    expect(planMultiRoundHeat([1, 2], 1)).toEqual(planMultiRoundHeat([1, 2], 1));
  });

  it("advances the top half of each heat", () => {
    expect(multiRoundSurvivors([5, 2, 8, 1])).toEqual([5, 2]);
    expect(multiRoundSurvivors([5, 2, 8])).toEqual([5, 2]);
    expect(multiRoundSurvivors([5])).toEqual([5]);
    expect(multiRoundSurvivors([])).toEqual([]);
  });
});

describe("series aggregation", () => {
  it("sums placements and breaks ties on best placement then seed", () => {
    const standings = aggregateSeries([
      { round: 1, heat: 0, participantIndices: [0, 1, 2] },
      { round: 2, heat: 0, participantIndices: [1, 0, 2] },
    ]);
    expect(standings.map((entry) => entry.participantIndex)).toEqual([0, 1, 2]);
    expect(standings[0]).toMatchObject({ points: 3, wins: 1, heats: 2, bestPlacement: 1 });
    expect(standings[2]).toMatchObject({ points: 6, wins: 0, bestPlacement: 3 });
  });

  it("uses participant index as the final deterministic tie-break", () => {
    const standings = aggregateSeries([
      { round: 1, heat: 0, participantIndices: [3, 1] },
      { round: 2, heat: 0, participantIndices: [1, 3] },
    ]);
    expect(standings.map((entry) => entry.participantIndex)).toEqual([1, 3]);
    expect(standings[0]?.bestPlacement).toBe(1);
    expect(standings[1]?.bestPlacement).toBe(1);
  });
});

function identity(index: number): RaceParticipantIdentity {
  return {
    participantId: `p${index}`,
    seedIndex: index,
    displayName: `Marble ${index}`,
    countryCode: "AA",
    colorPrimary: "#112233",
  };
}

function standing(
  index: number,
  placement: number,
  status: StandingStatus,
  eliminatedTick: number | null = null,
): RaceStanding {
  return {
    participantId: `p${index}`,
    seedIndex: index,
    displayName: `Marble ${index}`,
    countryCode: "AA",
    colorPrimary: "#112233",
    placement,
    status,
    eliminatedTick,
    finishedTick: null,
    finishOrder: null,
  };
}

function heat(
  round: number,
  heatIndex: number,
  participants: number[],
  standings: RaceStanding[],
  winner: number | null,
  advanced: number[],
  startTick: number,
  endTick: number,
  bye = false,
): SeriesHeatOutcome {
  const result: RaceResult = {
    mode: "TOURNAMENT",
    completed: true,
    completionReason: winner === null ? "ELIMINATED_ALL" : "LAST_STANDING",
    durationTicks: endTick - startTick + 1,
    durationSeconds: (endTick - startTick + 1) / 60,
    countdownSeconds: 0,
    countdownTicks: 0,
    raceStartTick: 0,
    maxDurationSec: 180,
    frameCount: endTick - startTick + 1,
    winner:
      winner === null ? null : (standings.find((entry) => entry.seedIndex === winner) ?? null),
    standings,
    activeCount: winner === null ? 0 : 1,
    eliminatedCount: standings.filter((entry) => entry.status === "ELIMINATED").length,
    finishedCount: 0,
  };
  return {
    round,
    heat: heatIndex,
    bye,
    participants: participants.map(identity),
    result,
    startTick,
    endTick,
    advancedParticipantIds: advanced.map((index) => `p${index}`),
  };
}

describe("executed series outcomes", () => {
  it("ranks finalists above earlier exits and shifts elimination ticks", () => {
    const all = [0, 1, 2, 3].map(identity);
    const first = heat(
      1,
      0,
      [0, 1, 2, 3],
      [
        standing(0, 1, "WINNER"),
        standing(1, 2, "SURVIVED"),
        standing(2, 3, "ELIMINATED", 40),
        standing(3, 4, "ELIMINATED", 30),
      ],
      0,
      [0, 1],
      10,
      100,
    );
    const final = heat(
      2,
      0,
      [0, 1],
      [standing(0, 1, "WINNER"), standing(1, 2, "SURVIVED")],
      0,
      [],
      101,
      150,
    );
    const outcome = buildSeriesOutcome(all, [first, final]);
    expect(outcome.champion?.seedIndex).toBe(0);
    expect(outcome.standings.map((entry) => [entry.seedIndex, entry.placement])).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
    ]);
    expect(outcome.standings.map((entry) => entry.status)).toEqual([
      "WINNER",
      "SURVIVED",
      "ELIMINATED",
      "ELIMINATED",
    ]);
    expect(outcome.standings.find((entry) => entry.seedIndex === 2)?.eliminatedTick).toBe(50);
    expect(outcome.summary.roundsExecuted).toBe(2);
    expect(outcome.summary.heats[0]?.standings[2]?.eliminatedTick).toBe(50);
  });

  it("handles a one-participant bye and keeps every participant once", () => {
    const all = [0, 1, 2].map(identity);
    const bye = heat(1, 0, [0], [standing(0, 1, "WINNER")], 0, [0], 0, 0, true);
    const semi = heat(
      1,
      1,
      [1, 2],
      [standing(2, 1, "WINNER"), standing(1, 2, "ELIMINATED", 20)],
      2,
      [2],
      1,
      50,
    );
    const final = heat(
      2,
      0,
      [0, 2],
      [standing(2, 1, "WINNER"), standing(0, 2, "ELIMINATED", 15)],
      2,
      [],
      51,
      90,
    );
    const outcome = buildSeriesOutcome(all, [bye, semi, final]);
    expect(outcome.champion?.seedIndex).toBe(2);
    expect(outcome.standings.map((entry) => entry.seedIndex)).toEqual([2, 0, 1]);
    expect(new Set(outcome.standings.map((entry) => entry.participantId)).size).toBe(3);
    expect(outcome.summary.heats.find((entry) => entry.bye)?.participantIds).toEqual(["p0"]);
  });

  it("reports no champion when every finalist falls", () => {
    const all = [0, 1].map(identity);
    const final = heat(
      1,
      0,
      [0, 1],
      [standing(0, 1, "ELIMINATED", 10), standing(1, 2, "ELIMINATED", 5)],
      null,
      [],
      0,
      20,
    );
    const outcome = buildSeriesOutcome(all, [final]);
    expect(outcome.champion).toBeNull();
    expect(outcome.standings.map((entry) => entry.status)).toEqual(["ELIMINATED", "ELIMINATED"]);
  });

  it("derives heat seeds deterministically inside the unsigned 64-bit range", () => {
    const first = deriveHeatSeed(0x0123456789abcdefn, 2, 3);
    expect(first).toBe(deriveHeatSeed(0x0123456789abcdefn, 2, 3));
    expect(first).not.toBe(deriveHeatSeed(0x0123456789abcdefn, 2, 4));
    expect(first).toBeGreaterThanOrEqual(0n);
    expect(first).toBeLessThan(1n << 64n);
  });
});

describe("tournament all-fall advancement", () => {
  it("advances the heat winner when one exists", () => {
    const decided = heat(
      1,
      0,
      [0, 1],
      [standing(1, 1, "WINNER"), standing(0, 2, "ELIMINATED", 20)],
      1,
      [1],
      0,
      40,
    );
    expect(tournamentAdvance(decided.result)).toEqual({ participantId: "p1", allFell: false });
  });

  it("advances exactly the last-eliminated marble without fabricating a winner", () => {
    // Standings at ELIMINATED_ALL list eliminations in reverse elimination
    // order, so placement 1 is the marble eliminated last.
    const allFell = heat(
      1,
      0,
      [0, 1, 2],
      [
        standing(0, 1, "ELIMINATED", 30),
        standing(1, 2, "ELIMINATED", 31),
        standing(2, 3, "ELIMINATED", 32),
      ],
      null,
      [0],
      0,
      40,
    );
    const advance = tournamentAdvance(allFell.result);
    expect(advance).toEqual({ participantId: "p0", allFell: true });
    expect(allFell.result.winner).toBeNull();
    expect(allFell.result.completionReason).toBe("ELIMINATED_ALL");
    expect(allFell.result.standings[0]?.status).toBe("ELIMINATED");
    // Same standings always produce the same representative.
    expect(tournamentAdvance(allFell.result)).toEqual(advance);
  });

  it("rejects a heat that has no winner for another reason or no standings", () => {
    const broken = heat(
      1,
      0,
      [0, 1],
      [standing(0, 1, "WINNER"), standing(1, 2, "SURVIVED")],
      0,
      [0],
      0,
      40,
    );
    const noWinner = { ...broken.result, winner: null, completionReason: "TIME_LIMIT" as const };
    expect(() => tournamentAdvance(noWinner)).toThrow(/no winner/);
    expect(() => tournamentAdvance({ ...broken.result, standings: [] })).toThrow(/no standings/);
  });
});
