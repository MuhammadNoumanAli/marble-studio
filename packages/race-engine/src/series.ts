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
