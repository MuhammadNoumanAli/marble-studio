import { mkdir, readdir, readFile, rm, stat, writeFile, access } from "node:fs/promises";
import path from "node:path";
import {
  RENDER_PRESETS,
  expectedRenderFrames,
  normalizeRenderJobOptions,
  renderJobHasAudio,
  type RenderExport,
  type RenderJobOptions,
} from "@marble-studio/shared-types";
import {
  AudioPlanError,
  assetFileMap,
  buildAudioTimeline,
  buildMixGraph,
  parseAudioManifest,
  summarizeTimeline,
  type AudioTimeline,
  type MixGraph,
  type MixSummary,
} from "@marble-studio/audio-engine";
import { parseEvents } from "@marble-studio/simulation-core";
import type { ApiClient } from "./api-client.js";
import { ApiError, type ClaimPayload } from "./api-client.js";
import { JobLogger, type LogSink } from "./logger.js";
import type { WorkerEnv } from "./config.js";
import {
  MediaError,
  audioBitrateForPreset,
  concatAnnexBToMp4,
  concatTsToMp4,
  mixAudioToWav,
  probeFfmpegVersion,
  resolveFfprobe,
  selectEncoder,
  validateExport,
  type AudioMixResult,
  type EncoderName,
  type EncoderSelection,
  type ExportAudioValidation,
  type ExportValidation,
} from "./media/ffmpeg.js";
import { assertDiskFloor, assertPreflightDisk, readDiskSpace } from "./disk.js";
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

export interface JobAudioManifest {
  enabled: boolean;
  sampleRate: number;
  durationSec: number;
  musicTracks: string[];
  cueCount: number;
  duckCount: number;
  assets: string[];
  bitrate: string;
  mix: { bytes: number; sha256: string; durationSec: number } | null;
}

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
  options: RenderJobOptions;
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
  encoder: {
    name: string;
    verification: string;
    encodeFps: number | null;
    testFrames: number | null;
    testMs: number | null;
    testedAt: string | null;
  };
  hardware: string;
  startedAt: string;
  warnings: string[];
  segments: Array<Omit<SegmentRecord, "path"> & { file: string }>;
  memorySamples: MemorySample[];
  capture: { frames: number; seconds: number; fps: number } | null;
  audio: JobAudioManifest;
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
    streamCount: number;
    audio: ExportAudioValidation | null;
  };
}

interface PreparedAudio {
  timeline: AudioTimeline;
  graph: MixGraph;
  summary: MixSummary;
  assets: string[];
}

/** Default outro card length when no audio outro bed is available. */
const DEFAULT_OUTRO_DURATION_TICKS = 6 * 60;

/**
 * Mirrors the render overlay's outro window: reuse the audio outro bed start
 * when one exists so the card and the outro music change together, otherwise
 * apply the same formula with the catalog's default 6-second outro length.
 */
