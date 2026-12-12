import { z } from "zod";
import { ProjectStatus } from "../enums.js";

export const ProjectStatusSchema = z.enum(["DRAFT", "ACTIVE", "ARCHIVED"]);

export const ProjectCreateSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120, "Name is too long"),
  description: z.string().trim().max(2000, "Description is too long").default(""),
  status: ProjectStatusSchema.default(ProjectStatus.ACTIVE),
});

export const ProjectUpdateSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(120, "Name is too long").optional(),
    description: z.string().trim().max(2000, "Description is too long").optional(),
    status: ProjectStatusSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required",
  });

export type ProjectCreateInput = z.input<typeof ProjectCreateSchema>;
export type ProjectCreate = z.output<typeof ProjectCreateSchema>;
export type ProjectUpdate = z.output<typeof ProjectUpdateSchema>;
