import type {
  RaceParticipantIdentity,
  RaceResult,
  RaceStanding,
  SeriesHeatResult,
  SeriesResultSummary,
} from "./types.js";

/**
 * Deterministic series planning for the two multi-heat modes.
 *
 * Everything here is a pure function of the roster and the round number, so a
 * saved race always produces the same bracket. Because the physics engine is
 * deterministic too, no random draw is needed anywhere in the series.
 */

export interface SeriesHeatPlan {
  round: number;
  /** 0-based heat index inside its round. */
  heat: number;
  /** Participant indices in spawn (seedIndex) order. */
  participantIndices: number[];
}

export interface TournamentOptions {
  /** Maximum marbles per heat. Must be at least 2. */
  heatSize?: number;
  /** Marbles that advance from each heat. Must be at least 1. */
  advancePerHeat?: number;
}

export const DEFAULT_TOURNAMENT_HEAT_SIZE = 8;
export const DEFAULT_TOURNAMENT_ADVANCE_PER_HEAT = 2;

export interface SeriesHeatSummary {
  round: number;
  heat: number;
  /** Placement order, best first. */
  participantIndices: readonly number[];
}

export interface SeriesStanding {
  participantIndex: number;
  /** Sum of placements; lower is better. */
  points: number;
  wins: number;
  heats: number;
  bestPlacement: number;
}

function assertIndices(indices: readonly number[]): void {
  const seen = new Set<number>();
  for (const index of indices) {
    if (!Number.isInteger(index) || index < 0) {
      throw new RangeError(`Participant index ${String(index)} is invalid`);
    }
    if (seen.has(index)) {
      throw new Error(`Duplicate participant index ${index}`);
    }
    seen.add(index);
  }
}

export function tournamentAdvancePerHeat(options?: TournamentOptions): number {
  return Math.max(1, Math.trunc(options?.advancePerHeat ?? DEFAULT_TOURNAMENT_ADVANCE_PER_HEAT));
}

export function tournamentHeatSize(options?: TournamentOptions): number {
  return Math.max(2, Math.trunc(options?.heatSize ?? DEFAULT_TOURNAMENT_HEAT_SIZE));
}

/**
 * Deals participants into balanced heats using snake order:
 * [1,2,3,4,4,3,2,1] for eight participants in four heats. Higher seeds are
 * therefore separated rather than clustered.
 */
export function splitIntoHeats(
  participantIndices: readonly number[],
  heatCount: number,
): number[][] {
  assertIndices(participantIndices);
  const count = Math.max(1, Math.trunc(heatCount));
  const heats: number[][] = Array.from({ length: count }, () => []);
  participantIndices.forEach((participantIndex, position) => {
    const cycle = Math.floor(position / count);
    const slot = position % count;
    const target = cycle % 2 === 0 ? slot : count - 1 - slot;
    heats[target]!.push(participantIndex);
  });
  return heats;
}

/**
 * Plans the heats of one tournament round. The caller passes the survivors in
 * seed order; each call is pure, so round 2 can be planned only after round 1
 * results are known.
 */
export function planTournamentHeats(
  participantIndices: readonly number[],
  round: number,
  options?: TournamentOptions,
): SeriesHeatPlan[] {
  if (!Number.isInteger(round) || round < 1) {
    throw new RangeError(`Round must be a positive integer, received ${round}`);
  }
  if (participantIndices.length === 0) {
    throw new RangeError("A tournament round needs at least one participant");
  }
  const heatSize = tournamentHeatSize(options);
  const heatCount = Math.max(1, Math.ceil(participantIndices.length / heatSize));
  const heats = splitIntoHeats(participantIndices, heatCount);
  return heats.map((indices, heat) => ({ round, heat, participantIndices: indices }));
}

/** The number of marbles that advance from a heat of the given size. */
export function advancingCount(heatSize: number, options?: TournamentOptions): number {
  const advance = tournamentAdvancePerHeat(options);
  return Math.max(1, Math.min(heatSize, advance));
}

/**
 * Picks the advancing marbles from a finished heat's placement order. Indices
 * in `placementOrder` are participant indices, best first.
 */
export function advanceFromHeat(
  placementOrder: readonly number[],
  options?: TournamentOptions,
): number[] {
  const advance = advancingCount(placementOrder.length, options);
  return placementOrder.slice(0, advance);
}

/** Multi-round elimination is a single heat per round over every survivor. */
export function planMultiRoundHeat(
  participantIndices: readonly number[],
  round: number,
): SeriesHeatPlan {
  if (!Number.isInteger(round) || round < 1) {
    throw new RangeError(`Round must be a positive integer, received ${round}`);
  }
  assertIndices(participantIndices);
  if (participantIndices.length === 0) {
    throw new RangeError("A multi-round heat needs at least one participant");
  }
  return { round, heat: 0, participantIndices: [...participantIndices] };
}

