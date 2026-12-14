import { describe, expect, it } from "vitest";
import { rankLiveBoard, type LiveBoardEntry } from "./live.js";
import type { RaceStanding, StandingStatus } from "./types.js";

function standing(
  seedIndex: number,
  options: {
    placement?: number;
    status?: StandingStatus;
    finishedTick?: number | null;
    finishOrder?: number | null;
    eliminatedTick?: number | null;
  } = {},
): RaceStanding {
  return {
    participantId: `p${seedIndex}`,
    seedIndex,
    displayName: `Marble ${seedIndex}`,
    countryCode: "AA",
    colorPrimary: "#112233",
    placement: options.placement ?? seedIndex + 1,
    status: options.status ?? "SURVIVED",
    eliminatedTick: options.eliminatedTick ?? null,
    finishedTick: options.finishedTick ?? null,
    finishOrder: options.finishOrder ?? null,
  };
}

function row(
  seedIndex: number,
  state: "finished" | "active" | "eliminated",
  options: {
    y?: number | null;
    placement?: number;
    tick?: number;
    finishOrder?: number;
  } = {},
): LiveBoardEntry {
  const finished = state === "finished";
  const eliminated = state === "eliminated";
  return {
    standing: standing(seedIndex, {
      placement: options.placement,
      status: finished ? "FINISHED" : eliminated ? "ELIMINATED" : "SURVIVED",
      finishedTick: finished ? (options.tick ?? 10) : null,
      finishOrder: finished ? (options.finishOrder ?? null) : null,
      eliminatedTick: eliminated ? (options.tick ?? 10) : null,
    }),
    y: options.y ?? (state === "active" ? 0 : null),
    finished,
    eliminated,
  };
}

function order(entries: readonly LiveBoardEntry[]): number[] {
  return rankLiveBoard(entries, false).map((entry) => entry.standing.seedIndex);
}

describe("live leaderboard ranking", () => {
  it("groups finished marbles ahead of racing marbles and eliminations", () => {
    expect(order([row(0, "eliminated"), row(1, "active"), row(2, "finished")])).toEqual([2, 1, 0]);
  });

  it("orders finishers by finish order, not seed", () => {
    const entries = [
      row(0, "finished", { finishOrder: 2, tick: 20 }),
      row(1, "finished", { finishOrder: 1, tick: 10 }),
    ];
    expect(order(entries)).toEqual([1, 0]);
    expect(rankLiveBoard(entries, false)[0]?.standing.seedIndex).toBe(1);
  });

  it("orders active marbles by height and breaks ties on seedIndex", () => {
    const entries = [
      row(3, "active", { y: 8 }),
      row(1, "active", { y: 12 }),
      row(2, "active", { y: 8 }),
    ];
    expect(order(entries)).toEqual([1, 2, 3]);
  });

  it("orders eliminations latest-first like the official reverse elimination order", () => {
    const entries = [
      row(0, "eliminated", { tick: 10 }),
      row(1, "eliminated", { tick: 30 }),
      row(2, "eliminated", { tick: 20 }),
    ];
    expect(order(entries)).toEqual([1, 2, 0]);
  });

  it("breaks elimination ties on seedIndex", () => {
    const entries = [row(4, "eliminated", { tick: 15 }), row(1, "eliminated", { tick: 15 })];
    expect(order(entries)).toEqual([1, 4]);
  });

  it("shows official placement order once the heat has settled", () => {
    // Live metrics disagree with placement; the settled board must not.
    const entries = [
      row(0, "active", { y: 100, placement: 3 }),
      row(1, "finished", { finishOrder: 1, placement: 2 }),
      row(2, "eliminated", { tick: 40, placement: 1 }),
    ];
    expect(rankLiveBoard(entries, true).map((entry) => entry.standing.seedIndex)).toEqual([
      2, 1, 0,
    ]);
  });

  it("does not mutate its input", () => {
    const entries = [row(0, "eliminated"), row(1, "active"), row(2, "finished")];
    const snapshot = entries.map((entry) => entry.standing.seedIndex);
    rankLiveBoard(entries, false);
    expect(entries.map((entry) => entry.standing.seedIndex)).toEqual(snapshot);
  });
});
