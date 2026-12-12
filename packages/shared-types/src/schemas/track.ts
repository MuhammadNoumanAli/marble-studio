import { z } from "zod";
import { JsonObjectSchema } from "./common.js";

export const TrackCreateSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120, "Name is too long"),
  description: z.string().trim().max(2000, "Description is too long").default(""),
  config: JsonObjectSchema.optional(),
});

export const TrackUpdateSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(120, "Name is too long").optional(),
    description: z.string().trim().max(2000, "Description is too long").optional(),
    config: JsonObjectSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required",
  });

export type TrackCreateInput = z.input<typeof TrackCreateSchema>;
export type TrackCreate = z.output<typeof TrackCreateSchema>;
export type TrackUpdate = z.output<typeof TrackUpdateSchema>;
