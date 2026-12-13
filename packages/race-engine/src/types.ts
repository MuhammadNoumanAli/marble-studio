import type { RaceRulesOverride, RaceType } from "@marble-studio/shared-types";

export type EliminationMode = "FALL_BELOW_Y" | "ZONE_ONLY" | "NONE";

/** Version stored on SimulationRun rows and used for run reuse. */
export const RACE_SIMULATION_VERSION = "1.0.0";

export const DEFAULT_SIMULATION_DT = 1 / 60;

export interface RaceRules {
  mode: RaceType;
  eliminationMode: EliminationMode;
  /** Marbles whose center falls below this height are eliminated. */
  fallBelowY: number;
  maxDurationSec: number;
  countdownSec: number;
  rounds: number;
  /** Maximum marbles per tournament heat; every heat advances one winner. */
  tournamentHeatSize: number;
  /** Crossing a finish-line sensor records a finish in this mode. */
  finishLineRequired: boolean;
}

/** The immutable identity carried into the engine, in physics spawn order. */
export interface RaceParticipantIdentity {
  participantId: string;
  seedIndex: number;
  displayName: string;
  countryCode: string;
  colorPrimary: string;
}

export type RaceSensorKind = "finish" | "elimination";

/** One sensor overlap reported by the physics engine for the current tick. */
export interface RaceSensorTouch {
  kind: RaceSensorKind;
  elementId: string;
  marbleIndex: number;
}

export interface RaceFrame {
  tick: number;
  /** Interleaved position xyz + quaternion xyzw for every participating marble. */
  transforms: Float32Array;
  /** Sensor overlaps that started during this tick. */
  touches?: readonly RaceSensorTouch[];
}

export type RaceEventType =
  | "race.countdown"
  | "race.start"
  | "elimination"
  | "finish"
  | "race.end"
  | "winner"
  | "celebration"
  | "series.round"
  | "series.heat"
  | "series.bye"
  | "series.end";

export interface RaceEvent {
  tick: number;
  type: RaceEventType;
  participantId?: string;
  seedIndex?: number;
  round?: number;
  data?: Record<string, unknown>;
}

export type StandingStatus = "WINNER" | "FINISHED" | "SURVIVED" | "ELIMINATED";

export interface RaceStanding {
  participantId: string;
  seedIndex: number;
  displayName: string;
  countryCode: string;
  colorPrimary: string;
  placement: number;
  status: StandingStatus;
  eliminatedTick: number | null;
  finishedTick: number | null;
  finishOrder: number | null;
}

export type RaceCompletionReason =
  | "LAST_STANDING"
  | "ALL_FINISHED"
  | "ELIMINATED_ALL"
  | "TIME_LIMIT"
  | "SERIES_COMPLETE"
  | "NO_CHAMPION";

/** One executed heat in a multi-round or tournament series. */
export interface SeriesHeatResult {
  round: number;
  heat: number;
  bye: boolean;
  startTick: number;
  endTick: number;
  /** Countdown ticks at the start of this heat; identical for every heat. */
  countdownTicks: number;
  participantIds: string[];
  advancedParticipantIds: string[];
  winnerId: string | null;
  completionReason: RaceCompletionReason;
  standings: RaceStanding[];
}

export interface SeriesResultSummary {
  roundsExecuted: number;
  heatCount: number;
  heats: SeriesHeatResult[];
}

export interface RaceResult {
  mode: RaceType;
  completed: boolean;
  completionReason: RaceCompletionReason;
  /** Snapshot count times the snapshot interval; Section 8.5.1 semantics. */
  durationTicks: number;
  durationSeconds: number;
  countdownSeconds: number;
  /** Simulation ticks spent counting down before the race starts. */
  countdownTicks: number;
  /** First racing tick; equals countdownTicks. */
  raceStartTick: number;
  maxDurationSec: number;
  frameCount: number;
  winner: RaceStanding | null;
  standings: RaceStanding[];
  activeCount: number;
  eliminatedCount: number;
  finishedCount: number;
  /** Present for MULTI_ROUND and TOURNAMENT runs. */
  series?: SeriesResultSummary;
}

export interface RaceHeatOptions {
  mode: RaceType;
  rules: RaceRules;
  participants: readonly RaceParticipantIdentity[];
}

export type RaceRuleOverrides = RaceRulesOverride;
