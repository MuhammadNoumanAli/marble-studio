import type { RaceStanding } from "./types.js";

/**
 * One marble as the replay HUD sees it at a playhead: its final heat standing,
 * how far it has got by now, and its current height for the in-race ordering.
 */
export interface LiveBoardEntry {
  standing: RaceStanding;
  /** World-space height at the playhead; null when the marble is off the track. */
  y: number | null;
  /** True when the marble had finished by the playhead. */
  finished: boolean;
  /** True when the marble had been eliminated by the playhead. */
  eliminated: boolean;
}

/**
 * Orders the live leaderboard with one explicit policy shared by every race
 * mode:
 *
 * - once the heat has settled (`settled`), the official placement order is
 *   authoritative, so the live board can never contradict the final standings;
 * - while racing, finishers come first in finish order, then active marbles by
 *   height (highest first), then eliminations latest-first. Those are the same
 *   building blocks the heat standings use, so the board converges on the
 *   official order instead of reversing it at the finish.
 *
 * Every tie breaks on `seedIndex`, mirroring the heat engine, and the input
 * array is never mutated.
 */
export function rankLiveBoard(
  entries: readonly LiveBoardEntry[],
  settled: boolean,
): LiveBoardEntry[] {
  const rows = [...entries];
  rows.sort((left, right) => {
    if (settled) {
      const byPlacement = left.standing.placement - right.standing.placement;
      if (byPlacement !== 0) {
        return byPlacement;
      }
      return left.standing.seedIndex - right.standing.seedIndex;
    }
    const rank = (row: LiveBoardEntry): number => (row.finished ? 0 : row.eliminated ? 2 : 1);
    const byRank = rank(left) - rank(right);
    if (byRank !== 0) {
      return byRank;
    }
    if (left.finished && right.finished) {
      const leftOrder = left.standing.finishOrder ?? left.standing.finishedTick ?? 0;
      const rightOrder = right.standing.finishOrder ?? right.standing.finishedTick ?? 0;
      if (leftOrder !== rightOrder) {
        return leftOrder - rightOrder;
      }
    } else if (!left.eliminated && !right.eliminated) {
      const byHeight = (right.y ?? -Infinity) - (left.y ?? -Infinity);
      if (byHeight !== 0) {
        return byHeight;
      }
    } else if (left.eliminated && right.eliminated) {
      // Heat standings list eliminations in reverse elimination order: the
      // marble eliminated last ranks highest.
      const byElimination =
        (right.standing.eliminatedTick ?? 0) - (left.standing.eliminatedTick ?? 0);
      if (byElimination !== 0) {
        return byElimination;
      }
    }
    return left.standing.seedIndex - right.standing.seedIndex;
  });
  return rows;
}
