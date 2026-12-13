import type { RaceType } from "@marble-studio/shared-types";
import { DEFAULT_SIMULATION_DT } from "./types.js";
import type {
  RaceCompletionReason,
  RaceEvent,
  RaceFrame,
  RaceHeatOptions,
  RaceParticipantIdentity,
  RaceResult,
  RaceRules,
  RaceStanding,
} from "./types.js";

interface EliminationCandidate {
  index: number;
  y: number;
  reason: "FELL" | "ZONE";
  elementId: string | null;
}

const STRIDE = 7;

function maxTicksFor(rules: RaceRules, dtSeconds: number): number {
  return Math.max(1, Math.round(rules.maxDurationSec / dtSeconds));
}

/**
 * One deterministic heat. The engine never reads the clock and never calls a
 * random source: eliminations come only from the configured fall threshold and
 * sensor overlaps reported by physics. Identical frames always produce
 * identical events and standings.
 *
 * Simultaneous tie-breaks, documented for the HUD:
 * - eliminations in one tick are ordered by depth (lowest y first), then seedIndex;
 * - finishes in one tick are ordered by seedIndex;
 * - survivors at the time limit are ordered by seedIndex after finishers.
 */
export class RaceHeat {
  readonly rules: RaceRules;
  readonly participants: readonly RaceParticipantIdentity[];
  readonly dtSeconds: number;
  /**
   * Number of fixed ticks spent counting down. Physics is not stepped and the
   * rules ignore touches until this tick has elapsed, so no marble can finish
   * or be eliminated before the documented race start.
   */
  readonly countdownTicks: number;

  private readonly active: boolean[];
  private readonly eliminatedTick: Array<number | null>;
  private readonly finishedTick: Array<number | null>;
  private readonly finishOrder: number[] = [];
  private readonly eliminationOrder: number[] = [];
  private readonly disabled = new Set<number>();
  private readonly events: RaceEvent[] = [];
  private readonly spawn: Float32Array;
  private readonly progress: number[];
  private eventCursor = 0;
  private lastTick = 0;
  private done = false;
  private completionReason: RaceCompletionReason | null = null;
  private standingsCache: RaceStanding[] | null = null;
  private primed = false;

  constructor(options: RaceHeatOptions & { dtSeconds?: number }) {
    this.rules = { ...options.rules };
    this.dtSeconds = options.dtSeconds ?? DEFAULT_SIMULATION_DT;
    this.countdownTicks = Math.max(
      0,
      Math.round((Math.max(0, this.rules.countdownSec) || 0) / this.dtSeconds),
    );
    const participants = [...options.participants].sort((a, b) => a.seedIndex - b.seedIndex);
    if (participants.length === 0) {
      throw new RangeError("A race needs at least one participant");
    }
    const seedIndexes = new Set<number>();
    const participantIds = new Set<string>();
    for (const participant of participants) {
      if (seedIndexes.has(participant.seedIndex)) {
        throw new Error(`Duplicate seedIndex ${participant.seedIndex}`);
      }
      if (participantIds.has(participant.participantId)) {
        throw new Error(`Duplicate participant id ${participant.participantId}`);
      }
      seedIndexes.add(participant.seedIndex);
      participantIds.add(participant.participantId);
    }
    this.participants = participants;
    this.active = participants.map(() => true);
    this.eliminatedTick = participants.map(() => null);
    this.finishedTick = participants.map(() => null);
    this.spawn = new Float32Array(participants.length * STRIDE);
    this.progress = participants.map(() => 0);

    this.events.push({
      tick: 0,
      type: "race.countdown",
      data: {
        seconds: this.rules.countdownSec,
        ticks: this.countdownTicks,
        mode: this.rules.mode,
      },
    });
    this.events.push({
      tick: this.countdownTicks,
      type: "race.start",
      data: { participantCount: participants.length, mode: this.rules.mode },
    });
  }

  get mode(): RaceType {
    return this.rules.mode;
  }

  get completed(): boolean {
    return this.done;
  }

  get tick(): number {
    return this.lastTick;
  }

