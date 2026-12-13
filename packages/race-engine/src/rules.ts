import type { RaceRulesOverride, RaceType } from "@marble-studio/shared-types";
import type { RaceRules } from "./types.js";

const MODE_DEFAULTS: Readonly<Record<RaceType, RaceRules>> = {
  LAST_STANDING: {
    mode: "LAST_STANDING",
    eliminationMode: "FALL_BELOW_Y",
    fallBelowY: -5,
    maxDurationSec: 600,
    countdownSec: 3,
    rounds: 1,
    tournamentHeatSize: 8,
    finishLineRequired: false,
  },
  FINISH_LINE: {
    mode: "FINISH_LINE",
    eliminationMode: "FALL_BELOW_Y",
    fallBelowY: -5,
    maxDurationSec: 600,
    countdownSec: 3,
    rounds: 1,
    tournamentHeatSize: 8,
    finishLineRequired: true,
  },
  MULTI_ROUND: {
    mode: "MULTI_ROUND",
    eliminationMode: "FALL_BELOW_Y",
    fallBelowY: -5,
    maxDurationSec: 180,
    countdownSec: 3,
    rounds: 3,
    tournamentHeatSize: 8,
    finishLineRequired: false,
  },
  SURVIVAL: {
    mode: "SURVIVAL",
    eliminationMode: "FALL_BELOW_Y",
    fallBelowY: -5,
    maxDurationSec: 300,
    countdownSec: 3,
    rounds: 1,
    tournamentHeatSize: 8,
    finishLineRequired: false,
  },
  TOURNAMENT: {
    mode: "TOURNAMENT",
    eliminationMode: "FALL_BELOW_Y",
    fallBelowY: -5,
    maxDurationSec: 180,
    countdownSec: 3,
    rounds: 3,
    tournamentHeatSize: 8,
    finishLineRequired: false,
  },
};

export function modeDefaultRules(mode: RaceType): RaceRules {
  return { ...MODE_DEFAULTS[mode] };
}

/**
 * Mode defaults merged with validated overrides. `mode` always comes from the
 * race row, so a stale config document cannot silently change the rule set.
 */
export function resolveRaceRules(mode: RaceType, overrides?: RaceRulesOverride): RaceRules {
  const rules = modeDefaultRules(mode);
  if (!overrides) {
    return rules;
  }
  if (overrides.eliminationMode !== undefined) {
    rules.eliminationMode = overrides.eliminationMode;
  }
  if (overrides.fallBelowY !== undefined) {
    rules.fallBelowY = overrides.fallBelowY;
  }
  if (overrides.maxDurationSec !== undefined) {
    rules.maxDurationSec = overrides.maxDurationSec;
  }
  if (overrides.countdownSec !== undefined) {
    rules.countdownSec = overrides.countdownSec;
  }
  if (overrides.rounds !== undefined) {
    rules.rounds = overrides.rounds;
  }
  if (overrides.tournamentHeatSize !== undefined) {
    rules.tournamentHeatSize = overrides.tournamentHeatSize;
  }
  if (overrides.finishLineRequired !== undefined) {
    rules.finishLineRequired = overrides.finishLineRequired;
  }
  return rules;
}

/** True for modes whose simulation is a single heat. */
export function isSingleHeatMode(mode: RaceType): boolean {
  return mode === "LAST_STANDING" || mode === "FINISH_LINE" || mode === "SURVIVAL";
}

export function maxTicksFor(rules: RaceRules, dtSeconds: number): number {
  return Math.max(1, Math.round(rules.maxDurationSec / dtSeconds));
}
