import { describe, expect, it } from "vitest";
import {
  advanceFromHeat,
  advancingCount,
  aggregateSeries,
  multiRoundSurvivors,
  planMultiRoundHeat,
  planTournamentHeats,
  splitIntoHeats,
} from "./series.js";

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
