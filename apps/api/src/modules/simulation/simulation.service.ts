import { createReadStream } from "node:fs";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  MIN_RACE_PARTICIPANTS,
  RaceRulesOverrideSchema,
  RaceTypeSchema,
  TrackConfigV1Schema,
  canonicalHash,
  canonicalize,
  type RaceRulesOverride,
  type TrackConfigV1,
} from "@marble-studio/shared-types";
import {
  DEFAULT_SIMULATION_DT,
  RACE_SIMULATION_VERSION,
  RaceHeat,
  resolveRaceRules,
  type RaceEvent,
  type RaceParticipantIdentity,
  type RaceResult,
  type RaceRules,
} from "@marble-studio/race-engine";
import { createPhysicsSimulation, type SensorTouch } from "@marble-studio/physics-engine";
import { TraceWriter, createTransforms, type TraceArtifact } from "@marble-studio/simulation-core";
import type { RaceSimulate } from "@marble-studio/shared-types";
import { PrismaService } from "../../prisma/prisma.service.js";

interface ParticipantRow {
  id: string;
  countryCode: string;
  displayName: string;
  seedIndex: number;
  marbleSize: number;
  marbleMass: number;
  colorPrimary: string;
  colorSecondary: string | null;
  appearanceJson: string;
}

interface RaceRow {
  id: string;
  projectId: string;
  trackId: string | null;
  name: string;
  raceType: string;
  seed: string;
  configJson: string;
}

interface TrackRow {
  id: string;
  projectId: string;
  name: string;
  configJson: string;
  configHash: string;
}

interface RunRow {
  id: string;
  raceId: string;
  status: string;
  seed: string;
  simulationVersion: string;
  configHash: string;
  fixedTimestep: number;
  frameCount: number | null;
  durationTicks: number | null;
  tracePath: string | null;
  eventsPath: string | null;
  traceBytes: number | null;
  traceChecksum: string | null;
  resultJson: string | null;
  errorMessage: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
}

export interface RunEventRecord extends RaceEvent {
  /** Simulation time of the event, derived from tick × dt. */
  seconds: number;
}

export interface StoredRunResult extends RaceResult {
  seed: string;
  simulationVersion: string;
  configHash: string;
  fixedTimestep: number;
  trace: {
    checksum: string;
    bytes: number;
    frameCount: number;
    dtSeconds: number;
  };
  eventCount: number;
}

interface HeatExecution {
  trace: TraceArtifact;
  events: RunEventRecord[];
  result: RaceResult;
}

interface ResolvedRunInput {
  race: RaceRow;
  participants: ParticipantRow[];
  track: TrackRow;
  trackConfig: TrackConfigV1;
  rules: RaceRules;
  gravity: number | undefined;
  identities: RaceParticipantIdentity[];
  configHash: string;
}

function parseJsonObject(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall through to the error below.
  }
  throw new BadRequestException({
    statusCode: 400,
    error: "Bad Request",
    message: "Stored race config is not a JSON object",
  });
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 2000);
}

@Injectable()
export class SimulationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async simulate(raceId: string, input: RaceSimulate) {
    const race = (await this.prisma.race.findUnique({
      where: { id: raceId },
      include: { participants: { orderBy: { seedIndex: "asc" } } },
    })) as (RaceRow & { participants: ParticipantRow[] }) | null;
    if (!race) {
      throw new NotFoundException(`Race ${raceId} was not found`);
    }
    if (race.participants.length < MIN_RACE_PARTICIPANTS) {
      throw new BadRequestException({
        statusCode: 400,
        error: "Bad Request",
        message: `A race needs at least ${MIN_RACE_PARTICIPANTS} participants before it can be simulated`,
      });
    }

    const track = await this.resolveTrack(race, input.trackId ?? null);
    const resolved = await this.resolveRunInput(race, race.participants, track);

    if (!input.force) {
      const reusable = (await this.prisma.simulationRun.findFirst({
        where: {
          raceId,
          status: "COMPLETED",
          configHash: resolved.configHash,
          seed: race.seed,
          simulationVersion: RACE_SIMULATION_VERSION,
        },
        orderBy: { finishedAt: "desc" },
      })) as RunRow | null;
      if (reusable?.tracePath && (await this.fileExists(reusable.tracePath))) {
        return this.presentRun(reusable, true, resolved.track);
      }
    }

