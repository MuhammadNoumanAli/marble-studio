import { mkdir } from "node:fs/promises";
import path from "node:path";
import { ApiClient, type ClaimPayload } from "./api-client.js";
import { RenderCaptureServer, type ServerHealth } from "./capture/server.js";
import { loadEnv, resolveWorkerId } from "./config.js";
import { probeRuntime, RenderJobRunner } from "./job-runner.js";
import { WorkerLogger } from "./logger.js";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function main(): Promise<void> {
  const env = loadEnv();
  const workerId = resolveWorkerId(env);
  const storageRoot = path.resolve(env.STORAGE_ROOT);
  await mkdir(path.join(storageRoot, "renders"), { recursive: true });

  const logger = new WorkerLogger("worker", {
    level: env.LOG_LEVEL,
    filePath: path.join(storageRoot, "renders", "worker.log"),
  });
  logger.info(`Render worker ${workerId} starting`);
  logger.info(`API ${env.WORKER_API_URL}; page ${env.RENDER_PAGE_URL}; storage ${storageRoot}`);

  let runtime: Awaited<ReturnType<typeof probeRuntime>>;
  try {
    runtime = await probeRuntime(env);
  } catch (error) {
    logger.error(`FFmpeg is not usable; the worker cannot start: ${errorText(error)}`);
    process.exitCode = 1;
    return;
  }
  logger.info(`FFmpeg ready: ${runtime.ffmpegVersion}`);
  logger.info(`ffprobe: ${runtime.ffprobePath}`);

  const api = new ApiClient(env.WORKER_API_URL, env.WORKER_API_TOKEN);
  const startedAt = new Date().toISOString();
  let current: Promise<void> | null = null;
  let stopping = false;
  let wake: (() => void) | null = null;

  const server: RenderCaptureServer = new RenderCaptureServer({
    port: env.WORKER_PORT,
    maxFrameBytes: env.RENDER_MAX_FRAME_MB * 1024 * 1024,
    protocolVersion: env.RENDER_PROTOCOL_VERSION,
    health: (): ServerHealth => ({
      workerId,
      busy: server.jobId !== null,
      jobId: server.jobId,
      ffmpeg: runtime.ffmpegVersion,
      ffprobe: runtime.ffprobePath,
      encoder: env.FFMPEG_ENCODER,
      startedAt,
    }),
    log: (line) => logger.info(line),
  });

  const runner = new RenderJobRunner(
    env,
    workerId,
    api,
    server,
    logger,
    runtime.ffmpegPath,
    runtime.ffprobePath,
    runtime.ffmpegVersion,
  );

  try {
    await server.start();
  } catch (error) {
    logger.error(
      `Capture server failed to listen on 127.0.0.1:${env.WORKER_PORT}: ${errorText(error)}`,
    );
    process.exitCode = 1;
    return;
  }
  logger.info(`Health endpoint: http://127.0.0.1:${env.WORKER_PORT}/health`);

  const delay = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        wake = null;
        resolve();
      }, ms);
      wake = () => {
        clearTimeout(timer);
        wake = null;
        resolve();
      };
    });

  let retryMs = env.RENDER_CLAIM_INTERVAL_MS;
  const loop = async (): Promise<void> => {
    while (!stopping) {
      let job: ClaimPayload | null = null;
      try {
        job = await api.claim({
          workerId,
          protocolVersion: env.RENDER_PROTOCOL_VERSION,
        });
        retryMs = env.RENDER_CLAIM_INTERVAL_MS;
      } catch (error) {
        if (stopping) {
          break;
        }
        retryMs = Math.min(30_000, retryMs * 2);
        logger.warn(`Claim failed (${errorText(error)}); retrying in ${retryMs} ms`);
      }
      if (job) {
        logger.info(
          `Claimed job ${job.job.id}: ${job.job.raceName} for ${job.job.projectName} (attempt ${job.job.attempt + 1}/${job.job.maxAttempts})`,
        );
        current = runner.run(job);
        try {
          await current;
        } catch (error) {
          logger.error(`Job ${job.job.id} crashed the runner: ${errorText(error)}`);
        }
        current = null;
      }
      if (!stopping) {
        await delay(retryMs);
      }
    }
  };

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) {
      logger.warn(`Second ${signal} received; exiting immediately`);
      process.exit(1);
    }
    shuttingDown = true;
    stopping = true;
    wake?.();
    logger.info(`${signal} received; cancelling the active job and shutting down`);
    await server
      .stop()
      .catch((error) => logger.warn(`Capture server stop failed: ${errorText(error)}`));
    if (current) {
      await current.catch(() => undefined);
    }
    logger.info("Render worker stopped");
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("unhandledRejection", (reason) => {
    logger.error(`Unhandled rejection: ${errorText(reason)}`);
  });
  process.on("uncaughtException", (error) => {
    logger.error(`Uncaught exception: ${error.stack ?? error.message}`);
    process.exit(1);
  });

  await loop();
  // The loop only returns during shutdown; the signal handler owns the exit.
  await new Promise<void>(() => undefined);
}

void main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exit(1);
});
