import { z } from "zod";

const optionalTrimmed = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().trim().optional(),
);

const optionalUrl = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().url().optional(),
);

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
  /** Versioned keyring for token/session encryption and rotation (Priority C). */
  TOKEN_ENCRYPTION_KEYS: optionalTrimmed,
  TOKEN_ENCRYPTION_ACTIVE_KEY_ID: optionalTrimmed,
  /** Free-space guard applied before a render job is queued (docs/08 §8.15). */
  RENDER_MIN_FREE_GB: z.coerce.number().nonnegative().max(100_000).default(8),
  RENDER_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  /** Root of the licensed audio catalog (assets/audio by default). */
  AUDIO_ASSETS_DIR: z.string().min(1).optional(),

  /** Phase 10: YouTube OAuth (server-side only; never exposed to the web app). */
  GOOGLE_CLIENT_ID: optionalTrimmed,
  GOOGLE_CLIENT_SECRET: optionalTrimmed,
  GOOGLE_REDIRECT_URI: optionalUrl,
  /** Endpoint overrides used by local mock servers in tests; default to Google. */
  GOOGLE_AUTH_URL: optionalUrl,
  GOOGLE_TOKEN_URL: optionalUrl,
  GOOGLE_REVOKE_URL: optionalUrl,
  GOOGLE_YOUTUBE_API_URL: optionalUrl,
  GOOGLE_YOUTUBE_UPLOAD_URL: optionalUrl,
  /** Resumable upload chunk size; must be a multiple of 256 KiB (Google requirement). */
  YOUTUBE_CHUNK_BYTES: z.coerce
    .number()
    .int()
    .min(262_144)
    .max(67_108_864)
    .refine((value) => value % 262_144 === 0, {
      message: "YOUTUBE_CHUNK_BYTES must be a multiple of 256 KiB (262144 bytes)",
    })
    .default(4_194_304),
  YOUTUBE_RETRY_ATTEMPTS: z.coerce.number().int().min(0).max(10).default(3),
  YOUTUBE_RETRY_BASE_MS: z.coerce.number().int().min(0).max(60_000).default(1_000),
  YOUTUBE_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(120_000),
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
