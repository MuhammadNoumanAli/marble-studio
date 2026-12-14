import { describe, expect, it } from "vitest";
import { RaceHeat } from "./heat.js";
import { resolveRaceRules } from "./rules.js";
import { tournamentAdvance } from "./series.js";
import type {
  RaceEvent,
  RaceEventType,
  RaceParticipantIdentity,
  RaceSensorTouch,
  RaceStanding,
  RaceRules,
} from "./types.js";
import type { RaceType } from "@marble-studio/shared-types";

function participant(index: number): RaceParticipantIdentity {
  return {
    participantId: `participant-${index}`,
    seedIndex: index,
    displayName: `Marble ${index}`,
    countryCode: "AA",
    colorPrimary: "#112233",
  };
}

function roster(count: number): RaceParticipantIdentity[] {
  return Array.from({ length: count }, (_, index) => participant(index));
}

function transforms(count: number, ys?: readonly number[]): Float32Array {
  const data = new Float32Array(count * 7);
  for (let index = 0; index < count; index += 1) {
    const offset = index * 7;
    data[offset] = index;
    data[offset + 1] = ys?.[index] ?? 0;
    data[offset + 2] = 0;
    // Identity quaternion at +3..+6.
    data[offset + 6] = 1;
  }
  return data;
}

function touches(...entries: Array<[RaceSensorTouch["kind"], string, number]>): RaceSensorTouch[] {
  return entries.map(([kind, elementId, marbleIndex]) => ({ kind, elementId, marbleIndex }));
}

function types(events: readonly RaceEvent[]): RaceEventType[] {
  return events.map((event) => event.type);
}

function placements(standings: readonly RaceStanding[]): Array<[number, number]> {
  return standings.map((entry) => [entry.seedIndex, entry.placement]);
}

function makeHeat(
  mode: RaceType,
  participants: RaceParticipantIdentity[],
  overrides?: Parameters<typeof resolveRaceRules>[1],
): RaceHeat {
  // Most rule tests exercise the racing ticks directly; countdown has its own
  // tests and the default rules keep the production three-second gate.
  return new RaceHeat({
    mode,
    rules: resolveRaceRules(mode, { countdownSec: 0, ...overrides }),
    participants,
  });
}

describe("RaceHeat construction", () => {
  it("emits countdown and start once and sorts participants by seedIndex", () => {
    const heat = new RaceHeat({
      mode: "LAST_STANDING",
      rules: resolveRaceRules("LAST_STANDING", { countdownSec: 0 }),
      participants: [participant(2), participant(0), participant(1)],
    });
    expect(heat.participants.map((entry) => entry.seedIndex)).toEqual([0, 1, 2]);
    const events = heat.initialEvents();
    expect(types(events)).toEqual(["race.countdown", "race.start"]);
    expect(events.map((event) => event.tick)).toEqual([0, 0]);
    expect(heat.initialEvents()).toEqual([]);
  });

  it("places the start event at the end of a three-second countdown", () => {
    const heat = makeHeat("FINISH_LINE", roster(2), { countdownSec: 3 });
    expect(heat.countdownTicks).toBe(180);
    const events = heat.initialEvents();
    expect(types(events)).toEqual(["race.countdown", "race.start"]);
    expect(events.map((event) => event.tick)).toEqual([0, 180]);
  });

  it("rejects duplicate seeds, duplicate ids and empty rosters", () => {
    const rules = resolveRaceRules("LAST_STANDING");
    expect(
      () =>
        new RaceHeat({
          mode: "LAST_STANDING",
          rules,
          participants: [participant(0), participant(0)],
        }),
    ).toThrow(/Duplicate seedIndex/);
    expect(
      () =>
        new RaceHeat({
          mode: "LAST_STANDING",
          rules,
          participants: [
            { ...participant(0), participantId: "same" },
            { ...participant(1), participantId: "same" },
          ],
        }),
    ).toThrow(/Duplicate participant id/);
    expect(() => new RaceHeat({ mode: "LAST_STANDING", rules, participants: [] })).toThrow(
      /at least one participant/,
    );
  });

  it("rejects a frame that does not advance or does not cover the roster", () => {
    const heat = makeHeat("LAST_STANDING", roster(2));
    expect(() => heat.update({ tick: 0, transforms: transforms(2) })).toThrow(/must advance/);
    expect(() => heat.update({ tick: 1, transforms: transforms(1) })).toThrow(/cover every/);
  });
});

