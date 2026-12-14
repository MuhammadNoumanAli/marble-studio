import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  RENDER_PRESETS,
  expectedRenderFrames,
  type RenderExport,
} from "@marble-studio/shared-types";
import type { ApiClient } from "./api-client.js";
import { ApiError, type ClaimPayload } from "./api-client.js";
import { JobLogger, type LogSink } from "./logger.js";
import type { WorkerEnv } from "./config.js";
import {
  MediaError,
  concatAnnexBToMp4,
  concatTsToMp4,
  probeFfmpegVersion,
  resolveFfprobe,
  selectEncoder,
  validateExport,
  type EncoderName,
  type EncoderSelection,
  type ExportValidation,
} from "./media/ffmpeg.js";
import { TraceFileError, verifyTraceFiles } from "./trace/bundle.js";
import { scanSegments, type CaptureCodec } from "./capture/sinks.js";
import type { RenderCaptureServer } from "./capture/server.js";
import {
  CaptureCancelledError,
  type CaptureJobDescriptor,
  type CaptureSession,
} from "./capture/server.js";
import { launchRenderBrowser, type RenderBrowser } from "./browser/session.js";
import { MemoryMonitor, type MemorySample } from "./monitor/memory.js";
import type { SegmentRecord, VerifiedTrace } from "./types.js";

export interface JobManifest {
  jobId: string;
  runId: string;
  raceName: string;
  projectName: string;
  preset: string;
  width: number;
  height: number;
  fps: number;
  expectedFrames: number;
  trace: {
    checksum: string;
    bytes: number;
    snapshotCount: number;
    snapshotIntervalTicks: number;
    durationTicks: number;
    marbleCount: number;
    simulationVersion: string;
    eventCount: number;
  };
  ffmpegVersion: string;
  encoder: { name: string; verification: string };
  hardware: string;
  startedAt: string;
  warnings: string[];
  segments: Array<Omit<SegmentRecord, "path"> & { file: string }>;
  memorySamples: MemorySample[];
  export?: {
    relativePath: string;
    bytes: number;
    checksum: string;
    durationSec: number;
    width: number;
    height: number;
    fps: number;
    profile: string;
    pixFmt: string;
  };
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "race";
}

function errorCode(error: unknown): string {
  if (error instanceof MediaError || error instanceof TraceFileError) {
    return error.code;
  }
  if (error instanceof ApiError) {
    return `API_${error.status}`;
  }
  return "RENDER_FAILED";
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 3900);
}

function encoderPreference(value: WorkerEnv["FFMPEG_ENCODER"]): "auto" | EncoderName {
  if (value === "qsv") {
    return "h264_qsv";
  }
  if (value === "mf") {
    return "h264_mf";
  }
  return value;
}

export class RenderJobRunner {
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private heartbeatBusy = false;
  private heartbeatFailures = 0;
  private stage = "CLAIMED";
  private progressValue = 0;
  private captureFrames = 0;
  private cancelRequested = false;
  private lostOwnership: string | null = null;
  private resourceAbort = false;
  private session: CaptureSession | null = null;
  private browser: RenderBrowser | null = null;
  private memoryTimer: NodeJS.Timeout | null = null;
  private memoryBusy = false;
  private readonly memorySamples: MemorySample[] = [];
  private readonly warnings: string[] = [];
  private jobLogger: JobLogger | null = null;

  constructor(
    private readonly env: WorkerEnv,
    private readonly workerId: string,
    private readonly api: ApiClient,
    private readonly server: RenderCaptureServer,
    private readonly baseLogger: LogSink,
    private readonly ffmpegPath: string,
    private readonly ffprobePath: string,
    private readonly ffmpegVersion: string,
  ) {}