  get raceStartTick(): number {
    return this.countdownTicks;
  }

  get racing(): boolean {
    return this.lastTick > this.countdownTicks;
  }

  get disabledIndices(): readonly number[] {
    return [...this.disabled].sort((a, b) => a - b);
  }

  get eliminationCount(): number {
    return this.eliminationOrder.length;
  }

  get finishCount(): number {
    return this.finishOrder.length;
  }

  /** Events emitted by construction (countdown and start), emitted once. */
  initialEvents(): RaceEvent[] {
    return this.drainEvents();
  }

  /**
   * Records the spawn transforms used for the progress tie-break at the time
   * limit. Call once with the tick-0 frame before the first physics step.
   */
  prime(transforms: Float32Array): void {
    if (this.primed) {
      return;
    }
    if (transforms.length < this.participants.length * STRIDE) {
      throw new RangeError("Spawn transforms do not cover every participant");
    }
    this.spawn.set(transforms.subarray(0, this.participants.length * STRIDE));
    this.primed = true;
  }

  /**
   * Advances the rules by one simulated tick and returns the events emitted
   * during it. Calling with a non-increasing tick is a programming error.
   */
  update(frame: RaceFrame): RaceEvent[] {
    if (this.done) {
      return [];
    }
    if (frame.tick <= this.lastTick) {
      throw new RangeError(`Race tick must advance: received ${frame.tick} after ${this.lastTick}`);
    }
    if (frame.transforms.length < this.participants.length * STRIDE) {
      throw new RangeError("Frame transforms do not cover every participant");
    }
    this.lastTick = frame.tick;
    this.standingsCache = null;
    if (!this.primed) {
      this.prime(frame.transforms);
    }
    this.recordProgress(frame.transforms);

    // Countdown ticks are part of the trace timeline, but the race rules do not
    // run yet: sensors, falls and completion are all gated on race start.
    if (frame.tick <= this.countdownTicks) {
      return this.drainEvents();
    }

    const finishCandidates: number[] = [];
    const eliminationCandidates = new Map<number, EliminationCandidate>();

    for (const touch of frame.touches ?? []) {
      if (!Number.isInteger(touch.marbleIndex)) {
        continue;
      }
      const index = touch.marbleIndex;
      if (index < 0 || index >= this.participants.length) {
        continue;
      }
      if (!this.active[index] || this.finishedTick[index] !== null) {
        continue;
      }
      if (touch.kind === "finish") {
        if (this.rules.finishLineRequired && !finishCandidates.includes(index)) {
          finishCandidates.push(index);
        }
        continue;
      }
      if (this.rules.eliminationMode === "NONE") {
        continue;
      }
      const y = frame.transforms[index * STRIDE + 1] ?? 0;
      eliminationCandidates.set(index, {
        index,
        y,
        reason: "ZONE",
        elementId: touch.elementId,
      });
    }

    if (this.rules.eliminationMode === "FALL_BELOW_Y") {
      for (let index = 0; index < this.participants.length; index += 1) {
        if (!this.active[index] || this.finishedTick[index] !== null) {
          continue;
        }
        const y = frame.transforms[index * STRIDE + 1] ?? 0;
        if (y < this.rules.fallBelowY && !eliminationCandidates.has(index)) {
          eliminationCandidates.set(index, {
            index,
            y,
            reason: "FELL",
            elementId: null,
          });
        }
      }
    }

    finishCandidates.sort(
      (a, b) => this.participants[a]!.seedIndex - this.participants[b]!.seedIndex,
    );
    for (const index of finishCandidates) {
      this.finishedTick[index] = frame.tick;
      this.finishOrder.push(index);
      this.disabled.add(index);
      this.pushEvent({
        tick: frame.tick,
        type: "finish",
        participantId: this.participants[index]!.participantId,
        seedIndex: this.participants[index]!.seedIndex,
        data: { finishOrder: this.finishOrder.length },
      });
    }

    const eliminations = [...eliminationCandidates.values()].sort((a, b) => {
      if (a.y !== b.y) {
        return a.y - b.y;
      }
      return this.participants[a.index]!.seedIndex - this.participants[b.index]!.seedIndex;
    });
    for (const candidate of eliminations) {
      const index = candidate.index;
      if (!this.active[index] || this.eliminatedTick[index] !== null) {
        continue;
      }
      if (this.finishedTick[index] !== null) {
        // A finish and a fall in the same tick: the finish wins, because the
        // marble reached the line before it dropped out of the world.
        continue;
      }
      this.active[index] = false;
      this.eliminatedTick[index] = frame.tick;
      this.eliminationOrder.push(index);
      this.disabled.add(index);
      this.pushEvent({
        tick: frame.tick,
        type: "elimination",
        participantId: this.participants[index]!.participantId,
        seedIndex: this.participants[index]!.seedIndex,
        data: {
          reason: candidate.reason,
          elementId: candidate.elementId,
          y: Number(candidate.y.toFixed(4)),
          eliminationOrder: this.eliminationOrder.length,
        },
      });
    }

    this.maybeComplete(frame.tick);
    return this.drainEvents();
  }

