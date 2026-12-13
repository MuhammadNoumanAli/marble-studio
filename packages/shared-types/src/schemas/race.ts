import { z } from "zod";
import { RaceType } from "../enums.js";
import { HexSeedSchema, IdSchema, JsonObjectSchema } from "./common.js";

export const RaceTypeSchema = z.enum([
  "LAST_STANDING",
  "FINISH_LINE",
  "MULTI_ROUND",
  "SURVIVAL",
  "TOURNAMENT",
]);

export const RaceStatusSchema = z.enum(["DRAFT", "READY", "SIMULATING", "COMPLETED", "ARCHIVED"]);

export const EliminationModeSchema = z.enum(["FALL_BELOW_Y", "ZONE_ONLY", "NONE"]);

/**
 * Per-mode defaults live in `race-engine`; this schema validates only explicit
 * rule overrides stored in `Race.configJson.rules`.
 */
export const RaceRulesOverrideSchema = z
  .object({
    eliminationMode: EliminationModeSchema.optional(),
    fallBelowY: z.number().finite().min(-100).max(20).optional(),
    maxDurationSec: z.number().finite().min(5).max(900).optional(),
    countdownSec: z.number().finite().min(0).max(10).optional(),
    rounds: z.number().int().min(1).max(8).optional(),
    /** Maximum marbles per tournament heat; each heat advances one winner. */
    tournamentHeatSize: z.number().int().min(2).max(16).optional(),
    finishLineRequired: z.boolean().optional(),
  })
  .strict();

export type RaceRulesOverride = z.output<typeof RaceRulesOverrideSchema>;

export const RaceCreateSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120, "Name is too long"),
  description: z.string().trim().max(2000, "Description is too long").default(""),
  raceType: RaceTypeSchema.default(RaceType.LAST_STANDING),
  seed: HexSeedSchema.optional(),
  trackId: IdSchema.optional(),
  /** Applies a named template's rules; the template owns the race type. */
  templateKey: z.string().trim().min(1).max(60).optional(),
  config: JsonObjectSchema.optional(),
});

export const RaceUpdateSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(120, "Name is too long").optional(),
    description: z.string().trim().max(2000, "Description is too long").optional(),
    raceType: RaceTypeSchema.optional(),
    status: RaceStatusSchema.optional(),
    trackId: IdSchema.nullable().optional(),
    config: JsonObjectSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required",
  });

export const RaceSimulateSchema = z
  .object({
    trackId: IdSchema.optional(),
    force: z.boolean().default(false),
  })
  .strict();

export type RaceCreateInput = z.input<typeof RaceCreateSchema>;
export type RaceCreate = z.output<typeof RaceCreateSchema>;
export type RaceUpdate = z.output<typeof RaceUpdateSchema>;
export type RaceSimulate = z.output<typeof RaceSimulateSchema>;
export type RaceSimulateInput = z.input<typeof RaceSimulateSchema>;