describe("countdown gating", () => {
  it("ignores finishes, falls and sensors until the countdown elapses", () => {
    const heat = makeHeat("FINISH_LINE", roster(2), {
      countdownSec: 3,
      maxDurationSec: 10,
    });
    heat.prime(transforms(2));
    heat.initialEvents();
    for (let tick = 1; tick <= 180; tick += 1) {
      const events = heat.update({
        tick,
        transforms: transforms(2, [-50, -50]),
        touches: touches(["finish", "finish-line", 0], ["elimination", "hole-1", 1]),
      });
      expect(events).toEqual([]);
      expect(heat.completed).toBe(false);
    }
    expect(heat.finishCount).toBe(0);
    expect(heat.eliminationCount).toBe(0);
    expect(heat.racing).toBe(false);

    const started = heat.update({
      tick: 181,
      transforms: transforms(2),
      touches: touches(["finish", "finish-line", 0]),
    });
    expect(started.map((event) => event.type)).toEqual(["finish"]);
    expect(started[0]?.tick).toBe(181);
    expect(heat.finishCount).toBe(1);
  });

  it("starts racing on tick 1 with a zero-second countdown", () => {
    const heat = makeHeat("FINISH_LINE", roster(2), { countdownSec: 0 });
    heat.prime(transforms(2));
    expect(heat.initialEvents().map((event) => event.tick)).toEqual([0, 0]);
    const events = heat.update({
      tick: 1,
      transforms: transforms(2),
      touches: touches(["finish", "finish-line", 0]),
    });
    expect(events.filter((event) => event.type === "finish")).toHaveLength(1);
  });

  it("counts the time limit from race start, not from countdown start", () => {
    const heat = makeHeat("SURVIVAL", roster(2), {
      countdownSec: 3,
      maxDurationSec: 5,
      eliminationMode: "NONE",
    });
    heat.prime(transforms(2));
    heat.initialEvents();
    for (let tick = 1; tick <= 478; tick += 1) {
      heat.update({ tick, transforms: transforms(2) });
      expect(heat.completed).toBe(false);
    }
    heat.update({ tick: 479, transforms: transforms(2) });
    expect(heat.completed).toBe(true);
    const result = heat.result();
    expect(result.completionReason).toBe("TIME_LIMIT");
    expect(result.frameCount).toBe(480);
    expect(result.durationSeconds).toBeCloseTo(8, 6);
  });
});

