import { z } from "zod";
import { RaceType } from "../enums.js";
import { HexSeedSchema, JsonObjectSchema } from "./common.js";

export const RaceTypeSchema = z.enum([
  "LAST_STANDING",
  "FINISH_LINE",
  "MULTI_ROUND",
  "SURVIVAL",
  "TOURNAMENT",
]);

export const RaceStatusSchema = z.enum(["DRAFT", "READY", "ARCHIVED"]);

export const RaceCreateSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120, "Name is too long"),
  description: z.string().trim().max(2000, "Description is too long").default(""),
  raceType: RaceTypeSchema.default(RaceType.LAST_STANDING),
  seed: HexSeedSchema.optional(),
  config: JsonObjectSchema.optional(),
});

export const RaceUpdateSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(120, "Name is too long").optional(),
    description: z.string().trim().max(2000, "Description is too long").optional(),
    raceType: RaceTypeSchema.optional(),
    status: RaceStatusSchema.optional(),
    config: JsonObjectSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required",
  });

export type RaceCreateInput = z.input<typeof RaceCreateSchema>;
export type RaceCreate = z.output<typeof RaceCreateSchema>;
export type RaceUpdate = z.output<typeof RaceUpdateSchema>;
