import type { SeriesHeatResult } from "@marble-studio/race-engine";
import { interpolateTransforms, type ParsedTrace } from "@marble-studio/simulation-core";
import type { StoredRunResult } from "@/lib/types";

export const NO_HEATS: SeriesHeatResult[] = [];

/** The latest heat whose start tick has been reached; the first heat before any start. */
export function activeHeat(
  heats: readonly SeriesHeatResult[],
  tick: number,
): SeriesHeatResult | null {
  if (heats.length === 0) {
    return null;
  }
  let active = heats[0]!;
  for (const heat of heats) {
    if (tick >= heat.startTick) {
      active = heat;
    } else {
      break;
    }
  }
  return active;
}

/**
 * Hides marbles physics has disabled. In series modes every marble not in the
 * active heat is hidden too, because only that heat's roster is simulated.
 */
export function hiddenForTick(
  result: StoredRunResult | null,
  heats: readonly SeriesHeatResult[],
  tick: number,
): ReadonlySet<number> {
  const hidden = new Set<number>();
  if (!result) {
    return hidden;
  }
  if (heats.length > 0) {
    const heat = activeHeat(heats, tick);
    if (!heat) {
      return hidden;
    }
    const allowed = new Set(heat.participantIds);
    for (const standing of heat.standings) {
      const offTick =
        standing.finishedTick !== null ? standing.finishedTick : standing.eliminatedTick;
      if (offTick !== null && tick >= offTick) {
        hidden.add(standing.seedIndex);
      }
    }
    for (const standing of result.standings) {
      if (!allowed.has(standing.participantId)) {
        hidden.add(standing.seedIndex);
      }
    }
    return hidden;
  }
  for (const standing of result.standings) {
    const offTick =
      standing.finishedTick !== null ? standing.finishedTick : standing.eliminatedTick;
    if (offTick !== null && tick >= offTick) {
      hidden.add(standing.seedIndex);
    }
  }
  return hidden;
}

/**
 * Writes the interpolated marble transforms at `playheadTicks` into `out`.
 * Snapshots are spaced by `snapshotIntervalTicks`; positions lerp and
 * quaternions use the shared shortest-arc slerp from simulation-core.
 */
export function writeFrameAtTick(
  trace: ParsedTrace,
  playheadTicks: number,
  out: Float32Array,
): void {
  if (trace.snapshotCount === 0) {
    return;
  }
  const interval = Math.max(1, trace.snapshotIntervalTicks);
  const stride = trace.marbleCount * 7;
  const lastSnapshot = trace.snapshotCount - 1;
  const position = Math.max(0, Math.min(trace.durationTicks, playheadTicks)) / interval;
  const a = Math.min(lastSnapshot, Math.floor(position));
  const b = Math.min(lastSnapshot, a + 1);
  const alpha = a === b ? 0 : Math.max(0, Math.min(1, position - a));
  const previous = trace.frames.subarray(a * stride, (a + 1) * stride);
  const current = trace.frames.subarray(b * stride, (b + 1) * stride);
  interpolateTransforms(previous, current, alpha, out);
}