describe("elimination ordering", () => {
  it("eliminates the deepest marble first and ties break on seedIndex", () => {
    const heat = makeHeat("LAST_STANDING", roster(5));
    heat.initialEvents();
    const events = heat.update({
      tick: 1,
      transforms: transforms(5, [0, -6.5, -9, -6.5, 0]),
    });
    const eliminations = events.filter((event) => event.type === "elimination");
    expect(eliminations.map((event) => event.seedIndex)).toEqual([2, 1, 3]);
    expect(
      eliminations.map((event) => (event.data as { eliminationOrder: number }).eliminationOrder),
    ).toEqual([1, 2, 3]);
    expect((eliminations[0]!.data as { reason: string }).reason).toBe("FELL");
    expect(heat.eliminationCount).toBe(3);
  });

  it("never eliminates the same marble twice across frames or touch kinds", () => {
    const heat = makeHeat("LAST_STANDING", roster(3));
    heat.initialEvents();
    const first = heat.update({
      tick: 1,
      transforms: transforms(3, [-10, 0, 0]),
      touches: touches(["elimination", "hole-1", 0]),
    });
    const second = heat.update({
      tick: 2,
      transforms: transforms(3, [-20, 0, 0]),
      touches: touches(["elimination", "hole-1", 0], ["elimination", "hole-1", 0]),
    });
    expect(first.filter((event) => event.type === "elimination")).toHaveLength(1);
    expect(second.filter((event) => event.type === "elimination")).toHaveLength(0);
    expect(heat.eliminationCount).toBe(1);
  });

  it("ignores elimination sensors and falls when eliminationMode is NONE", () => {
    const heat = makeHeat("LAST_STANDING", roster(2), { eliminationMode: "NONE" });
    heat.initialEvents();
    const events = heat.update({
      tick: 1,
      transforms: transforms(2, [-100, -100]),
      touches: touches(["elimination", "hole-1", 0]),
    });
    expect(events.filter((event) => event.type === "elimination")).toHaveLength(0);
    expect(heat.eliminationCount).toBe(0);
  });

  it("only eliminates on sensors in ZONE_ONLY mode", () => {
    const heat = makeHeat("LAST_STANDING", roster(2), { eliminationMode: "ZONE_ONLY" });
    heat.initialEvents();
    const fell = heat.update({ tick: 1, transforms: transforms(2, [-50, 0]) });
    expect(fell.filter((event) => event.type === "elimination")).toHaveLength(0);
    const touched = heat.update({
      tick: 2,
      transforms: transforms(2, [-50, 0]),
      touches: touches(["elimination", "hole-1", 0]),
    });
    const elimination = touched.find((event) => event.type === "elimination");
    expect(elimination?.seedIndex).toBe(0);
    expect((elimination?.data as { reason: string }).reason).toBe("ZONE");
  });

  it("orders placements winner, survivors, then elimination order reversed", () => {
    const heat = makeHeat("LAST_STANDING", roster(4));
    heat.initialEvents();
    heat.update({ tick: 1, transforms: transforms(4, [-9, 0, 0, 0]) });
    heat.update({ tick: 2, transforms: transforms(4, [-9, -7, 0, 0]) });
    const events = heat.update({ tick: 3, transforms: transforms(4, [-9, -7, 0, -12]) });
    expect(heat.completed).toBe(true);
    expect(types(events).slice(-3)).toEqual(["winner", "celebration", "race.end"]);
    const result = heat.result();
    expect(result.completionReason).toBe("LAST_STANDING");
    expect(result.winner?.seedIndex).toBe(2);
    expect(placements(result.standings)).toEqual([
      [2, 1],
      [3, 2],
      [1, 3],
      [0, 4],
    ]);
  });
});

describe("finish-line detection", () => {
  it("records finishes once, in seedIndex order, and disables the marble", () => {
    const heat = makeHeat("FINISH_LINE", roster(4));
    heat.initialEvents();
    const events = heat.update({
      tick: 5,
      transforms: transforms(4),
      touches: touches(
        ["finish", "finish-line", 3],
        ["finish", "finish-line", 1],
        ["finish", "finish-line", 1],
      ),
    });
    const finishes = events.filter((event) => event.type === "finish");
    expect(finishes.map((event) => event.seedIndex)).toEqual([1, 3]);
    expect(heat.disabledIndices).toEqual([1, 3]);
    expect(heat.completed).toBe(false);
  });

  it("completes only after every marble has finished or been eliminated", () => {
    const heat = makeHeat("FINISH_LINE", roster(3));
    heat.initialEvents();
    heat.update({
      tick: 1,
      transforms: transforms(3),
      touches: touches(["finish", "finish-line", 2]),
    });
    heat.update({ tick: 2, transforms: transforms(3, [0, -50, 0]) });
    const ending = heat.update({
      tick: 3,
      transforms: transforms(3, [0, -50, 0]),
      touches: touches(["finish", "finish-line", 0]),
    });
    expect(heat.completed).toBe(true);
    const result = heat.result();
    expect(result.completionReason).toBe("ALL_FINISHED");
    expect(result.winner?.seedIndex).toBe(2);
    expect(placements(result.standings)).toEqual([
      [2, 1],
      [0, 2],
      [1, 3],
    ]);
    expect(types(ending)).toContain("race.end");
  });

  it("awards a finish-line timeout to the greatest progress, not to seed 0", () => {
    const heat = makeHeat("FINISH_LINE", roster(4), {
      maxDurationSec: 5,
      eliminationMode: "NONE",
      finishLineRequired: true,
    });
    const spawn = transforms(4);
    heat.prime(spawn);
    heat.initialEvents();
    for (let tick = 1; tick <= 299; tick += 1) {
      const frame = new Float32Array(spawn);
      frame[2 * 7] = 12;
      frame[1 * 7] = 4;
      heat.update({ tick, transforms: frame });
    }
    expect(heat.completed).toBe(true);
    const result = heat.result();
    expect(result.completionReason).toBe("TIME_LIMIT");
    expect(result.winner?.seedIndex).toBe(2);
    expect(placements(result.standings)).toEqual([
      [2, 1],
      [1, 2],
      [0, 3],
      [3, 4],
    ]);
  });

  it("keeps a marble that finishes and falls in the same tick as finished", () => {
    const heat = makeHeat("FINISH_LINE", roster(2));
    heat.initialEvents();
    heat.update({
      tick: 1,
      transforms: transforms(2),
    });
    heat.update({ tick: 2, transforms: transforms(2, [0, -50]) });
    const events = heat.update({
      tick: 3,
      transforms: transforms(2, [-50, -50]),
      touches: touches(["finish", "finish-line", 0]),
    });
    const eliminated = events.filter((event) => event.type === "elimination");
    expect(eliminated).toHaveLength(0);
    const result = heat.result();
    expect(result.completionReason).toBe("ALL_FINISHED");
    const finished = result.standings.find((entry) => entry.seedIndex === 0);
    expect(finished?.status).toBe("WINNER");
    expect(finished?.eliminatedTick).toBeNull();
  });
});

