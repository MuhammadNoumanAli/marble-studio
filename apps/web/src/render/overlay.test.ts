import { describe, expect, it } from "vitest";
import type { RaceResult, RaceStanding } from "@marble-studio/race-engine";
import {
  DEFAULT_OUTRO_DURATION_SEC,
  resolveOutroStartTick,
  winnerRevealTick,
  winnerStanding,
} from "./overlay.js";

function standing(overrides: Partial<RaceStanding>): RaceStanding {
  return {
    participantId: "p1",
    seedIndex: 0,
    displayName: "Alpha",
    countryCode: "US",
    colorPrimary: "#ff0000",
    placement: 1,
    status: "FINISHED",
    eliminatedTick: null,
    finishedTick: 600,
    finishOrder: 1,
    ...overrides,
  };
}

function result(overrides: Partial<RaceResult> = {}): RaceResult {
  return {
    mode: "LAST_STANDING",
    completed: true,
    completionReason: "LAST_STANDING",
    durationTicks: 3600,
    durationSeconds: 60,
    countdownSeconds: 3,
    countdownTicks: 180,
    raceStartTick: 180,
    maxDurationSec: 60,
    frameCount: 3600,
    winner: null,
    standings: [],
    activeCount: 0,
    eliminatedCount: 0,
    finishedCount: 0,
    ...overrides,
  };
}

describe("resolveOutroStartTick", () => {
  it("matches the audio outro length formula", () => {
    expect(DEFAULT_OUTRO_DURATION_SEC).toBe(6);
    // 60 s video, 3 s countdown -> 57 s race; outro limited to 6 s.
    expect(resolveOutroStartTick({ durationTicks: 3600, raceStartTick: 180 })).toBe(3240);
    // 12 s race span -> 12/4 = 3 s outro.
    expect(resolveOutroStartTick({ durationTicks: 900, raceStartTick: 180 })).toBe(900 - 180);
    // 120 s race span -> quarter span clamps to 8 s, capped by the 6 s outro asset.
    expect(resolveOutroStartTick({ durationTicks: 7380, raceStartTick: 180 })).toBe(7380 - 360);
    // 2000 s span -> quarter span clamps to 8 s, then capped by 6 s outro asset.
    expect(resolveOutroStartTick({ durationTicks: 120_180, raceStartTick: 180 })).toBe(
      120_180 - 360,
    );
    // Short race span shorter than the minimum length.
    expect(resolveOutroStartTick({ durationTicks: 240, raceStartTick: 180 })).toBe(180);
  });

  it("prefers an explicit audio-aligned start and clamps it", () => {
    expect(
      resolveOutroStartTick({ durationTicks: 3600, raceStartTick: 180, explicitStartTick: 3000 }),
    ).toBe(3000);
    expect(
      resolveOutroStartTick({ durationTicks: 3600, raceStartTick: 180, explicitStartTick: 99999 }),
    ).toBe(3600);
    expect(
      resolveOutroStartTick({ durationTicks: 3600, raceStartTick: 180, explicitStartTick: -40 }),
    ).toBe(0);
  });

  it("honours a custom outro asset duration", () => {
    expect(
      resolveOutroStartTick({
        durationTicks: 3600,
        raceStartTick: 180,
        outroDurationSec: 3,
      }),
    ).toBe(3420);
  });
});

describe("winnerStanding and winnerRevealTick", () => {
  const alpha = standing({ participantId: "p1", displayName: "Alpha", finishedTick: 600 });
  const beta = standing({
    participantId: "p2",
    seedIndex: 1,
    displayName: "Beta",
    placement: 2,
    finishedTick: 900,
  });

  it("uses the series heat winner when a heat is active", () => {
    const board = {
      entries: [],
      heat: {
        round: 1,
        heat: 2,
        bye: false,
        startTick: 0,
        endTick: 500,
        countdownTicks: 180,
        participantIds: ["p2", "p3"],
        advancedParticipantIds: ["p2"],
        winnerId: "p2",
        completionReason: "LAST_STANDING" as const,
        standings: [alpha, beta],
      },
    };
    expect(winnerStanding(board, result({ winner: alpha }))?.participantId).toBe("p2");
    expect(winnerRevealTick(board, result())).toBe(500);
  });

  it("falls back to the stored race winner and last off-tick", () => {
    const board = { entries: [], heat: null };
    const race = result({
      winner: alpha,
      standings: [alpha, beta],
      durationTicks: 3600,
    });
    expect(winnerStanding(board, race)?.participantId).toBe("p1");
    expect(winnerRevealTick(board, race)).toBe(900);
  });

  it("clamps the reveal tick to the video duration and defaults to it", () => {
    const board = { entries: [], heat: null };
    expect(
      winnerRevealTick(
        board,
        result({
          standings: [alpha, standing({ participantId: "p3", finishedTick: 5000 })],
          durationTicks: 3600,
        }),
      ),
    ).toBe(3600);
    expect(winnerRevealTick(board, result({ standings: [], durationTicks: 1800 }))).toBe(1800);
  });
});