  async run(job: ClaimPayload): Promise<void> {
    // A worker process reuses this runner for every job it claims, so all
    // per-job state must be reset before the new job starts.
    this.stage = "CLAIMED";
    this.progressValue = 0;
    this.captureFrames = 0;
    this.cancelRequested = false;
    this.lostOwnership = null;
    this.resourceAbort = false;
    this.heartbeatFailures = 0;
    this.session = null;
    this.browser = null;
    this.memorySamples.length = 0;
    this.warnings.length = 0;

    const startedAt = new Date().toISOString();
    const rendersRoot = path.resolve(this.env.STORAGE_ROOT, "renders");
    const jobDir = path.join(rendersRoot, job.job.id);
    const segmentsDir = path.join(jobDir, "segments");
    const logger = await JobLogger.create(
      this.api,
      job.job.id,
      this.workerId,
      rendersRoot,
      this.baseLogger,
    );
    this.jobLogger = logger;
    logger.info(
      `Job ${job.job.id}: ${job.job.raceName} (${job.job.width}x${job.job.height}@${job.job.fps}, ${job.job.preset})`,
    );

    let trace: VerifiedTrace | null = null;
    let encoder: EncoderSelection | null = null;
    let exit: "COMPLETED" | "CANCELLED" | "FAILED" = "FAILED";

    this.startHeartbeat(job.job.id);
    try {
      await mkdir(segmentsDir, { recursive: true });
      this.setStage("VERIFY", 0);
      await this.report(job.job.id, "PREPARING", "VERIFY", 0);

      trace = await this.verifyTrace(job, logger);
      logger.info(
        `Trace verified: ${trace.snapshotCount} snapshots, ${trace.marbleCount} marbles, ${trace.durationTicks} ticks, ${trace.combinedChecksum.slice(0, 12)}…`,
      );
      const plannedFrames = expectedRenderFrames(
        trace.snapshotCount,
        trace.snapshotIntervalTicks,
        job.job.fps,
      );
      if (plannedFrames !== job.job.expectedFrames) {
        throw new MediaError(
          "FRAME_PLAN_MISMATCH",
          `The trace plans ${plannedFrames} frames but the job expects ${job.job.expectedFrames}`,
        );
      }
      await this.assertRangeAccess(job, trace, logger);
      this.throwIfStopped();

      this.setStage("ENCODER", 0);
      await this.report(job.job.id, "PREPARING", "ENCODER", 0);
      encoder = await selectEncoder({
        ffmpegPath: this.ffmpegPath,
        ffprobePath: this.ffprobePath,
        preference: encoderPreference(this.env.FFMPEG_ENCODER),
        workingDir: jobDir,
        width: job.job.width,
        height: job.job.height,
        fps: job.job.fps,
        log: (line) => logger.info(line),
      });
      this.throwIfStopped();

      const segmentSeconds = this.env.RENDER_SEGMENT_SECONDS;
      const segmentFrames = job.job.fps * segmentSeconds;
      const scan = await scanSegments(segmentsDir, {
        expectedFrames: job.job.expectedFrames,
        segmentFrames,
        log: (line) => logger.info(line),
      });
      if (scan.nextFrame > 0) {
        logger.info(
          `Resuming at frame ${scan.nextFrame} from ${scan.records.length} completed segments`,
        );
      }

      let muxRecords = scan.records;
      let codec: CaptureCodec | null = scan.codec;

      if (scan.nextFrame < job.job.expectedFrames) {
        const capture = await this.capture(
          job,
          trace,
          encoder,
          scan,
          segmentSeconds,
          segmentFrames,
          jobDir,
          segmentsDir,
          logger,
        );
        muxRecords = capture.records;
        codec = capture.codec;
        if (this.cancelRequested) {
          throw new CaptureCancelledError("Cancelled after capture");
        }
      } else {
        logger.info("All segments were already recorded; skipping capture");
      }

      const totalFrames = muxRecords.reduce((sum, record) => sum + record.frameCount, 0);
      if (totalFrames !== job.job.expectedFrames) {
        throw new MediaError(
          "FRAME_COUNT",
          `Segments contain ${totalFrames} frames; the job expects ${job.job.expectedFrames}`,
        );
      }
      if (!codec && muxRecords.length > 0) {
        codec = muxRecords[0]!.path.endsWith(".ts") ? "jpeg" : "h264";
      }
      if (!codec) {
        throw new MediaError("FRAME_COUNT", "No captured segments are available to mux");
      }

      this.throwIfStopped();
      this.setStage("MUX", 0);
      await this.report(job.job.id, "MUXING", "MUX", 0);

      const exportDir = path.join(this.storageRoot(), "exports", slugify(job.job.raceName));
      await mkdir(exportDir, { recursive: true });
      const absoluteOutput = path.join(exportDir, `${job.job.id}.mp4`);
      const relativeOutput = `exports/${slugify(job.job.raceName)}/${job.job.id}.mp4`;
      if (codec === "jpeg") {
        await concatTsToMp4({
          ffmpegPath: this.ffmpegPath,
          segments: muxRecords.map((record) => record.path),
          listFile: path.join(jobDir, "segments.txt"),
          output: absoluteOutput,
          log: (line) => logger.info(line),
        });
      } else {
        await concatAnnexBToMp4({
          ffmpegPath: this.ffmpegPath,
          segments: muxRecords.map((record) => record.path),
          combinedFile: path.join(jobDir, "combined.h264"),
          output: absoluteOutput,
          fps: job.job.fps,
          log: (line) => logger.info(line),
        });
      }

      this.throwIfStopped();
      this.setStage("VALIDATE", 0);
      await this.report(job.job.id, "MUXING", "VALIDATE", 0.98);
      const validation = await validateExport({
        ffprobePath: this.ffprobePath,
        ffmpegPath: this.ffmpegPath,
        file: absoluteOutput,
        expectedFrames: job.job.expectedFrames,
        width: job.job.width,
        height: job.job.height,
        fps: job.job.fps,
      });
      logger.info(
        `Export validated: ${validation.width}x${validation.height} ${validation.fps} fps, ${validation.durationSec.toFixed(3)} s, ${validation.bytes} bytes, ${validation.profile}/${validation.pixFmt}`,
      );
      this.throwIfStopped();

      const manifest = this.buildManifest(
        job,
        trace,
        encoder,
        startedAt,
        muxRecords,
        validation,
        relativeOutput,
      );
      await this.writeManifest(jobDir, manifest);

      const output: RenderExport = {
        relativePath: relativeOutput,
        bytes: validation.bytes,
        checksum: validation.sha256,
        durationSec: validation.durationSec,
        width: validation.width,
        height: validation.height,
        fps: validation.fps,
        format: "mp4",
      };
      this.progressValue = 1;
      await this.report(job.job.id, "COMPLETED", "COMPLETED", 1, { output });
      exit = "COMPLETED";
      logger.info(`Render job ${job.job.id} completed`);
    } catch (error) {
      if (this.resourceAbort) {
        logger.error(`Render aborted by the memory monitor: ${errorMessage(error)}`);
        await this.failJob(job.job.id, "RESOURCE_MEMORY", errorMessage(error)).catch(
          () => undefined,
        );
        exit = "FAILED";
      } else if (error instanceof CaptureCancelledError || this.cancelRequested) {
        logger.warn(`Render cancelled: ${errorMessage(error)}`);
        await this.report(job.job.id, "CANCELLED", "CANCELLED", 0).catch(() => undefined);
        exit = "CANCELLED";
      } else {
        const code = errorCode(error);
        logger.error(`Render failed [${code}]: ${errorMessage(error)}`);
        logger.error(
          `Stack: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
        );
        await this.report(job.job.id, "FAILED", code, this.progressValue, {
          errorMessage: `${code}: ${errorMessage(error)}`,
        }).catch(() => undefined);
        exit = "FAILED";
      }
    } finally {
      this.stopHeartbeat();
      this.stopMemoryMonitor();
      const leftoverBrowser = this.browser as RenderBrowser | null;
      await leftoverBrowser?.close().catch(() => undefined);
      this.browser = null;
      this.server.releaseSession();
      if (exit === "COMPLETED") {
        await this.cleanupTemporary(jobDir, true, logger);
      } else {
        await this.cleanupTemporary(jobDir, false, logger);
      }
      logger.info(`Job ${job.job.id} finished with ${exit}`);
      await logger.stop();
      this.jobLogger = null;
    }
  }

  private async verifyTrace(job: ClaimPayload, logger: JobLogger): Promise<VerifiedTrace> {
    const mstPath = this.resolveStorage(job.run.tracePath);
    const eventsPath = this.resolveStorage(job.run.eventsPath);
    const trace = await verifyTraceFiles({
      mstPath,
      eventsPath,
      expectedChecksum: job.run.traceChecksum,
      expectedTraceBytes: job.run.traceBytes,
      expectedRunId: job.run.traceRunId,
      expectedParticipantCount: job.participants.length,
    });
    if (trace.durationTicks !== job.run.durationTicks) {
      throw new TraceFileError(
        "TRACE_LENGTH_MISMATCH",
        `Trace covers ${trace.durationTicks} ticks but the run records ${job.run.durationTicks}`,
      );
    }
    logger.info(`Trace files verified in constant memory from ${path.basename(mstPath)}`);
    return trace;
  }

  private async assertRangeAccess(
    job: ClaimPayload,
    trace: VerifiedTrace,
    logger: JobLogger,
  ): Promise<void> {
    const url = new URL(job.run.traceUrl, `${this.env.WORKER_API_URL.replace(/\/+$/, "")}/`);
    url.searchParams.set("token", job.job.pageToken);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { range: "bytes=0-0" },
        signal: controller.signal,
      });
    } catch (error) {
      throw new MediaError(
        "TRACE_RANGE_UNSUPPORTED",
        `The trace endpoint could not be reached for a range request: ${errorMessage(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
    await response.arrayBuffer().catch(() => undefined);
    if (response.status !== 206) {
      throw new MediaError(
        "TRACE_RANGE_UNSUPPORTED",
        `The trace endpoint returned ${response.status} for a range request; HTTP Range is required for windowed reads`,
      );
    }
    const contentRange = response.headers.get("content-range") ?? "";
    const expectedRange = `bytes 0-0/${trace.mstBytes}`;
    if (contentRange !== expectedRange) {
      throw new MediaError(
        "TRACE_RANGE_UNSUPPORTED",
        `The trace Content-Range is "${contentRange}"; expected "${expectedRange}"`,
      );
    }
    const acceptRanges = response.headers.get("accept-ranges") ?? "";
    if (!acceptRanges.toLowerCase().includes("bytes")) {
      throw new MediaError(
        "TRACE_RANGE_UNSUPPORTED",
        "The trace endpoint omits Accept-Ranges: bytes",
      );
    }
    const checksumHeader = response.headers.get("x-trace-checksum");
    if (checksumHeader && checksumHeader !== job.run.traceChecksum) {
      throw new TraceFileError("TRACE_CORRUPT", "The trace endpoint reported a different checksum");
    }
    const etag = response.headers.get("etag");
    if (etag && etag !== `"${job.run.traceChecksum}"`) {
      throw new TraceFileError("TRACE_CORRUPT", "The trace ETag does not match the run checksum");
    }
    logger.info(`Trace HTTP Range verified: ${contentRange}`);
  }

  private async capture(
    job: ClaimPayload,
    trace: VerifiedTrace,
    encoder: EncoderSelection,
    scan: Awaited<ReturnType<typeof scanSegments>>,
    segmentSeconds: number,
    segmentFrames: number,
    jobDir: string,
    segmentsDir: string,
    logger: JobLogger,
  ): Promise<{ records: SegmentRecord[]; codec: CaptureCodec }> {
    const descriptor: CaptureJobDescriptor = {
      jobId: job.job.id,
      // The render page validates the trace metadata's content-derived id.
      runId: job.run.traceRunId,
      raceName: job.job.raceName,
      projectName: job.job.projectName,
      width: job.job.width,
      height: job.job.height,
      fps: job.job.fps,
      expectedFrames: job.job.expectedFrames,
      bitrate:
        RENDER_PRESETS[job.job.preset as keyof typeof RENDER_PRESETS]?.videoBitrate ?? 8_000_000,
      segmentFrames,
      segmentSeconds,
      apiOrigin: this.env.WORKER_API_URL,
      tracePath: job.run.tracePath,
      eventsPath: job.run.eventsPath,
      traceUrl: job.run.traceUrl,
      eventsUrl: job.run.eventsUrl,
      pageToken: job.job.pageToken,
      traceChecksum: job.run.traceChecksum,
      traceBytes: job.run.traceBytes,
      snapshotCount: trace.snapshotCount,
      snapshotIntervalTicks: trace.snapshotIntervalTicks,
      startFrame: scan.nextFrame,
      preferredCodec: scan.codec ?? "auto",
      track: job.track,
      participants: job.participants,
      camera: job.camera,
      result: job.result,
    };

    const attemptBudgetMs = Math.max(
      300_000,
      Math.round(job.job.durationSec * 1000 * 12) + 180_000,
    );

    for (let attempt = 0; attempt < 2; attempt += 1) {
      this.throwIfStopped();
      this.setStage("LAUNCH", 0);
      await this.report(job.job.id, "PREPARING", "LAUNCH", 0);

      const session = this.server.prepareSession({
        descriptor,
        segmentsDir,
        ffmpegPath: this.ffmpegPath,
        ffprobePath: this.ffprobePath,
        encoder,
        scan,
        protocolVersion: this.env.RENDER_PROTOCOL_VERSION,
        maxFrameBytes: this.env.RENDER_MAX_FRAME_MB * 1024 * 1024,
        log: (line) => logger.info(line),
        onProgress: (frames) => {
          this.captureFrames = frames;
          this.progressValue = Math.min(0.97, frames / Math.max(1, job.job.expectedFrames));
        },
        onSegment: (record) => {
          logger.info(
            `Segment ${record.index} accepted (${record.frameCount} frames, ${record.bytes} bytes)`,
          );
        },
      });
      this.session = session;

      const pageUrl = new URL(this.env.RENDER_PAGE_URL);
      pageUrl.searchParams.set("jobId", job.job.id);
      pageUrl.searchParams.set("token", job.job.pageToken);
      pageUrl.searchParams.set("ws", this.renderSocketUrl());
      pageUrl.searchParams.set("protocolVersion", String(this.env.RENDER_PROTOCOL_VERSION));

      this.browser = await launchRenderBrowser({
        width: job.job.width,
        height: job.job.height,
        profileDir: path.join(jobDir, "chromium-profile"),
        pageUrl: pageUrl.toString(),
        log: (line) => logger.info(line),
        onCrash: (message) => {
          this.session?.cancel(message);
        },
      });
      this.startMemoryMonitor(job.job.id, logger);
      logger.info(
        `Chromium ready (pid ${this.browser.pid ?? "?"}); resumed at frame ${scan.nextFrame}`,
      );

      try {
        const ready = session.waitForReady(90_000);
        const earlyDone = session.waitForDone(attemptBudgetMs).then(() => {
          throw new MediaError("PAGE_DONE_EARLY", "The page finished before reporting ready");
        });
        await Promise.race([ready, earlyDone]);
        if (this.cancelRequested) {
          throw new CaptureCancelledError("Cancelled before capture started");
        }
        this.setStage("CAPTURE", 0);
        await this.report(job.job.id, "RENDERING", "CAPTURE", 0);
        logger.info("Capture started");
        await session.waitForDone(attemptBudgetMs);
        const sink = session.currentSink;
        const records = sink?.records ?? scan.records;
        const codec = sink?.codec ?? scan.codec;
        if (!codec) {
          throw new MediaError("FRAME_COUNT", "Capture finished without a codec");
        }
        if (
          records.reduce((sum, record) => sum + record.frameCount, 0) !== job.job.expectedFrames
        ) {
          throw new MediaError("FRAME_COUNT", "Captured segments do not cover every frame");
        }
        return { records, codec };
      } catch (error) {
        const code = errorCode(error);
        if (code === "CODEC_MISMATCH" && attempt === 0 && scan.records.length > 0) {
          logger.warn("Resumed segments use a different codec; restarting the job from frame 0");
          await rm(segmentsDir, { recursive: true, force: true });
          await mkdir(segmentsDir, { recursive: true });
          scan = await scanSegments(segmentsDir, {
            expectedFrames: job.job.expectedFrames,
            segmentFrames,
            log: (line) => logger.info(line),
          });
          descriptor.startFrame = 0;
          descriptor.preferredCodec = "auto";
          await this.browser?.close().catch(() => undefined);
          this.browser = null;
          this.stopMemoryMonitor();
          this.server.releaseSession();
          this.session = null;
          continue;
        }
        throw error;
      } finally {
        this.stopMemoryMonitor();
        await this.browser?.close().catch(() => undefined);
        this.browser = null;
        await this.session?.waitForClose(5000);
        this.server.releaseSession();
        this.session = null;
      }
    }
    throw new MediaError("CODEC_MISMATCH", "The render could not agree on a capture codec");
  }

  private renderSocketUrl(): string {
    return `ws://127.0.0.1:${this.env.WORKER_PORT}/render`;
  }

  private startMemoryMonitor(jobId: string, logger: JobLogger): void {
    this.stopMemoryMonitor();
    const monitor = new MemoryMonitor({
      getPids: () => ({
        chromium: this.browser?.pid ?? null,
        ffmpeg: this.session?.currentSink?.activeProcessPid() ?? null,
      }),
      getJsHeapBytes: async () => (this.browser ? this.browser.jsHeapBytes() : null),
      log: (line) => logger.info(line),
    });
    this.memoryTimer = setInterval(() => {
      if (this.memoryBusy) {
        return;
      }
      this.memoryBusy = true;
      void monitor
        .sample()
        .then(({ sample, abort }) => {
          this.memorySamples.push(sample);
          if (this.memorySamples.length > 120) {
            this.memorySamples.shift();
          }
          if (abort && !this.resourceAbort) {
            this.resourceAbort = true;
            logger.error(`Memory abort for job ${jobId}`);
            this.session?.cancel("RESOURCE_MEMORY: memory limits exceeded");
          }
        })
        .catch((error: unknown) => {
          logger.warn(`Memory sampling failed: ${errorMessage(error)}`);
        })
        .finally(() => {
          this.memoryBusy = false;
        });
    }, 10_000);
    this.memoryTimer.unref();
  }

  private stopMemoryMonitor(): void {
    if (this.memoryTimer) {
      clearInterval(this.memoryTimer);
      this.memoryTimer = null;
    }
  }

  private startHeartbeat(jobId: string): void {
    this.stopHeartbeat();
    const tick = async (): Promise<void> => {
      if (this.heartbeatBusy) {
        return;
      }
      this.heartbeatBusy = true;
      try {
        const result = await this.api.heartbeat(jobId, {
          workerId: this.workerId,
          stage: this.stage,
          progress: Math.min(1, Math.max(0, this.progressValue)),
        });
        this.heartbeatFailures = 0;
        if (result.cancelRequested) {
          this.cancelRequested = true;
          this.session?.cancel("Cancellation requested by the API");
        }
      } catch (error) {
        if (error instanceof ApiError && (error.status === 404 || error.status === 409)) {
          this.lostOwnership = error.message;
          this.session?.cancel(`Worker lost ownership: ${error.message}`);
        } else {
          this.heartbeatFailures += 1;
          if (this.heartbeatFailures === 1) {
            this.jobLogger?.warn(`Heartbeat failed: ${errorMessage(error)}`);
          }
          if (this.heartbeatFailures >= 3) {
            this.session?.cancel("WORKER_API_UNREACHABLE");
          }
        }
      } finally {
        this.heartbeatBusy = false;
      }
    };
    this.heartbeatTimer = setInterval(() => void tick(), this.env.RENDER_HEARTBEAT_MS);
    this.heartbeatTimer.unref();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private setStage(stage: string, progress: number): void {
    this.stage = stage;
    this.progressValue = progress;
  }

  private throwIfStopped(): void {
    if (this.cancelRequested) {
      throw new CaptureCancelledError("Cancellation requested");
    }
    if (this.lostOwnership) {
      throw new MediaError("WORKER_LOST_JOB", this.lostOwnership);
    }
    if (this.resourceAbort) {
      throw new MediaError("RESOURCE_MEMORY", "Memory limits were exceeded");
    }
  }

  private async report(
    jobId: string,
    status: "PREPARING" | "RENDERING" | "MUXING" | "COMPLETED" | "CANCELLED" | "FAILED",
    stage: string,
    progress: number,
    extra: { errorMessage?: string; output?: RenderExport } = {},
  ): Promise<void> {
    try {
      await this.api.status(jobId, {
        workerId: this.workerId,
        status,
        stage,
        progress,
        ...(extra.errorMessage ? { errorMessage: extra.errorMessage } : {}),
        ...(extra.output ? { output: extra.output } : {}),
      });
    } catch (error) {
      this.jobLogger?.warn(`Status ${status}/${stage} was not recorded: ${errorMessage(error)}`);
      if (error instanceof ApiError && (error.status === 404 || error.status === 409)) {
        this.lostOwnership = error.message;
      }
    }
  }

  private async failJob(jobId: string, code: string, message: string): Promise<void> {
    await this.report(jobId, "FAILED", code, this.progressValue, {
      errorMessage: `${code}: ${message}`,
    });
  }

  private buildManifest(
    job: ClaimPayload,
    trace: VerifiedTrace,
    encoder: EncoderSelection | null,
    startedAt: string,
    records: SegmentRecord[],
    validation: ExportValidation,
    relativeOutput: string,
  ): JobManifest {
    return {
      jobId: job.job.id,
      runId: job.run.id,
      raceName: job.job.raceName,
      projectName: job.job.projectName,
      preset: job.job.preset,
      width: job.job.width,
      height: job.job.height,
      fps: job.job.fps,
      expectedFrames: job.job.expectedFrames,
      trace: {
        checksum: trace.combinedChecksum,
        bytes: trace.totalBytes,
        snapshotCount: trace.snapshotCount,
        snapshotIntervalTicks: trace.snapshotIntervalTicks,
        durationTicks: trace.durationTicks,
        marbleCount: trace.marbleCount,
        simulationVersion: trace.simulationVersion,
        eventCount: trace.eventCount,
      },
      ffmpegVersion: this.ffmpegVersion,
      encoder: encoder
        ? { name: encoder.name, verification: encoder.verification }
        : { name: "ffmpeg", verification: "not recorded" },
      hardware: process.platform === "win32" ? "windows" : process.platform,
      startedAt,
      warnings: [...this.warnings],
      segments: records.map((record) => ({
        index: record.index,
        firstFrame: record.firstFrame,
        frameCount: record.frameCount,
        bytes: record.bytes,
        sha256: record.sha256,
        codecConfigHash: record.codecConfigHash,
        firstPtsUs: record.firstPtsUs,
        file: path.basename(record.path),
      })),
      memorySamples: [...this.memorySamples],
      export: {
        relativePath: relativeOutput,
        bytes: validation.bytes,
        checksum: validation.sha256,
        durationSec: validation.durationSec,
        width: validation.width,
        height: validation.height,
        fps: validation.fps,
        profile: validation.profile,
        pixFmt: validation.pixFmt,
      },
    };
  }

  private async writeManifest(jobDir: string, manifest: JobManifest): Promise<void> {
    await writeFile(
      path.join(jobDir, "job.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );
  }

  private async cleanupTemporary(
    jobDir: string,
    completed: boolean,
    logger: JobLogger,
  ): Promise<void> {
    await rm(path.join(jobDir, "chromium-profile"), { recursive: true, force: true }).catch(
      () => undefined,
    );
    if (completed) {
      // The manifest and job log are the retained record; captured segments are
      // temporary once the export is validated.
      await rm(path.join(jobDir, "segments"), { recursive: true, force: true }).catch(
        () => undefined,
      );
      await rm(path.join(jobDir, "segments.txt"), { force: true }).catch(() => undefined);
      await rm(path.join(jobDir, "combined.h264"), { force: true }).catch(() => undefined);
      logger.info("Temporary capture files removed");
      return;
    }
    await rm(path.join(jobDir, "segments"), { recursive: true, force: true }).catch(
      () => undefined,
    );
    await rm(path.join(jobDir, "segments.txt"), { force: true }).catch(() => undefined);
    await rm(path.join(jobDir, "combined.h264"), { force: true }).catch(() => undefined);
    for (const name of ["h264_qsv", "h264_mf", "libx264"]) {
      await rm(path.join(jobDir, `probe-${name}.mp4`), { force: true }).catch(() => undefined);
    }
  }

  private storageRoot(): string {
    return path.resolve(this.env.STORAGE_ROOT);
  }

  private resolveStorage(relative: string): string {
    const root = this.storageRoot();
    const target = path.resolve(root, ...relative.split("/"));
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new MediaError("PATH_ESCAPE", `Storage path ${relative} escapes the storage root`);
    }
    return target;
  }
}

export async function probeRuntime(
  env: WorkerEnv,
): Promise<{ ffmpegPath: string; ffprobePath: string; ffmpegVersion: string }> {
  const ffprobePath = await resolveFfprobe(env.FFPROBE_PATH);
  const ffmpegVersion = await probeFfmpegVersion(env.FFMPEG_PATH);
  return { ffmpegPath: env.FFMPEG_PATH, ffprobePath, ffmpegVersion };
}