function outroStartTickForJob(
  job: ClaimPayload,
  trace: VerifiedTrace,
  audioPlan: PreparedAudio | null,
): number {
  const bed = audioPlan?.timeline.music.find((entry) => entry.slot === "outro");
  if (bed) {
    return bed.startTick;
  }
  const result = (job.result ?? {}) as { countdownTicks?: unknown; raceStartTick?: unknown };
  const asTick = (value: unknown, fallback: number): number => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : fallback;
  };
  const countdownTicks = asTick(result.countdownTicks, 0);
  const raceStartTick = asTick(result.raceStartTick, countdownTicks);
  const total = Math.max(1, Math.round(trace.durationTicks));
  const raceStart = Math.max(0, Math.min(total, raceStartTick));
  const raceSpan = Math.max(0, total - raceStart);
  const outroLength = Math.min(
    DEFAULT_OUTRO_DURATION_TICKS,
    raceSpan,
    Math.round(Math.max(2, Math.min(8, raceSpan / 60 / 4)) * 60),
  );
  return Math.max(raceStart, total - outroLength);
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
  if (
    error instanceof MediaError ||
    error instanceof TraceFileError ||
    error instanceof AudioPlanError
  ) {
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
  private diskTimer: NodeJS.Timeout | null = null;
  private diskBusy = false;
  private diskStopRequested = false;
  private captureStats: { frames: number; seconds: number; fps: number } | null = null;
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
    this.diskStopRequested = false;
    this.captureStats = null;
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
    const jobOptions = normalizeRenderJobOptions(job.job.options);
    logger.info(
      `Options: audio=${renderJobHasAudio(jobOptions) ? `music:${jobOptions.audio.music}/sfx:${jobOptions.audio.sfx}` : "muted"}, overlays=${
        Object.entries(jobOptions.overlays)
          .filter(([, enabled]) => enabled)
          .map(([name]) => name)
          .join("+") || "none"
      }`,
    );

    let trace: VerifiedTrace | null = null;
    let encoder: EncoderSelection | null = null;
    let audioPlan: PreparedAudio | null = null;
    let audioMix: AudioMixResult | null = null;
    let exportFile: string | null = null;
    let exit: "COMPLETED" | "CANCELLED" | "FAILED" = "FAILED";

    this.startHeartbeat(job.job.id);
    try {
      await mkdir(segmentsDir, { recursive: true });
      this.setStage("VERIFY", 0);
      await this.report(job.job.id, "PREPARING", "VERIFY", 0);

      await assertPreflightDisk(this.storageRoot(), {
        minFreeGb: this.env.RENDER_MIN_FREE_GB,
        preset: job.job.preset,
        durationSec: job.job.expectedFrames / job.job.fps,
        audioEnabled: renderJobHasAudio(jobOptions),
      });
      logger.info(
        `Disk pre-flight passed (≥ ${this.env.RENDER_MIN_FREE_GB} GB free or 1.5× estimated peak)`,
      );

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
      audioPlan = await this.prepareAudio(job, jobOptions, trace, logger);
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
      logger.info(
        `Encoder ${encoder.name}: measured encode speed ${encoder.encodeFps} fps (${encoder.testFrames} test frames in ${encoder.testMs} ms)`,
      );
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
          jobOptions,
          audioPlan,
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
      await assertDiskFloor(this.storageRoot(), this.env.RENDER_DISK_FLOOR_GB);
      this.setStage("MUX", 0);
      await this.report(job.job.id, "MUXING", "MUX", 0);

      if (audioPlan) {
        logger.info(
          `Mixing audio timeline to ${path.basename(path.join(jobDir, "audio.wav"))} (${audioPlan.summary.cueCount} cue(s), ${audioPlan.summary.musicTracks.length} bed(s))`,
        );
        const mixStartedAt = Date.now();
        audioMix = await mixAudioToWav({
          ffmpegPath: this.ffmpegPath,
          ffprobePath: this.ffprobePath,
          graph: audioPlan.graph,
          output: path.join(jobDir, "audio.wav"),
          timeoutMs: Math.max(180_000, Math.round(audioPlan.timeline.durationSec * 2000) + 60_000),
        });
        logger.info(
          `Audio mix written: ${audioMix.bytes} bytes, ${audioMix.durationSec.toFixed(3)} s, ${audioMix.sampleRate} Hz ${audioMix.channels} ch ${audioMix.codec}, sha256 ${audioMix.sha256.slice(0, 12)}… in ${Date.now() - mixStartedAt} ms`,
        );
        this.throwIfStopped();
        await assertDiskFloor(this.storageRoot(), this.env.RENDER_DISK_FLOOR_GB);
      } else {
        logger.info("No audio mix requested; muxing a single video stream");
      }

      const muxAudio = audioMix
        ? { file: audioMix.file, bitrate: audioBitrateForPreset(job.job.preset) }
        : null;
      const exportDir = path.join(this.storageRoot(), "exports", slugify(job.job.raceName));
      await mkdir(exportDir, { recursive: true });
      const absoluteOutput = path.join(exportDir, `${job.job.id}.mp4`);
      const relativeOutput = `exports/${slugify(job.job.raceName)}/${job.job.id}.mp4`;
      exportFile = absoluteOutput;
      if (codec === "jpeg") {
        await concatTsToMp4({
          ffmpegPath: this.ffmpegPath,
          segments: muxRecords.map((record) => record.path),
          listFile: path.join(jobDir, "segments.txt"),
          output: absoluteOutput,
          audio: muxAudio,
          log: (line) => logger.info(line),
        });
      } else {
        await concatAnnexBToMp4({
          ffmpegPath: this.ffmpegPath,
          segments: muxRecords.map((record) => record.path),
          combinedFile: path.join(jobDir, "combined.h264"),
          output: absoluteOutput,
          fps: job.job.fps,
          audio: muxAudio,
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
        expectAudio: Boolean(audioMix),
      });
      logger.info(
        `Export validated: ${validation.width}x${validation.height} ${validation.fps} fps, ${validation.durationSec.toFixed(3)} s, ${validation.bytes} bytes, ${validation.profile}/${validation.pixFmt}, ${validation.streamCount} stream(s)${validation.audio ? `, audio ${validation.audio.codec}-${validation.audio.profile} ${validation.audio.sampleRate} Hz ${validation.audio.channels} ch start ${validation.audio.startTime.toFixed(3)} s duration ${validation.audio.durationSec.toFixed(3)} s` : ", no audio stream"}`,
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
        jobOptions,
        audioPlan,
        audioMix,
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
      this.stopDiskMonitor();
      const leftoverBrowser = this.browser as RenderBrowser | null;
      await leftoverBrowser?.close().catch(() => undefined);
      this.browser = null;
      this.server.releaseSession();
      if (exit === "COMPLETED") {
        await this.cleanupTemporary(jobDir, true, logger);
      } else {
        if (exportFile) {
          await rm(exportFile, { force: true }).catch(() => undefined);
        }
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

  private async resolveAudioRoot(): Promise<string> {
    const candidates = this.env.AUDIO_ASSETS_DIR
      ? [path.resolve(this.env.AUDIO_ASSETS_DIR)]
      : [
          path.resolve(process.cwd(), "assets", "audio"),
          path.resolve(process.cwd(), "..", "..", "assets", "audio"),
        ];
    for (const candidate of candidates) {
      try {
        await access(path.join(candidate, "manifest.json"));
        return candidate;
      } catch {
        // Try the next documented location.
      }
    }
    throw new MediaError(
      "AUDIO_CATALOG_MISSING",
      `Audio catalog manifest.json was not found (looked in ${candidates.join(", ")}); set AUDIO_ASSETS_DIR`,
    );
  }

  private resolveAudioAsset(root: string, relative: string): string {
    const target = path.resolve(root, ...relative.split("/"));
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new MediaError(
        "AUDIO_MANIFEST_INVALID",
        `Audio asset path "${relative}" escapes the audio assets root`,
      );
    }
    return target;
  }

  /**
   * Resolves and validates the audio timeline before capture starts so a
   * catalog or asset problem fails fast. The FFmpeg mix itself runs at MUXING.
   */
  private async prepareAudio(
    job: ClaimPayload,
    jobOptions: RenderJobOptions,
    trace: VerifiedTrace,
    logger: JobLogger,
  ): Promise<PreparedAudio | null> {
    if (!renderJobHasAudio(jobOptions)) {
      logger.info("Music and SFX are muted; the export will have no audio stream");
      return null;
    }
    const root = await this.resolveAudioRoot();
    let rawManifest: unknown;
    try {
      rawManifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8"));
    } catch (error) {
      throw new MediaError(
        "AUDIO_MANIFEST_INVALID",
        `Audio manifest could not be read: ${errorMessage(error)}`,
      );
    }
    const manifest = parseAudioManifest(rawManifest);
    const eventsPath = this.resolveStorage(job.run.eventsPath);
    let events: Array<{
      tick: number;
      type: string;
      participantId?: string;
      seedIndex?: number;
      round?: number;
      data?: Record<string, unknown>;
    }>;
    try {
      const parsed = parseEvents(await readFile(eventsPath), {
        expectedEventCount: trace.eventCount,
        expectedRunId: job.run.traceRunId,
      });
      events = parsed.events;
    } catch (error) {
      throw new TraceFileError(
        "TRACE_STRUCTURE_INVALID",
        `The event sidecar could not be read for audio cues: ${errorMessage(error)}`,
      );
    }
    const result = (job.result ?? {}) as {
      countdownTicks?: unknown;
      raceStartTick?: unknown;
      durationTicks?: unknown;
    };
    const asTick = (value: unknown, fallback: number): number => {
      const parsed = Number(value);
      return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : fallback;
    };
    const countdownTicks = asTick(result.countdownTicks, 0);
    const raceStartTick = asTick(result.raceStartTick, countdownTicks);
    // Video length is derived from the trace (expectedFrames/fps), so the mix
    // uses the trace duration to stay sample-exact with the export.
    const timeline = buildAudioTimeline({
      result: {
        durationTicks: trace.durationTicks,
        raceStartTick,
        countdownTicks,
      },
      events,
      options: jobOptions.audio,
      manifest,
    });
    if (!timeline.hasAudio) {
      logger.info("The resolved audio plan is silent");
      return null;
    }
    const files = assetFileMap(timeline, manifest.assets, (asset) =>
      this.resolveAudioAsset(root, asset.file),
    );
    for (const [assetId, file] of files) {
      const info = await stat(file).catch(() => null);
      if (!info?.isFile() || info.size === 0) {
        throw new MediaError(
          "AUDIO_FILE_MISSING",
          `Audio asset "${assetId}" is missing or empty at ${file}`,
        );
      }
    }
    const graph = buildMixGraph(timeline, files);
    const summary = summarizeTimeline(timeline);
    logger.info(
      `Audio timeline: ${summary.durationSec.toFixed(3)} s @ ${summary.sampleRate} Hz, music [${summary.musicTracks.join(", ") || "none"}], ${summary.cueCount} cue(s), ${summary.duckCount} duck window(s), assets [${[...files.keys()].sort().join(", ")}]`,
    );
    return {
      timeline,
      graph,
      summary,
      assets: [...files.keys()].sort(),
    };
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
    jobOptions: RenderJobOptions,
    audioPlan: PreparedAudio | null,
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
      overlays: jobOptions.overlays,
      outroStartTick: outroStartTickForJob(job, trace, audioPlan),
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
        beforeSegment: async () => {
          await assertDiskFloor(this.storageRoot(), this.env.RENDER_DISK_FLOOR_GB);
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
      this.startDiskMonitor(job.job.id, logger);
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
        const sessionStartFrame = descriptor.startFrame;
        const captureStartedAt = Date.now();
        await session.waitForDone(attemptBudgetMs);
        const captureSeconds = Math.max(0.001, (Date.now() - captureStartedAt) / 1000);
        const capturedFrames = job.job.expectedFrames - sessionStartFrame;
        const captureFps = Math.round((capturedFrames / captureSeconds) * 10) / 10;
        this.captureStats = {
          frames: capturedFrames,
          seconds: Math.round(captureSeconds * 1000) / 1000,
          fps: captureFps,
        };
        logger.info(
          `Capture speed: ${capturedFrames} frames in ${captureSeconds.toFixed(2)} s (${captureFps} output fps, ${((captureSeconds * 1000) / Math.max(1, capturedFrames)).toFixed(1)} ms/frame)`,
        );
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
          this.stopDiskMonitor();
          this.server.releaseSession();
          this.session = null;
          continue;
        }
        throw error;
      } finally {
        this.stopMemoryMonitor();
        this.stopDiskMonitor();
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
      thresholds: {
        nodeWarnMb: this.env.RENDER_MEMORY_WARN_MB,
        nodeAbortMb: this.env.RENDER_MEMORY_ABORT_MB,
        chromiumWarnMb: this.env.RENDER_CHROMIUM_WARN_MB,
        chromiumAbortMb: this.env.RENDER_CHROMIUM_ABORT_MB,
        ffmpegWarnMb: this.env.RENDER_FFMPEG_WARN_MB,
        ffmpegAbortMb: this.env.RENDER_FFMPEG_ABORT_MB,
        systemWarnMb: this.env.RENDER_SYSTEM_WARN_MB,
        systemMinFreeMb: this.env.RENDER_SYSTEM_MIN_FREE_MB,
      },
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
    }, this.env.RENDER_MEMORY_SAMPLE_SECONDS * 1000);
    this.memoryTimer.unref();
  }

  private stopMemoryMonitor(): void {
    if (this.memoryTimer) {
      clearInterval(this.memoryTimer);
      this.memoryTimer = null;
    }
  }

  /**
   * Periodic disk check during capture (docs/08 §8.10). Crossing the hard
   * floor requests a safe stop at the next segment boundary so the open
   * segment is closed and kept.
   */
  private startDiskMonitor(jobId: string, logger: JobLogger): void {
    this.stopDiskMonitor();
    this.diskStopRequested = false;
    this.diskTimer = setInterval(() => {
      if (this.diskBusy || this.diskStopRequested) {
        return;
      }
      this.diskBusy = true;
      void readDiskSpace(this.storageRoot())
        .then((space) => {
          const floorBytes = this.env.RENDER_DISK_FLOOR_GB * 1_000_000_000;
          if (space.freeBytes < floorBytes) {
            this.diskStopRequested = true;
            const message = `Free space ${(space.freeBytes / 1_000_000_000).toFixed(2)} GB is below the ${this.env.RENDER_DISK_FLOOR_GB} GB render floor; stopped at the next segment boundary. Free space on the storage volume and retry.`;
            logger.error(`Disk guard for job ${jobId}: ${message}`);
            this.session?.stopAtBoundary("DISK_LOW", message);
          }
        })
        .catch((error: unknown) => {
          logger.warn(`Disk check failed: ${errorMessage(error)}`);
        })
        .finally(() => {
          this.diskBusy = false;
        });
    }, this.env.RENDER_DISK_CHECK_SECONDS * 1000);
    this.diskTimer.unref();
  }

  private stopDiskMonitor(): void {
    if (this.diskTimer) {
      clearInterval(this.diskTimer);
      this.diskTimer = null;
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
    jobOptions: RenderJobOptions,
    audioPlan: PreparedAudio | null,
    audioMix: AudioMixResult | null,
  ): JobManifest {
    const audio: JobAudioManifest =
      audioPlan && audioMix
        ? {
            enabled: true,
            sampleRate: audioPlan.timeline.sampleRate,
            durationSec: audioPlan.timeline.durationSec,
            musicTracks: audioPlan.summary.musicTracks,
            cueCount: audioPlan.summary.cueCount,
            duckCount: audioPlan.summary.duckCount,
            assets: audioPlan.assets,
            bitrate: audioBitrateForPreset(job.job.preset),
            mix: {
              bytes: audioMix.bytes,
              sha256: audioMix.sha256,
              durationSec: audioMix.durationSec,
            },
          }
        : {
            enabled: false,
            sampleRate: 48_000,
            durationSec: trace.durationTicks / 60,
            musicTracks: [],
            cueCount: 0,
            duckCount: 0,
            assets: [],
            bitrate: "none",
            mix: null,
          };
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
      options: jobOptions,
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
        ? {
            name: encoder.name,
            verification: encoder.verification,
            encodeFps: encoder.encodeFps,
            testFrames: encoder.testFrames,
            testMs: encoder.testMs,
            testedAt: encoder.testedAt,
          }
        : {
            name: "ffmpeg",
            verification: "not recorded",
            encodeFps: null,
            testFrames: null,
            testMs: null,
            testedAt: null,
          },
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
      capture: this.captureStats,
      audio,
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
        streamCount: validation.streamCount,
        audio: validation.audio,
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
    await rm(path.join(jobDir, "segments"), { recursive: true, force: true }).catch(
      () => undefined,
    );
    await rm(path.join(jobDir, "segments.txt"), { force: true }).catch(() => undefined);
    await rm(path.join(jobDir, "combined.h264"), { force: true }).catch(() => undefined);
    await rm(path.join(jobDir, "audio.wav"), { force: true }).catch(() => undefined);
    for (const name of ["h264_qsv", "h264_mf", "libx264"]) {
      await rm(path.join(jobDir, `probe-${name}.mp4`), { force: true }).catch(() => undefined);
    }
    const leftovers = (await readdir(jobDir).catch(() => [] as string[])).filter(
      (name) =>
        name === "chromium-profile" ||
        name === "segments" ||
        name === "segments.txt" ||
        name === "combined.h264" ||
        name === "audio.wav" ||
        /^probe-(h264_qsv|h264_mf|libx264)\.mp4$/.test(name),
    );
    if (leftovers.length > 0) {
      logger.warn(`Temporary files remain after cleanup: ${leftovers.join(", ")}`);
      this.warnings.push(`cleanup_leftovers:${leftovers.join(",")}`);
    } else {
      logger.info(
        completed
          ? "Temporary capture, audio and probe files verified removed"
          : "Temporary capture, audio and probe files verified removed after failure",
      );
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