  /** Final standings. Safe to call only after the heat has completed. */
  result(): RaceResult {
    if (!this.done) {
      throw new Error("RaceHeat.result() requires a completed heat");
    }
    const standings = this.standings();
    const winner = this.completionReason === "ELIMINATED_ALL" ? null : (standings[0] ?? null);
    // Section 8.5.1: durationTicks = snapshotCount × snapshotInterval (q = 1).
    const frameCount = this.lastTick + 1;
    return {
      mode: this.rules.mode,
      completed: true,
      completionReason: this.completionReason ?? "TIME_LIMIT",
      durationTicks: frameCount,
      durationSeconds: frameCount * this.dtSeconds,
      countdownSeconds: this.rules.countdownSec,
      countdownTicks: this.countdownTicks,
      raceStartTick: this.countdownTicks,
      maxDurationSec: this.rules.maxDurationSec,
      frameCount,
      winner,
      standings,
      activeCount: this.remainingIndices().length,
      eliminatedCount: this.eliminationOrder.length,
      finishedCount: this.finishOrder.length,
    };
  }

  /** Live standings; used by tests and by the HUD before the race ends. */
  standings(): RaceStanding[] {
    if (this.standingsCache) {
      return this.standingsCache.map((entry) => ({ ...entry }));
    }
    const placements = new Map<number, number>();
    let next = 1;
    for (const index of this.finishOrder) {
      placements.set(index, next);
      next += 1;
    }
    const survivors = this.remainingIndices().sort((a, b) => {
      // At the time limit, the marble that travelled furthest from its spawn
      // wins the remaining group. Finishers already precede survivors.
      if (this.completionReason === "TIME_LIMIT") {
        const byProgress = this.progress[b]! - this.progress[a]!;
        if (byProgress !== 0) {
          return byProgress;
        }
      }
      return this.participants[a]!.seedIndex - this.participants[b]!.seedIndex;
    });
    for (const index of survivors) {
      placements.set(index, next);
      next += 1;
    }
    for (let cursor = this.eliminationOrder.length - 1; cursor >= 0; cursor -= 1) {
      placements.set(this.eliminationOrder[cursor]!, next);
      next += 1;
    }
    for (let index = 0; index < this.participants.length; index += 1) {
      if (!placements.has(index)) {
        placements.set(index, next);
        next += 1;
      }
    }

    const standings = this.participants.map((participant, index) => {
      const placement = placements.get(index) ?? next;
      const eliminated = this.eliminatedTick[index] ?? null;
      const finished = this.finishedTick[index] ?? null;
      const finishOrderIndex = this.finishOrder.indexOf(index);
      let status: RaceStanding["status"];
      if (this.done && this.completionReason !== "ELIMINATED_ALL" && placement === 1) {
        status = "WINNER";
      } else if (finished !== null) {
        status = "FINISHED";
      } else if (eliminated !== null) {
        status = "ELIMINATED";
      } else {
        status = "SURVIVED";
      }
      return {
        participantId: participant.participantId,
        seedIndex: participant.seedIndex,
        displayName: participant.displayName,
        countryCode: participant.countryCode,
        colorPrimary: participant.colorPrimary,
        placement,
        status,
        eliminatedTick: eliminated,
        finishedTick: finished,
        finishOrder: finishOrderIndex >= 0 ? finishOrderIndex + 1 : null,
      };
    });
    standings.sort((a, b) => a.placement - b.placement);
    this.standingsCache = standings;
    return standings.map((entry) => ({ ...entry }));
  }