/**
 * The top half of the placement order survives a multi-round heat. When one
 * marble is left it is the series winner; otherwise the final round is decided
 * by a single heat whose winner takes the series.
 */
export function multiRoundSurvivors(placementOrder: readonly number[]): number[] {
  if (placementOrder.length <= 1) {
    return [...placementOrder];
  }
  const advance = Math.max(1, Math.ceil(placementOrder.length / 2));
  return placementOrder.slice(0, advance);
}

/**
 * Aggregates heat results into series standings. Ties break on best placement,
 * then wins, then participant index, matching the HUD's documented order.
 */
export function aggregateSeries(summaries: readonly SeriesHeatSummary[]): SeriesStanding[] {
  const table = new Map<number, SeriesStanding>();
  for (const summary of summaries) {
    summary.participantIndices.forEach((participantIndex, position) => {
      const placement = position + 1;
      const entry = table.get(participantIndex) ?? {
        participantIndex,
        points: 0,
        wins: 0,
        heats: 0,
        bestPlacement: Number.POSITIVE_INFINITY,
      };
      entry.points += placement;
      entry.heats += 1;
      entry.bestPlacement = Math.min(entry.bestPlacement, placement);
      if (placement === 1) {
        entry.wins += 1;
      }
      table.set(participantIndex, entry);
    });
  }
  return [...table.values()].sort((a, b) => {
    if (a.points !== b.points) {
      return a.points - b.points;
    }
    if (a.bestPlacement !== b.bestPlacement) {
      return a.bestPlacement - b.bestPlacement;
    }
    if (a.wins !== b.wins) {
      return b.wins - a.wins;
    }
    return a.participantIndex - b.participantIndex;
  });
}

/** One executed heat, with global trace ticks and the participants that advanced. */
export interface SeriesHeatOutcome {
  round: number;
  heat: number;
  bye: boolean;
  participants: readonly RaceParticipantIdentity[];
  result: RaceResult;
  startTick: number;
  endTick: number;
  advancedParticipantIds: readonly string[];
}

export interface SeriesOutcome {
  champion: RaceStanding | null;
  /** Overall standings for the series, placements 1..N. */
  standings: RaceStanding[];
  summary: SeriesResultSummary;
}

interface LastAppearance {
  heat: SeriesHeatOutcome;
  standing: RaceStanding;
  advanced: boolean;
}

function shiftTicks(value: number | null, offset: number): number | null {
  return value === null ? null : value + offset;
}

function heatSummary(heat: SeriesHeatOutcome): SeriesHeatResult {
  return {
    round: heat.round,
    heat: heat.heat,
    bye: heat.bye,
    startTick: heat.startTick,
    endTick: heat.endTick,
    countdownTicks: heat.result.countdownTicks,
    participantIds: heat.participants.map((participant) => participant.participantId),
    advancedParticipantIds: [...heat.advancedParticipantIds],
    winnerId: heat.result.winner?.participantId ?? null,
    completionReason: heat.result.completionReason,
    standings: heat.result.standings.map((standing) => ({
      ...standing,
      eliminatedTick: shiftTicks(standing.eliminatedTick, heat.startTick),
      finishedTick: shiftTicks(standing.finishedTick, heat.startTick),
    })),
  };
}

/**
 * Turns executed heats into overall series standings.
 *
 * Ordering: the final-heat winner is champion; other finalists follow in
 * final-heat placement order; everyone else is ranked by the latest round they
 * reached, then their placement in that round, then original seed. A
 * participant can appear in at most one heat per round because the planner
 * partitions the roster, so no one can advance twice.
 */