describe("race completion", () => {
  it("ends a last-standing heat as soon as one marble is left", () => {
    const heat = makeHeat("LAST_STANDING", roster(3));
    heat.initialEvents();
    const events = heat.update({ tick: 1, transforms: transforms(3, [-9, -9, 0]) });
    expect(heat.completed).toBe(true);
    const result = heat.result();
    expect(result.completionReason).toBe("LAST_STANDING");
    expect(result.winner?.seedIndex).toBe(2);
    expect(result.activeCount).toBe(1);
    expect(result.eliminatedCount).toBe(2);
    expect(types(events).slice(-3)).toEqual(["winner", "celebration", "race.end"]);
  });

  it("reports ELIMINATED_ALL with no winner when every marble falls", () => {
    const heat = makeHeat("LAST_STANDING", roster(3));
    heat.initialEvents();
    const events = heat.update({ tick: 1, transforms: transforms(3, [-9, -10, -11]) });
    expect(heat.completed).toBe(true);
    const result = heat.result();
    expect(result.completionReason).toBe("ELIMINATED_ALL");
    expect(result.winner).toBeNull();
    expect(result.standings.every((entry) => entry.status === "ELIMINATED")).toBe(true);
    expect(types(events)).not.toContain("winner");
    expect(types(events)).toContain("race.end");
  });

  it("orders an all-fall tournament heat by reverse elimination order", () => {
    const heat = makeHeat("TOURNAMENT", roster(3));
    heat.initialEvents();
    const events = heat.update({ tick: 1, transforms: transforms(3, [-9, -10, -11]) });
    expect(heat.completed).toBe(true);
    const result = heat.result();
    expect(result.completionReason).toBe("ELIMINATED_ALL");
    expect(result.winner).toBeNull();
    // The deepest fall is eliminated first, so the placement order is the
    // reverse elimination order: shallowest fall leads.
    expect(
      events.filter((event) => event.type === "elimination").map((event) => event.seedIndex),
    ).toEqual([2, 1, 0]);
    expect(placements(result.standings)).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
    ]);
    expect(tournamentAdvance(result)).toEqual({ participantId: "participant-0", allFell: true });
  });

  it("breaks all-fall ties on seedIndex before advancing a representative", () => {
    const heat = makeHeat("TOURNAMENT", roster(2));
    heat.initialEvents();
    heat.update({ tick: 1, transforms: transforms(2, [-9, -9]) });
    const result = heat.result();
    expect(result.completionReason).toBe("ELIMINATED_ALL");
    // Same depth: seed 0 is eliminated first, so seed 1 leads the standings.
    expect(placements(result.standings)).toEqual([
      [1, 1],
      [0, 2],
    ]);
    expect(tournamentAdvance(result)).toEqual({ participantId: "participant-1", allFell: true });
  });

  it("stops at the time limit and ranks survivors by seedIndex", () => {
    const heat = makeHeat("SURVIVAL", roster(4), { maxDurationSec: 5 });
    heat.initialEvents();
    let events: RaceEvent[] = [];
    for (let tick = 1; tick <= 300; tick += 1) {
      events = heat.update({ tick, transforms: transforms(4) });
      if (heat.completed) {
        break;
      }
    }
    // 300 snapshots at 60 Hz cover [0, 5) s exactly.
    expect(heat.tick).toBe(299);
    expect(heat.completed).toBe(true);
    const result = heat.result();
    expect(result.completionReason).toBe("TIME_LIMIT");
    expect(result.durationSeconds).toBeCloseTo(5, 6);
    expect(result.frameCount).toBe(300);
    expect(result.durationTicks).toBe(300);
    expect(result.winner?.seedIndex).toBe(0);
    expect(placements(result.standings)).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
    ]);
    expect(result.standings.map((entry) => entry.status)).toEqual([
      "WINNER",
      "SURVIVED",
      "SURVIVED",
      "SURVIVED",
    ]);
    expect(types(events).slice(-3)).toEqual(["winner", "celebration", "race.end"]);
  });

  it("is repeatable: identical frames produce identical events and standings", () => {
    const run = () => {
      const heat = makeHeat("LAST_STANDING", roster(6));
      const events = heat.initialEvents();
      const frames: Array<{ tick: number; ys: number[]; touches?: RaceSensorTouch[] }> = [
        { tick: 1, ys: [0, -6, 0, 0, 0, 0] },
        { tick: 2, ys: [0, -6, -9, 0, 0, 0], touches: touches(["elimination", "hole", 5]) },
        { tick: 3, ys: [0, -6, -9, -20, 0, 0] },
        { tick: 4, ys: [0, -6, -9, -20, -30, 0] },
      ];
      for (const frame of frames) {
        events.push(
          ...heat.update({
            tick: frame.tick,
            transforms: transforms(6, frame.ys),
            touches: frame.touches,
          }),
        );
      }
      return { events: JSON.stringify(events), result: JSON.stringify(heat.result()) };
    };
    expect(run()).toEqual(run());
  });
});