    const run = (await this.prisma.simulationRun.create({
      data: {
        raceId,
        status: "QUEUED",
        seed: race.seed,
        simulationVersion: RACE_SIMULATION_VERSION,
        configHash: resolved.configHash,
        fixedTimestep: DEFAULT_SIMULATION_DT,
      },
    })) as RunRow;

    const startedAt = new Date();
    await this.prisma.simulationRun.update({
      where: { id: run.id },
      data: { status: "RUNNING", startedAt },
    });

    const traceRelative = this.runRelativePath(race.projectId, run.id, "mst");
    const eventsRelative = this.runRelativePath(race.projectId, run.id, "events.jsonl");
    try {
      const execution = await this.executeHeat(resolved);
      const eventsDocument = execution.events.map((event) => JSON.stringify(event)).join("\n");
      await mkdir(path.dirname(this.absolutePath(traceRelative)), { recursive: true });
      await writeFile(this.absolutePath(traceRelative), execution.trace.bytes);
      await writeFile(
        this.absolutePath(eventsRelative),
        eventsDocument.length > 0 ? `${eventsDocument}\n` : "",
      );

      await this.persistStandings(execution.result);

      const stored: StoredRunResult = {
        ...execution.result,
        seed: race.seed,
        simulationVersion: RACE_SIMULATION_VERSION,
        configHash: resolved.configHash,
        fixedTimestep: DEFAULT_SIMULATION_DT,
        trace: {
          checksum: execution.trace.checksum,
          bytes: execution.trace.bytes.byteLength,
          frameCount: execution.trace.frameCount,
          dtSeconds: execution.trace.dtSeconds,
        },
        eventCount: execution.events.length,
      };

      const finishedAt = new Date();
      const completed = (await this.prisma.simulationRun.update({
        where: { id: run.id },
        data: {
          status: "COMPLETED",
          frameCount: execution.trace.frameCount,
          durationTicks: execution.trace.durationTicks,
          tracePath: traceRelative,
          eventsPath: eventsRelative,
          traceBytes: execution.trace.bytes.byteLength,
          traceChecksum: execution.trace.checksum,
          resultJson: canonicalize(stored),
          finishedAt,
        },
      })) as RunRow;

      return this.presentRun(completed, false, resolved.track);
    } catch (error) {
      await unlink(this.absolutePath(traceRelative)).catch(() => undefined);
      await unlink(this.absolutePath(eventsRelative)).catch(() => undefined);
      await this.prisma.simulationRun
        .update({
          where: { id: run.id },
          data: {
            status: "FAILED",
            errorMessage: errorMessage(error),
            finishedAt: new Date(),
          },
        })
        .catch(() => undefined);
      throw error;
    }
  }

  async listRuns(raceId: string) {
    const race = await this.prisma.race.findUnique({
      where: { id: raceId },
      select: { id: true, projectId: true },
    });
    if (!race) {
      throw new NotFoundException(`Race ${raceId} was not found`);
    }
    const runs = (await this.prisma.simulationRun.findMany({
      where: { raceId },
      orderBy: { createdAt: "desc" },
    })) as RunRow[];
    return runs.map((run) => this.presentRun(run, false, null));
  }

  async getRun(id: string) {
    const run = (await this.prisma.simulationRun.findUnique({
      where: { id },
      include: {
        race: { select: { id: true, name: true, projectId: true, trackId: true } },
      },
    })) as
      | (RunRow & {
          race: { id: string; name: string; projectId: string; trackId: string | null };
        })
      | null;
    if (!run) {
      throw new NotFoundException(`Simulation run ${id} was not found`);
    }
    return {
      ...this.presentRun(run, false, null),
      race: run.race,
    };
  }

  async resolveTrace(id: string) {
    const run = (await this.prisma.simulationRun.findUnique({
      where: { id },
      select: { id: true, tracePath: true, traceBytes: true, traceChecksum: true },
    })) as Pick<RunRow, "id" | "tracePath" | "traceBytes" | "traceChecksum"> | null;
    if (!run) {
      throw new NotFoundException(`Simulation run ${id} was not found`);
    }
    if (!run.tracePath) {
      throw new NotFoundException(`Simulation run ${id} has no trace`);
    }
    const absolutePath = this.absolutePath(run.tracePath);
    const info = await stat(absolutePath).catch(() => null);
    if (!info?.isFile()) {
      throw new NotFoundException(`Trace for run ${id} is missing; re-simulate the race`);
    }
    return {
      path: absolutePath,
      bytes: info.size,
      checksum: run.traceChecksum,
      stream: () => createReadStream(absolutePath),
    };
  }

  async getEvents(id: string) {
    const run = (await this.prisma.simulationRun.findUnique({
      where: { id },
      select: { id: true, eventsPath: true },
    })) as Pick<RunRow, "id" | "eventsPath"> | null;
    if (!run) {
      throw new NotFoundException(`Simulation run ${id} was not found`);
    }
    if (!run.eventsPath) {
      throw new NotFoundException(`Simulation run ${id} has no event log`);
    }
    const absolutePath = this.absolutePath(run.eventsPath);
    const contents = await readFile(absolutePath, "utf8").catch(() => null);
    if (contents === null) {
      throw new NotFoundException(`Event log for run ${id} is missing; re-simulate the race`);
    }
    const events = contents
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as RunEventRecord);
    return { runId: run.id, events };
  }

  private async resolveTrack(race: RaceRow, requestedTrackId: string | null): Promise<TrackRow> {
    const trackId = requestedTrackId ?? race.trackId;
    if (!trackId) {
      throw new BadRequestException({
        statusCode: 400,
        error: "Bad Request",
        message: "Race has no track. Select a saved track before simulating.",
      });
    }
    const track = (await this.prisma.track.findUnique({
      where: { id: trackId },
    })) as TrackRow | null;
    if (!track || track.projectId !== race.projectId) {
      throw new NotFoundException(`Track ${trackId} was not found in this project`);
    }
    if (track.id !== race.trackId) {
      await this.prisma.race.update({
        where: { id: race.id },
        data: { trackId: track.id },
      });
      race.trackId = track.id;
    }
    return track;
  }

  private async resolveRunInput(
    race: RaceRow,
    participants: ParticipantRow[],
    track: TrackRow,
  ): Promise<ResolvedRunInput> {
    const mode = RaceTypeSchema.safeParse(race.raceType);
    if (!mode.success) {
      throw new BadRequestException({
        statusCode: 400,
        error: "Bad Request",
        message: `Race type "${race.raceType}" is not supported`,
      });
    }

    const raceConfig = parseJsonObject(race.configJson);
    let overrides: RaceRulesOverride | undefined;
    if (raceConfig.rules !== undefined) {
      const parsed = RaceRulesOverrideSchema.safeParse(raceConfig.rules);
      if (!parsed.success) {
        throw new BadRequestException({
          statusCode: 400,
          error: "Bad Request",
          message: "Race rules in the saved config are invalid",
          errors: parsed.error.issues.map((issue) => ({
            path: issue.path,
            code: issue.code,
            message: issue.message,
          })),
        });
      }
      overrides = parsed.data;
    }
    const rules = resolveRaceRules(mode.data, overrides);

    const trackConfig = TrackConfigV1Schema.safeParse(JSON.parse(track.configJson));
    if (!trackConfig.success) {
      throw new BadRequestException({
        statusCode: 400,
        error: "Bad Request",
        message: `Saved track "${track.name}" is not a valid TrackConfigV1`,
      });
    }

    const gravityRaw = raceConfig.gravity;
    const gravity =
      typeof gravityRaw === "number" &&
      Number.isFinite(gravityRaw) &&
      gravityRaw <= 0 &&
      gravityRaw >= -30
        ? gravityRaw
        : undefined;

    const identities: RaceParticipantIdentity[] = participants.map((participant) => ({
      participantId: participant.id,
      seedIndex: participant.seedIndex,
      displayName: participant.displayName,
      countryCode: participant.countryCode,
      colorPrimary: participant.colorPrimary,
    }));

    const configHash = await canonicalHash({
      version: 1,
      simulationVersion: RACE_SIMULATION_VERSION,
      seed: race.seed,
      fixedTimestep: DEFAULT_SIMULATION_DT,
      raceType: race.raceType,
      rules,
      gravity: gravity ?? -9.81,
      track: { id: track.id, configHash: track.configHash },
      participants: participants.map((participant) => ({
        id: participant.id,
        seedIndex: participant.seedIndex,
        countryCode: participant.countryCode,
        displayName: participant.displayName,
        marbleSize: participant.marbleSize,
        marbleMass: participant.marbleMass,
        colorPrimary: participant.colorPrimary,
        colorSecondary: participant.colorSecondary,
        appearanceJson: participant.appearanceJson,
      })),
    });

    return {
      race,
      participants,
      track,
      trackConfig: trackConfig.data,
      rules,
      gravity,
      identities,
      configHash,
    };
  }

  private async executeHeat(input: ResolvedRunInput): Promise<HeatExecution> {
    const physics = await createPhysicsSimulation({
      seed: input.race.seed,
      marbleCount: input.participants.length,
      track: input.trackConfig,
      ...(input.gravity !== undefined ? { gravity: input.gravity } : {}),
    });
    const heat = new RaceHeat({
      mode: input.rules.mode,
      rules: input.rules,
      participants: input.identities,
    });
    const writer = new TraceWriter({
      marbleCount: input.participants.length,
      dtSeconds: DEFAULT_SIMULATION_DT,
    });
    const events: RunEventRecord[] = [];
    const record = (entries: readonly RaceEvent[]): void => {
      for (const event of entries) {
        events.push({
          seconds: Number((event.tick * DEFAULT_SIMULATION_DT).toFixed(6)),
          ...event,
        });
      }
    };

    const transforms = createTransforms(input.participants.length);
    const disabled = new Set<number>();
    try {
      record(heat.initialEvents());
      physics.writeTransforms(transforms);
      writer.addFrame(transforms);

      const maxTicks = Math.max(1, Math.round(input.rules.maxDurationSec / DEFAULT_SIMULATION_DT));
      let tick = 0;
      while (!heat.completed) {
        tick += 1;
        if (tick > maxTicks + 1) {
          throw new Error("Race exceeded its tick cap without completing");
        }
        physics.step(DEFAULT_SIMULATION_DT);
        physics.writeTransforms(transforms);
        const touches: SensorTouch[] = physics.drainSensorTouches();
        record(
          heat.update({
            tick,
            transforms,
            touches,
          }),
        );
        for (const index of heat.disabledIndices) {
          if (!disabled.has(index)) {
            physics.setMarbleEnabled(index, false);
            disabled.add(index);
          }
        }
        writer.addFrame(transforms);
      }

      const result = heat.result();
      const trace = await writer.finish();
      return { trace, events, result };
    } finally {
      physics.dispose();
    }
  }

  private async persistStandings(result: RaceResult): Promise<void> {
    const winnerId = result.winner?.participantId ?? null;
    await this.prisma.$transaction(
      result.standings.map((standing) =>
        this.prisma.raceParticipant.update({
          where: { id: standing.participantId },
          data: {
            placement: standing.placement,
            eliminatedTick: standing.eliminatedTick,
            isWinner: standing.participantId === winnerId,
          },
        }),
      ),
    );
  }

  private presentRun(run: RunRow, reused: boolean, track: TrackRow | null) {
    return {
      id: run.id,
      raceId: run.raceId,
      status: run.status,
      seed: run.seed,
      simulationVersion: run.simulationVersion,
      configHash: run.configHash,
      fixedTimestep: run.fixedTimestep,
      frameCount: run.frameCount,
      durationTicks: run.durationTicks,
      traceBytes: run.traceBytes,
      traceChecksum: run.traceChecksum,
      errorMessage: run.errorMessage,
      createdAt: run.createdAt,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      traceUrl: `/api/runs/${run.id}/trace`,
      eventsUrl: `/api/runs/${run.id}/events`,
      track: track ? { id: track.id, name: track.name, configHash: track.configHash } : null,
      result: run.resultJson ? (JSON.parse(run.resultJson) as StoredRunResult) : null,
      reused,
    };
  }

  private runRelativePath(projectId: string, runId: string, extension: string): string {
    return `projects/${projectId}/runs/${runId}.${extension}`;
  }

  private storageRoot(): string {
    return path.resolve(this.config.getOrThrow<string>("STORAGE_ROOT"));
  }

  private absolutePath(relativePath: string): string {
    const root = this.storageRoot();
    const target = path.resolve(root, ...relativePath.split("/"));
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new NotFoundException("Run path escapes the storage root");
    }
    return target;
  }

  private async fileExists(relativePath: string): Promise<boolean> {
    const info = await stat(this.absolutePath(relativePath)).catch(() => null);
    return info?.isFile() ?? false;
  }
}
