import { z } from "zod";

const EnvSchema = z.object({
  WORKER_ID: z.string().trim().min(1).max(120).optional(),
  WORKER_PORT: z.coerce.number().int().min(1).max(65535).default(4100),
  WORKER_API_URL: z.string().url().default("http://127.0.0.1:4000"),
  WORKER_API_TOKEN: z.string().min(16, "WORKER_API_TOKEN is required for the render worker"),
  RENDER_PAGE_URL: z.string().url().default("http://localhost:5173/render.html"),
  STORAGE_ROOT: z.string().min(1),
  AUDIO_ASSETS_DIR: z.string().min(1).optional(),
  FFMPEG_PATH: z.string().default("ffmpeg"),
  FFPROBE_PATH: z.string().default("ffprobe"),
  FFMPEG_ENCODER: z.enum(["auto", "qsv", "mf", "libx264"]).default("auto"),
  RENDER_SEGMENT_SECONDS: z.coerce.number().int().min(2).max(30).default(10),
  RENDER_MAX_FRAME_MB: z.coerce.number().int().min(1).max(64).default(8),
  RENDER_PROTOCOL_VERSION: z.coerce.number().int().min(1).max(100).default(1),
  RENDER_CLAIM_INTERVAL_MS: z.coerce.number().int().min(250).max(30_000).default(2000),
  RENDER_HEARTBEAT_MS: z.coerce.number().int().min(500).max(15_000).default(2000),
  RENDER_MIN_FREE_GB: z.coerce.number().min(0).max(1000).default(8),
  RENDER_DISK_FLOOR_GB: z.coerce.number().min(0).max(1000).default(2),
  RENDER_DISK_CHECK_SECONDS: z.coerce.number().int().min(1).max(600).default(10),
  RENDER_MEMORY_SAMPLE_SECONDS: z.coerce.number().int().min(1).max(300).default(10),
  RENDER_MEMORY_WARN_MB: z.coerce.number().int().min(16).max(65_536).default(512),
  RENDER_MEMORY_ABORT_MB: z.coerce.number().int().min(16).max(65_536).default(1024),
  RENDER_CHROMIUM_WARN_MB: z.coerce.number().int().min(16).max(65_536).default(1500),
  RENDER_CHROMIUM_ABORT_MB: z.coerce.number().int().min(16).max(65_536).default(2048),
  RENDER_FFMPEG_WARN_MB: z.coerce.number().int().min(16).max(65_536).default(400),
  RENDER_FFMPEG_ABORT_MB: z.coerce.number().int().min(16).max(65_536).default(700),
  RENDER_SYSTEM_WARN_MB: z.coerce.number().int().min(16).max(262_144).default(2048),
  RENDER_SYSTEM_MIN_FREE_MB: z.coerce.number().int().min(16).max(262_144).default(1536),
  RENDER_ALLOWED_HOSTS: z.string().default(""),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export type WorkerEnv = z.output<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): WorkerEnv {
  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid render worker environment:\n${details}`);
  }
  return result.data;
}

export function resolveWorkerId(env: WorkerEnv): string {
  return env.WORKER_ID ?? `worker-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
}
