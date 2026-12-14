import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { appendFile, mkdir, stat } from "node:fs/promises";
import { statfsSync } from "node:fs";
import path from "node:path";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  RenderExportSchema,
  expectedRenderFrames,
  isActiveRenderStatus,
  normalizeRenderJobOptions,
  parseStoredRenderJobOptions,
  renderJobHasAudio,
  resolveRenderSettings,
  type RenderClaim,
  type RenderExport,
  type RenderJobCreate,
  type RenderJobLog,
  type RenderJobOptions,
  type RenderWorkerStatus,
} from "@marble-studio/shared-types";
import { AudioPlanError, resolveAudioPlan } from "@marble-studio/audio-engine";
import { PrismaService } from "../../prisma/prisma.service.js";
import { RealtimeGateway } from "../realtime/realtime.gateway.js";
import { AudioCatalogService } from "../audio/audio-catalog.service.js";

const STALE_HEARTBEAT_MS = 30_000;
const MAX_LOG_BYTES = 5_000_000;
const DEFAULT_MIN_FREE_GB = 8;
const MAX_EXPORT_BYTES = 2_000_000_000;
const PAGE_TOKEN_TTL_MS = 6 * 60 * 60 * 1000;

interface JobRow {
  id: string;
  raceId: string;
  simulationRunId: string | null;
  type: string;
  preset: string;
  width: number;
  height: number;
  fps: number;
  status: string;
  stage: string | null;
  progress: number;
  priority: number;
  attempt: number;
  maxAttempts: number;
  workerId: string | null;
  pageTokenHash: string | null;
  pageTokenExpiresAt: Date | null;
  logsPath: string | null;
  outputPath: string | null;
  errorMessage: string | null;
  optionsJson: string;
  queuedAt: Date;
  startedAt: Date | null;
  heartbeatAt: Date | null;
  finishedAt: Date | null;
  race: {
    id: string;
    name: string;
    projectId: string;
    trackId: string | null;
    project: { id: string; name: string };
    cameraSequence: { aspect: string; configJson: string } | null;
    participants: Array<{
      countryCode: string;
      displayName: string;
      seedIndex: number;
      colorPrimary: string;
    }>;
  };
  simulationRun: {
    id: string;
    status: string;
    seed: string;
    /** Content-derived identity written into the trace metadata. */
    configHash: string;
    durationTicks: number | null;
    traceChecksum: string | null;
    traceBytes: number | null;
    tracePath: string | null;
    eventsPath: string | null;
    resultJson: string | null;
  } | null;
  export: { relativePath: string; bytes: number; checksum: string; durationSec: number } | null;
}

export interface ResolvedJobFile {
  path: string;
  bytes: number;
  checksum: string | null;
  name: string;
}

@Injectable()
export class RenderJobsService {
  private readonly logger = new Logger(RenderJobsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly realtime: RealtimeGateway,
    private readonly audioCatalog: AudioCatalogService,
  ) {}

  private storageRoot(): string {
    return path.resolve(this.config.getOrThrow<string>("STORAGE_ROOT"));
  }

