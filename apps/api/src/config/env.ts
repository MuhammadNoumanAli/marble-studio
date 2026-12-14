import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_HOST: z.string().min(1).default("127.0.0.1"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  WEB_ORIGIN: z.string().url().default("http://localhost:5173"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  STORAGE_ROOT: z.string().min(1, "STORAGE_ROOT is required"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  FFMPEG_PATH: z.string().optional(),
  FFMPEG_ENCODER: z.enum(["auto", "qsv", "mf", "libx264"]).default("auto"),
  WORKER_API_TOKEN: z.string().optional(),
  TOKEN_ENCRYPTION_KEY: z.string().optional(),
  /** Free-space guard applied before a render job is queued (docs/08 §8.15). */
  RENDER_MIN_FREE_GB: z.coerce.number().nonnegative().max(100_000).default(8),
  RENDER_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  /** Root of the licensed audio catalog (assets/audio by default). */
  AUDIO_ASSETS_DIR: z.string().min(1).optional(),
});

export type Env = z.output<typeof EnvSchema>;

export function validateEnv(config: Record<string, unknown>): Env {
  const result = EnvSchema.safeParse(config);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  return result.data;
}