describe.each<RaceType>(["LAST_STANDING", "FINISH_LINE", "MULTI_ROUND", "SURVIVAL", "TOURNAMENT"])(
  "%s mode",
  (mode) => {
    function completionRun(rules?: RaceRules): RaceHeat {
      const heat = new RaceHeat({
        mode,
        rules: rules ?? resolveRaceRules(mode, { countdownSec: 0 }),
        participants: roster(4),
      });
      heat.initialEvents();
      if (mode === "FINISH_LINE") {
        heat.update({
          tick: 1,
          transforms: transforms(4),
          touches: touches(
            ["finish", "finish-line", 0],
            ["finish", "finish-line", 1],
            ["finish", "finish-line", 2],
            ["finish", "finish-line", 3],
          ),
        });
      } else {
        heat.update({ tick: 1, transforms: transforms(4, [-9, -8, -7, 0]) });
      }
      return heat;
    }

    it("completes deterministically with a winner or a documented no-winner reason", () => {
      const heat = completionRun();
      expect(heat.completed).toBe(true);
      const result = heat.result();
      if (mode === "FINISH_LINE") {
        expect(result.completionReason).toBe("ALL_FINISHED");
        expect(result.winner?.seedIndex).toBe(0);
      } else {
        expect(result.completionReason).toBe("LAST_STANDING");
        expect(result.winner?.seedIndex).toBe(3);
      }
      expect(result.standings).toHaveLength(4);
      expect(new Set(result.standings.map((entry) => entry.placement)).size).toBe(4);
    });

    it("ignores frames after completion", () => {
      const heat = completionRun();
      expect(heat.update({ tick: 99, transforms: transforms(4) })).toEqual([]);
    });

    it("clamps every mode to the configured maximum duration", () => {
      const clockOnly = new RaceHeat({
        mode,
        rules: {
          ...resolveRaceRules(mode),
          countdownSec: 0,
          maxDurationSec: 5,
          eliminationMode: "NONE",
          finishLineRequired: false,
        },
        participants: roster(3),
      });
      clockOnly.initialEvents();
      for (let tick = 1; tick <= 300; tick += 1) {
        clockOnly.update({ tick, transforms: transforms(3) });
      }
      expect(clockOnly.completed).toBe(true);
      expect(clockOnly.result().completionReason).toBe("TIME_LIMIT");
    });
  },
);