  private recordProgress(transforms: Float32Array): void {
    if (!this.primed) {
      return;
    }
    for (let index = 0; index < this.participants.length; index += 1) {
      const offset = index * STRIDE;
      const dx = (transforms[offset] ?? 0) - this.spawn[offset]!;
      const dy = (transforms[offset + 1] ?? 0) - this.spawn[offset + 1]!;
      const dz = (transforms[offset + 2] ?? 0) - this.spawn[offset + 2]!;
      const distance = dx * dx + dy * dy + dz * dz;
      if (distance > this.progress[index]!) {
        this.progress[index] = distance;
      }
    }
  }

  private remainingIndices(): number[] {
    const remaining: number[] = [];
    for (let index = 0; index < this.participants.length; index += 1) {
      if (this.active[index] && this.finishedTick[index] === null) {
        remaining.push(index);
      }
    }
    return remaining;
  }

  private maybeComplete(tick: number): void {
    const remaining = this.remainingIndices();
    const activeCount = this.active.filter(Boolean).length;
    const racingTicks = tick - this.countdownTicks;
    // The trace contains the tick-0 snapshot, so a race whose last snapshot is
    // racing tick maxTicks-1 covers exactly maxDurationSec at [0, T).
    const atLimit = racingTicks + 1 >= maxTicksFor(this.rules, this.dtSeconds);

    let reason: RaceCompletionReason | null = null;
    switch (this.rules.mode) {
      case "FINISH_LINE":
        if (remaining.length === 0) {
          reason = this.finishOrder.length > 0 ? "ALL_FINISHED" : "ELIMINATED_ALL";
        }
        break;
      case "LAST_STANDING":
      case "MULTI_ROUND":
      case "TOURNAMENT":
      case "SURVIVAL":
        if (activeCount <= 1) {
          reason = activeCount === 0 ? "ELIMINATED_ALL" : "LAST_STANDING";
        }
        break;
    }
    if (reason === null && atLimit) {
      reason = "TIME_LIMIT";
    }
    if (reason === null) {
      return;
    }

    this.done = true;
    this.completionReason = reason;
    this.standingsCache = null;
    const standings = this.standings();
    // A heat where every marble fell has no winner; the standings still record
    // elimination order so the results screen can show it.
    const winner = reason === "ELIMINATED_ALL" ? null : (standings[0] ?? null);
    if (winner) {
      this.pushEvent({
        tick,
        type: "winner",
        participantId: winner.participantId,
        seedIndex: winner.seedIndex,
        data: { placement: 1, mode: this.rules.mode, reason },
      });
      this.pushEvent({
        tick,
        type: "celebration",
        participantId: winner.participantId,
        seedIndex: winner.seedIndex,
        data: {
          winnerSeedIndex: winner.seedIndex,
          countryCode: winner.countryCode,
          displayName: winner.displayName,
        },
      });
    }
    this.pushEvent({
      tick,
      type: "race.end",
      data: {
        reason,
        mode: this.rules.mode,
        durationTicks: tick + 1,
        countdownTicks: this.countdownTicks,
        winnerSeedIndex: winner?.seedIndex ?? null,
        placements: standings.map((entry) => ({
          seedIndex: entry.seedIndex,
          placement: entry.placement,
          status: entry.status,
        })),
      },
    });
  }

  private pushEvent(event: RaceEvent): void {
    this.events.push(event);
  }

  private drainEvents(): RaceEvent[] {
    const events = this.events.slice(this.eventCursor);
    this.eventCursor = this.events.length;
    return events;
  }
}
