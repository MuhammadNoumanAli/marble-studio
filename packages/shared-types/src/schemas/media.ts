import { z } from "zod";

/**
 * GLB models are uploaded as base64 inside JSON so the existing JSON API keeps
 * working without multipart handling. The limit is ~30 MB of model data.
 */
export const GlbUploadSchema = z.object({
  name: z.string().trim().min(1, "Model name is required").max(120, "Model name is too long"),
  dataBase64: z
    .string()
    .min(4, "Model data is missing")
    .max(40_000_000, "Model data exceeds the 30 MB limit")
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, "Model data must be base64"),
});

export type GlbUpload = z.output<typeof GlbUploadSchema>;