  private absolutePath(relativePath: string): string {
    const root = this.storageRoot();
    const target = path.resolve(root, ...relativePath.split("/"));
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new NotFoundException("Render path escapes the storage root");
    }
    return target;
  }

  private workerToken(): string {
    const token = this.config.get<string>("WORKER_API_TOKEN");
    if (!token) {
      throw new ServiceUnavailableException(
        "WORKER_API_TOKEN is not configured; internal worker endpoints are disabled",
      );
    }
    return token;
  }

  assertWorkerToken(header: string | undefined): void {
    const expected = this.workerToken();
    const provided = header ?? "";
    const left = Buffer.from(expected);
    const right = Buffer.from(provided);
    if (left.length !== right.length || !timingSafeEqual(left, right)) {
      throw new UnauthorizedException("Invalid worker token");
    }
  }

  async create(raceId: string, input: RenderJobCreate): Promise<unknown> {
    const race = await this.prisma.race.findUnique({
      where: { id: raceId },
      include: { project: true, cameraSequence: true },
    });
    if (!race) {
      throw new NotFoundException(`Race ${raceId} was not found`);
    }
    if (!race.trackId) {
      throw new BadRequestException(
        "Assign a track to this race before rendering; the renderer needs the track geometry",
      );
    }
    const settings = resolveRenderSettings({ preset: input.preset, type: input.type });
    if (settings.fps !== 30 && settings.fps !== 60) {
      throw new BadRequestException("Render FPS must be 30 or 60");
    }

    const run = input.runId
      ? await this.prisma.simulationRun.findFirst({
          where: { id: input.runId, raceId, status: "COMPLETED" },
        })
      : await this.prisma.simulationRun.findFirst({
          where: { raceId, status: "COMPLETED" },
          orderBy: { finishedAt: "desc" },
        });
    if (!run || !run.durationTicks || !run.traceChecksum || !run.traceBytes) {
      throw new BadRequestException(
        "Simulate the race before rendering; a completed trace is required",
      );
    }
    if (!run.resultJson) {
      throw new BadRequestException("The completed run has no stored result to render");
    }
    const result = JSON.parse(run.resultJson) as {
      trace?: { snapshotCount?: number };
    };
    const snapshotCount = result.trace?.snapshotCount;
    if (!snapshotCount || snapshotCount <= 0) {
      throw new BadRequestException("The completed run has no snapshot count");
    }

    const active = await this.prisma.renderJob.findFirst({
      where: { status: { in: ["QUEUED", "PREPARING", "RENDERING", "MUXING", "CANCELLING"] } },
      select: { id: true, status: true },
    });
    if (active) {
      throw new ConflictException(
        `Render job ${active.id} is ${active.status}; only one render job runs at a time`,
      );
    }

    const expectedFrames = expectedRenderFrames(
      snapshotCount,
      Math.max(1, Math.round(run.durationTicks / snapshotCount)),
      settings.fps,
    );
    const durationSec = expectedFrames / settings.fps;
    const projectedBytes = Math.round((settings.videoBitrate / 8) * durationSec * 1.25);
    if (projectedBytes > MAX_EXPORT_BYTES) {
      throw new BadRequestException(
        `The projected ${projectedBytes} byte export exceeds the schema capacity of ${MAX_EXPORT_BYTES} bytes; lower the preset or render a shorter race`,
      );
    }
    this.assertDiskSpace();

    const options = normalizeRenderJobOptions(input.options);
    await this.assertAudioOptions(options);

    const job = (await this.prisma.renderJob.create({
      data: {
        raceId,
        simulationRunId: run.id,
        type: settings.type,
        preset: settings.key,
        width: settings.width,
        height: settings.height,
        fps: settings.fps,
        status: "QUEUED",
        optionsJson: JSON.stringify(options),
        maxAttempts: Number(this.config.get<string>("RENDER_MAX_ATTEMPTS") ?? "3") || 3,
      },
      include: this.jobInclude(),
    })) as unknown as JobRow;

    // The id is known only after insert; keep the promised log location exact.
    const logsPath = `renders/${job.id}/job.log`;
    const updated = (await this.prisma.renderJob.update({
      where: { id: job.id },
      data: { logsPath },
      include: this.jobInclude(),
    })) as unknown as JobRow;
    this.emit(updated);
    return this.present(updated);
  }

  /**
   * Pre-flight free-space guard. `RENDER_MIN_FREE_GB` defaults to the 8 GB
   * floor from docs/08 §8.15; deployments on smaller volumes can lower it
   * deliberately (the worker keeps its own hard floor during capture).
   */
  private assertDiskSpace(): void {
    const configured = Number(this.config.get<string | number>("RENDER_MIN_FREE_GB"));
    const minFreeGb =
      Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_MIN_FREE_GB;
    const minFreeBytes = minFreeGb * 1_000_000_000;
    try {
      const stats = statfsSync(this.storageRoot());
      const free = Number(stats.bavail) * Number(stats.bsize);
      if (!Number.isFinite(free) || free < minFreeBytes) {
        throw new BadRequestException(
          `Rendering needs at least ${minFreeGb} GB free; ${(free / 1_000_000_000).toFixed(2)} GB is available`,
        );
      }
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }
      throw new ServiceUnavailableException(
        `The storage root could not be measured: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Enforces the audio licensing gate at queue time so an unlicensed or
   * unknown selection never travels to a worker. When both music and SFX are
   * muted and no track is named, no catalog access is required.
   */
  private async assertAudioOptions(options: RenderJobOptions): Promise<void> {
    const explicitTrack = Boolean(
      options.audio.introTrackId || options.audio.raceTrackId || options.audio.outroTrackId,
    );
    if (!renderJobHasAudio(options) && !explicitTrack) {
      return;
    }
    const manifest = await this.audioCatalog.loadManifest();
    try {
      resolveAudioPlan(manifest, options.audio);
    } catch (error) {
      if (error instanceof AudioPlanError) {
        throw new BadRequestException(`${error.code}: ${error.message}`);
      }
      throw error;
    }
  }

  async list(raceId: string | undefined): Promise<unknown[]> {
    const jobs = (await this.prisma.renderJob.findMany({
      where: raceId ? { raceId } : undefined,
      orderBy: { queuedAt: "desc" },
      take: 50,
      include: this.jobInclude(),
    })) as unknown as JobRow[];
    return jobs.map((job) => this.present(job));
  }

  async get(id: string): Promise<unknown> {
    const job = (await this.prisma.renderJob.findUnique({
      where: { id },
      include: this.jobInclude(),
    })) as unknown as JobRow | null;
    if (!job) {
      throw new NotFoundException(`Render job ${id} was not found`);
    }
    return this.present(job);
  }

  async cancel(id: string): Promise<unknown> {
    const job = await this.prisma.renderJob.findUnique({ where: { id } });
    if (!job) {
      throw new NotFoundException(`Render job ${id} was not found`);
    }
    if (!isActiveRenderStatus(job.status)) {
      throw new ConflictException(`Render job ${id} is already ${job.status}`);
    }
    if (job.status === "QUEUED") {
      const cancelled = await this.prisma.renderJob.update({
        where: { id },
        data: { status: "CANCELLED", stage: "CANCELLED", finishedAt: new Date() },
        include: this.jobInclude(),
      });
      this.emit(cancelled as unknown as JobRow);
      return this.present(cancelled as unknown as JobRow);
    }
    const updated = (await this.prisma.renderJob.update({
      where: { id },
      data: { status: "CANCELLING", stage: "CANCEL_REQUESTED" },
      include: this.jobInclude(),
    })) as unknown as JobRow;
    this.emit(updated);
    return this.present(updated);
  }

  async claim(input: RenderClaim): Promise<unknown> {
    await this.recoverStale();
    const candidates = await this.prisma.renderJob.findMany({
      where: { status: "QUEUED" },
      orderBy: [{ priority: "desc" }, { queuedAt: "asc" }],
      take: 8,
      select: { id: true },
    });
    for (const candidate of candidates) {
      const now = new Date();
      const claimed = await this.prisma.renderJob.updateMany({
        where: { id: candidate.id, status: "QUEUED" },
        data: {
          status: "PREPARING",
          stage: "CLAIMED",
          workerId: input.workerId,
          startedAt: now,
          heartbeatAt: now,
          progress: 0,
          errorMessage: null,
        },
      });
      if (claimed.count === 0) {
        continue;
      }
      const job = (await this.prisma.renderJob.findUnique({
        where: { id: candidate.id },
        include: this.jobInclude(),
      })) as unknown as JobRow;
      const token = randomBytes(32).toString("hex");
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const expiry = new Date(Date.now() + PAGE_TOKEN_TTL_MS);
      const stored = (await this.prisma.renderJob.update({
        where: { id: job.id },
        data: { pageTokenHash: tokenHash, pageTokenExpiresAt: expiry },
        include: this.jobInclude(),
      })) as unknown as JobRow;
      const payload = await this.claimPayload(stored, token).catch(async (error: unknown) => {
        // A job that cannot be described must not stay PREPARING with a dead
        // worker; return it to the queue with an actionable error.
        await this.prisma.renderJob.update({
          where: { id: stored.id },
          data: {
            status: "QUEUED",
            stage: "CLAIM_FAILED",
            workerId: null,
            heartbeatAt: null,
            startedAt: null,
            pageTokenHash: null,
            pageTokenExpiresAt: null,
            errorMessage: error instanceof Error ? error.message : String(error),
          },
        });
        throw error;
      });
      this.emit(stored);
      this.logger.log(`Claimed render job ${job.id} for ${input.workerId}`);
      return payload;
    }
    return { job: null };
  }

  async recoverStale(): Promise<{ requeued: string[]; failed: string[]; cancelled: string[] }> {
    const cutoff = new Date(Date.now() - STALE_HEARTBEAT_MS);
    const stale = await this.prisma.renderJob.findMany({
      where: {
        status: { in: ["PREPARING", "RENDERING", "MUXING"] },
        OR: [{ heartbeatAt: { lt: cutoff } }, { heartbeatAt: null, startedAt: { lt: cutoff } }],
      },
      select: { id: true, attempt: true, maxAttempts: true, status: true },
    });
    const requeued: string[] = [];
    const failed: string[] = [];
    for (const job of stale) {
      if (job.attempt + 1 >= job.maxAttempts) {
        await this.prisma.renderJob.update({
          where: { id: job.id },
          data: {
            status: "FAILED",
            stage: "WORKER_LOST",
            attempt: job.attempt + 1,
            errorMessage: `Worker heartbeat expired during ${job.status}; attempts exhausted`,
            finishedAt: new Date(),
            workerId: null,
            pageTokenHash: null,
            pageTokenExpiresAt: null,
          },
        });
        failed.push(job.id);
      } else {
        await this.prisma.renderJob.update({
          where: { id: job.id },
          data: {
            status: "QUEUED",
            stage: "REQUEUED",
            attempt: job.attempt + 1,
            workerId: null,
            heartbeatAt: null,
            startedAt: null,
            pageTokenHash: null,
            pageTokenExpiresAt: null,
            errorMessage: `Requeued after worker heartbeat expired during ${job.status}`,
          },
        });
        requeued.push(job.id);
      }
    }
    const staleCancels = await this.prisma.renderJob.findMany({
      where: { status: "CANCELLING", heartbeatAt: { lt: cutoff } },
      select: { id: true },
    });
    const cancelled: string[] = [];
    for (const job of staleCancels) {
      await this.prisma.renderJob.update({
        where: { id: job.id },
        data: {
          status: "CANCELLED",
          stage: "CANCELLED",
          finishedAt: new Date(),
          workerId: null,
          pageTokenHash: null,
          pageTokenExpiresAt: null,
        },
      });
      cancelled.push(job.id);
    }
    return { requeued, failed, cancelled };
  }

  async heartbeat(
    id: string,
    input: { workerId: string; stage?: string; progress?: number },
  ): Promise<{ cancelRequested: boolean; status: string }> {
    const job = await this.prisma.renderJob.findUnique({
      where: { id },
      select: { id: true, workerId: true, status: true },
    });
    if (!job) {
      throw new NotFoundException(`Render job ${id} was not found`);
    }
    if (job.workerId !== input.workerId) {
      throw new ConflictException("This job is owned by a different worker");
    }
    const cancelRequested = job.status === "CANCELLING";
    if (cancelRequested) {
      return { cancelRequested, status: job.status };
    }
    if (!isActiveRenderStatus(job.status)) {
      return { cancelRequested: true, status: job.status };
    }
    const updated = (await this.prisma.renderJob.update({
      where: { id },
      data: {
        heartbeatAt: new Date(),
        ...(input.stage ? { stage: input.stage } : {}),
        ...(input.progress !== undefined ? { progress: input.progress } : {}),
      },
      include: this.jobInclude(),
    })) as unknown as JobRow;
    this.emit(updated);
    return { cancelRequested, status: updated.status };
  }

  async updateStatus(id: string, input: RenderWorkerStatus): Promise<unknown> {
    const job = (await this.prisma.renderJob.findUnique({
      where: { id },
      include: this.jobInclude(),
    })) as unknown as JobRow | null;
    if (!job) {
      throw new NotFoundException(`Render job ${id} was not found`);
    }
    if (job.workerId !== input.workerId) {
      throw new ConflictException("This job is owned by a different worker");
    }
    const terminal = ["COMPLETED", "CANCELLED", "FAILED"].includes(job.status);
    if (terminal && job.status !== input.status) {
      throw new ConflictException(`Render job ${id} is already ${job.status}`);
    }

    if (input.status === "COMPLETED") {
      if (job.status === "CANCELLING") {
        const cancelled = (await this.prisma.renderJob.update({
          where: { id },
          data: {
            status: "CANCELLED",
            stage: "CANCELLED",
            progress: 0,
            finishedAt: new Date(),
            pageTokenHash: null,
            pageTokenExpiresAt: null,
          },
          include: this.jobInclude(),
        })) as unknown as JobRow;
        this.emit(cancelled);
        return this.present(cancelled);
      }
      if (!input.output) {
        throw new BadRequestException("A completed render must report its export file");
      }
      const output = RenderExportSchema.parse(input.output) as RenderExport;
      const exportRow = await this.prisma.videoExport.upsert({
        where: { renderJobId: id },
        create: {
          renderJobId: id,
          raceId: job.raceId,
          relativePath: output.relativePath,
          format: output.format,
          width: output.width,
          height: output.height,
          fps: output.fps,
          durationSec: output.durationSec,
          bytes: output.bytes,
          checksum: output.checksum,
        },
        update: {
          relativePath: output.relativePath,
          format: output.format,
          width: output.width,
          height: output.height,
          fps: output.fps,
          durationSec: output.durationSec,
          bytes: output.bytes,
          checksum: output.checksum,
        },
      });
      const completed = (await this.prisma.renderJob.update({
        where: { id },
        data: {
          status: "COMPLETED",
          stage: input.stage ?? "COMPLETED",
          progress: 1,
          outputPath: output.relativePath,
          finishedAt: new Date(),
          heartbeatAt: new Date(),
          pageTokenHash: null,
          pageTokenExpiresAt: null,
          errorMessage: null,
        },
        include: this.jobInclude(),
      })) as unknown as JobRow;
      this.emit(completed);
      this.logger.log(`Render job ${id} completed (${exportRow.bytes} bytes)`);
      return this.present(completed);
    }

    if (input.status === "FAILED" || input.status === "CANCELLED") {
      const updated = (await this.prisma.renderJob.update({
        where: { id },
        data: {
          status: input.status,
          stage: input.stage ?? input.status,
          progress: input.progress ?? job.progress,
          errorMessage: input.errorMessage ?? null,
          finishedAt: new Date(),
          heartbeatAt: new Date(),
          pageTokenHash: null,
          pageTokenExpiresAt: null,
        },
        include: this.jobInclude(),
      })) as unknown as JobRow;
      this.emit(updated);
      return this.present(updated);
    }

    const updated = (await this.prisma.renderJob.update({
      where: { id },
      data: {
        status: input.status,
        stage: input.stage ?? job.stage,
        progress: input.progress ?? job.progress,
        heartbeatAt: new Date(),
        ...(input.logsPath ? { logsPath: input.logsPath } : {}),
        ...(input.errorMessage ? { errorMessage: input.errorMessage } : {}),
      },
      include: this.jobInclude(),
    })) as unknown as JobRow;
    this.emit(updated);
    return this.present(updated);
  }

  async appendLog(id: string, input: RenderJobLog): Promise<{ ok: true }> {
    const job = await this.prisma.renderJob.findUnique({
      where: { id },
      select: { workerId: true, logsPath: true },
    });
    if (!job) {
      throw new NotFoundException(`Render job ${id} was not found`);
    }
    if (job.workerId !== input.workerId) {
      throw new ConflictException("This job is owned by a different worker");
    }
    const relative = job.logsPath ?? `renders/${id}/job.log`;
    const target = this.absolutePath(relative);
    await mkdir(path.dirname(target), { recursive: true });
    const info = await stat(target).catch(() => null);
    if (info && info.size > MAX_LOG_BYTES) {
      return { ok: true };
    }
    await appendFile(target, `${input.line}\n`, "utf8");
    return { ok: true };
  }

  async logs(id: string): Promise<ResolvedJobFile> {
    const job = await this.prisma.renderJob.findUnique({
      where: { id },
      select: { id: true, logsPath: true },
    });
    if (!job) {
      throw new NotFoundException(`Render job ${id} was not found`);
    }
    if (!job.logsPath) {
      throw new NotFoundException(`Render job ${id} has no log file`);
    }
    const target = this.absolutePath(job.logsPath);
    const info = await stat(target).catch(() => null);
    if (!info?.isFile()) {
      throw new NotFoundException(`Log file for render job ${id} is missing`);
    }
    return { path: target, bytes: info.size, checksum: null, name: `render-${id}.log` };
  }

  async download(id: string): Promise<ResolvedJobFile> {
    const job = await this.prisma.renderJob.findUnique({
      where: { id },
      include: { export: true, race: { select: { name: true } } },
    });
    if (!job) {
      throw new NotFoundException(`Render job ${id} was not found`);
    }
    if (job.status !== "COMPLETED" || !job.export) {
      throw new ConflictException(`Render job ${id} has no completed export`);
    }
    const target = this.absolutePath(job.export.relativePath);
    const info = await stat(target).catch(() => null);
    if (!info?.isFile()) {
      throw new NotFoundException(`Export for render job ${id} is missing from storage`);
    }
    const slug =
      job.race.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60) || "race";
    const options = parseStoredRenderJobOptions(job.optionsJson);
    const requested = options.filename?.trim().replace(/\.mp4$/i, "");
    return {
      path: target,
      bytes: info.size,
      checksum: job.export.checksum,
      name: requested ? `${requested}.mp4` : `${slug}-${id}.mp4`,
    };
  }

  /** Internal trace/event file validated against the job's single-use token. */
  async resolveJobFile(
    id: string,
    token: string | undefined,
    kind: "trace" | "events",
  ): Promise<ResolvedJobFile> {
    if (!token) {
      throw new UnauthorizedException("A render page token is required");
    }
    const job = await this.prisma.renderJob.findUnique({
      where: { id },
      include: { simulationRun: true },
    });
    if (!job) {
      throw new NotFoundException(`Render job ${id} was not found`);
    }
    if (!job.pageTokenHash || !job.pageTokenExpiresAt) {
      throw new UnauthorizedException("This render job has no active page token");
    }
    if (job.pageTokenExpiresAt.getTime() < Date.now()) {
      throw new UnauthorizedException("The render page token has expired");
    }
    const presented = createHash("sha256").update(token).digest("hex");
    const left = Buffer.from(job.pageTokenHash);
    const right = Buffer.from(presented);
    if (left.length !== right.length || !timingSafeEqual(left, right)) {
      throw new UnauthorizedException("Invalid render page token");
    }
    const run = job.simulationRun;
    if (!run) {
      throw new NotFoundException(`Render job ${id} has no simulation run`);
    }
    const relative = kind === "trace" ? run.tracePath : run.eventsPath;
    if (!relative) {
      throw new NotFoundException(`The run for render job ${id} has no ${kind} file`);
    }
    const target = this.absolutePath(relative);
    const info = await stat(target).catch(() => null);
    if (!info?.isFile()) {
      throw new NotFoundException(`The ${kind} file for render job ${id} is missing`);
    }
    return {
      path: target,
      bytes: info.size,
      checksum: run.traceChecksum,
      name: `${id}.${kind === "trace" ? "mst" : "events.jsonl"}`,
    };
  }

  private async claimPayload(job: JobRow, token: string): Promise<unknown> {
    const run = job.simulationRun;
    if (
      !run ||
      !run.resultJson ||
      !run.durationTicks ||
      !run.traceChecksum ||
      !run.tracePath ||
      !run.eventsPath
    ) {
      throw new BadRequestException(`Render job ${job.id} lost its completed simulation run`);
    }
    const result = JSON.parse(run.resultJson) as {
      trace?: { snapshotCount?: number };
    };
    const snapshotCount = result.trace?.snapshotCount ?? 1;
    const snapshotIntervalTicks = Math.max(1, Math.round(run.durationTicks / snapshotCount));
    const expectedFrames = expectedRenderFrames(snapshotCount, snapshotIntervalTicks, job.fps);
    const track = job.race.trackId
      ? await this.prisma.track.findUnique({
          where: { id: job.race.trackId },
          select: { id: true, name: true, configJson: true },
        })
      : null;
    if (!track) {
      throw new BadRequestException(`Render job ${job.id} lost its race track`);
    }
    const camera = job.race.cameraSequence
      ? {
          aspect: job.race.cameraSequence.aspect,
          config: JSON.parse(job.race.cameraSequence.configJson),
        }
      : null;
    return {
      job: {
        id: job.id,
        raceId: job.raceId,
        projectId: job.race.projectId,
        projectName: job.race.project.name,
        raceName: job.race.name,
        type: job.type,
        preset: job.preset,
        width: job.width,
        height: job.height,
        fps: job.fps,
        expectedFrames,
        durationSec: expectedFrames / job.fps,
        attempt: job.attempt,
        maxAttempts: job.maxAttempts,
        logsPath: job.logsPath,
        pageToken: token,
        tokenExpiresAt: job.pageTokenExpiresAt?.toISOString() ?? null,
        options: parseStoredRenderJobOptions(job.optionsJson),
      },
      run: {
        id: run.id,
        // Trace metadata carries the content-derived run identity, never the
        // mutable row id, so the worker verifies against that value.
        traceRunId: `trace_${run.configHash.slice(0, 32)}`,
        seed: run.seed,
        traceChecksum: run.traceChecksum,
        traceBytes: run.traceBytes ?? 0,
        snapshotCount,
        snapshotIntervalTicks,
        durationTicks: run.durationTicks,
        expectedFrames,
        traceUrl: `/api/internal/jobs/${job.id}/trace`,
        eventsUrl: `/api/internal/jobs/${job.id}/events`,
        tracePath: run.tracePath,
        eventsPath: run.eventsPath,
      },
      track: {
        id: track.id,
        name: track.name,
        config: JSON.parse(track.configJson),
      },
      participants: job.race.participants,
      camera,
      result: JSON.parse(run.resultJson),
    };
  }

  private jobInclude() {
    return {
      race: {
        select: {
          id: true,
          name: true,
          projectId: true,
          trackId: true,
          project: { select: { id: true, name: true } },
          cameraSequence: { select: { aspect: true, configJson: true } },
          participants: {
            select: {
              countryCode: true,
              displayName: true,
              seedIndex: true,
              colorPrimary: true,
            },
            orderBy: { seedIndex: "asc" as const },
          },
        },
      },
      simulationRun: {
        select: {
          id: true,
          status: true,
          seed: true,
          configHash: true,
          durationTicks: true,
          traceChecksum: true,
          traceBytes: true,
          tracePath: true,
          eventsPath: true,
          resultJson: true,
        },
      },
      export: true,
    } as const;
  }

  private present(job: JobRow) {
    const run = job.simulationRun;
    return {
      id: job.id,
      raceId: job.raceId,
      projectId: job.race.projectId,
      raceName: job.race.name,
      projectName: job.race.project.name,
      simulationRunId: job.simulationRunId,
      type: job.type,
      preset: job.preset,
      width: job.width,
      height: job.height,
      fps: job.fps,
      status: job.status,
      stage: job.stage,
      progress: job.progress,
      attempt: job.attempt,
      maxAttempts: job.maxAttempts,
      workerId: job.workerId,
      errorMessage: job.errorMessage,
      queuedAt: job.queuedAt,
      startedAt: job.startedAt,
      heartbeatAt: job.heartbeatAt,
      finishedAt: job.finishedAt,
      durationSec: run?.durationTicks ? run.durationTicks / 60 : null,
      options: parseStoredRenderJobOptions(job.optionsJson),
      logsUrl: `/api/render-jobs/${job.id}/logs`,
      downloadUrl: job.export ? `/api/render-jobs/${job.id}/download` : null,
      export: job.export
        ? {
            relativePath: job.export.relativePath,
            bytes: job.export.bytes,
            checksum: job.export.checksum,
            durationSec: job.export.durationSec,
          }
        : null,
    };
  }

  private emit(job: JobRow): void {
    this.realtime.emitJobUpdate({
      id: job.id,
      raceId: job.raceId,
      projectId: job.race.projectId,
      status: job.status,
      stage: job.stage,
      progress: job.progress,
      errorMessage: job.errorMessage,
    });
  }
}