export function buildSeriesOutcome(
  allParticipants: readonly RaceParticipantIdentity[],
  heats: readonly SeriesHeatOutcome[],
): SeriesOutcome {
  if (heats.length === 0) {
    throw new RangeError("A series needs at least one executed heat");
  }
  const orderedHeats = [...heats].sort((a, b) =>
    a.round === b.round ? a.heat - b.heat : a.round - b.round,
  );
  const finalHeat = orderedHeats[orderedHeats.length - 1]!;
  const championId = finalHeat.result.winner?.participantId ?? null;

  const last = new Map<string, LastAppearance>();
  for (const heat of orderedHeats) {
    const advanced = new Set(heat.advancedParticipantIds);
    for (const standing of heat.result.standings) {
      last.set(standing.participantId, {
        heat,
        standing,
        advanced: advanced.has(standing.participantId),
      });
    }
  }

  interface Row {
    participant: RaceParticipantIdentity;
    appearance: LastAppearance | null;
  }

  const rows: Row[] = allParticipants.map((participant) => ({
    participant,
    appearance: last.get(participant.participantId) ?? null,
  }));

  const rank = (row: Row): number => {
    if (row.participant.participantId === championId) {
      return 0;
    }
    if (row.appearance?.heat === finalHeat) {
      return 1;
    }
    return 2;
  };

  rows.sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) {
      return byRank;
    }
    if (rank(a) === 1) {
      return (a.appearance?.standing.placement ?? 0) - (b.appearance?.standing.placement ?? 0);
    }
    if (rank(a) === 2) {
      const roundDelta = (b.appearance?.heat.round ?? 0) - (a.appearance?.heat.round ?? 0);
      if (roundDelta !== 0) {
        return roundDelta;
      }
      const placementDelta =
        (a.appearance?.standing.placement ?? 0) - (b.appearance?.standing.placement ?? 0);
      if (placementDelta !== 0) {
        return placementDelta;
      }
    }
    return a.participant.seedIndex - b.participant.seedIndex;
  });

  const standings: RaceStanding[] = rows.map((row, index) => {
    const placement = index + 1;
    const appearance = row.appearance;
    const standing = appearance?.standing;
    const isChampion = row.participant.participantId === championId;
    const isFinalist = appearance?.heat === finalHeat;
    let status: RaceStanding["status"];
    if (isChampion) {
      status = "WINNER";
    } else if (standing && isFinalist) {
      status =
        standing.status === "WINNER"
          ? "SURVIVED"
          : standing.status === "ELIMINATED"
            ? "ELIMINATED"
            : standing.status;
    } else {
      status = "ELIMINATED";
    }
    const localEliminated = standing?.eliminatedTick ?? null;
    const eliminatedTick = appearance
      ? localEliminated !== null
        ? appearance.heat.startTick + localEliminated
        : status === "ELIMINATED"
          ? appearance.heat.endTick
          : null
      : null;
    return {
      participantId: row.participant.participantId,
      seedIndex: row.participant.seedIndex,
      displayName: row.participant.displayName,
      countryCode: row.participant.countryCode,
      colorPrimary: row.participant.colorPrimary,
      placement,
      status,
      eliminatedTick,
      finishedTick: appearance
        ? shiftTicks(standing?.finishedTick ?? null, appearance.heat.startTick)
        : null,
      finishOrder: standing?.finishOrder ?? null,
    };
  });

  const champion = championId
    ? (standings.find((standing) => standing.participantId === championId) ?? null)
    : null;
  return {
    champion,
    standings,
    summary: {
      roundsExecuted: finalHeat.round,
      heatCount: orderedHeats.length,
      heats: orderedHeats.map(heatSummary),
    },
  };
}

export interface TournamentAdvance {
  /** The participant the bracket advances from this heat. */
  participantId: string;
  /**
   * True when every marble in the heat fell (`ELIMINATED_ALL`), so the heat
   * produced no winner and the bracket advanced the top of the documented
   * placement order instead. The heat result still reports `winner: null`.
   */
  allFell: boolean;
}

/**
 * Chooses the single participant a tournament heat advances.
 *
 * Normally the heat winner advances. A heat where every marble fell has no
 * winner (`ELIMINATED_ALL`); rather than fabricating one, the bracket advances
 * exactly one representative: the top of the heat's documented placement
 * order. At `ELIMINATED_ALL` that is the marble eliminated last (the shallowest
 * fall within a tie-break tick), because standings list eliminations in
 * reverse elimination order. The decision stays deterministic and the heat
 * result keeps `winner: null`, so no heat ever reports a winner it did not
 * have. A final heat that ends this way leaves the series without a champion.
 */
export function tournamentAdvance(result: RaceResult): TournamentAdvance {
  const leader = result.standings[0];
  if (!leader) {
    throw new RangeError("A tournament heat produced no standings");
  }
  if (result.winner) {
    return { participantId: result.winner.participantId, allFell: false };
  }
  if (result.completionReason !== "ELIMINATED_ALL") {
    throw new Error(
      `Tournament heat has no winner for completion reason ${result.completionReason}`,
    );
  }
  return { participantId: leader.participantId, allFell: true };
}

/** Seeds a derived per-heat seed without ever passing the 64-bit value through Number. */
export function deriveHeatSeed(seed: bigint, round: number, heat: number): bigint {
  const UINT64_MASK = 0xffffffffffffffffn;
  const mix = 0x9e3779b97f4a7c15n;
  const index = BigInt(round * 97 + heat + 1);
  return (seed + index * mix) & UINT64_MASK;
}
