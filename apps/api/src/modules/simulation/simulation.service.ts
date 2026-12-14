import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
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
  buildSeriesOutcome,
  deriveHeatSeed,
  isSingleHeatMode,
  multiRoundSurvivors,
  planMultiRoundHeat,
  planTournamentHeats,
  resolveRaceRules,
  tournamentAdvance,
  type RaceEvent,
  type RaceParticipantIdentity,
  type RaceResult,
  type RaceRules,
  type SeriesHeatOutcome,
} from "@marble-studio/race-engine";
import { createPhysicsSimulation, type SensorTouch } from "@marble-studio/physics-engine";
import {
  DEFAULT_SIMULATION_VERSION_CODE,
  SNAPSHOT_STRIDE,
  TraceWriter,
  createTransforms,
  parseEvents,
  serializeTraceEvents,
  verifyTraceBundle,
  type TraceArtifact,
  type TraceEventRecord,
} from "@marble-studio/simulation-core";
import type { RaceSimulate } from "@marble-studio/shared-types";
import { PrismaService } from "../../prisma/prisma.service.js";
import { parseStoredIdArray, parseStoredJson } from "./stored-json.js";

/**
 * Series modes keep every roster slot in one trace, so the trace width grows
 * with the roster. 32 participants keep a worst-case series well inside the
 * memory budget of the trace writer, which buffers snapshots before hashing.
 */
const MAX_SERIES_PARTICIPANTS = 32;
/** Fully hidden marbles sit far below the track in snapshots without a heat. */
const HIDDEN_MARBLE_Y = -1000;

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
  status: string;
  seed: string;
  configJson: string;
  createdAt: Date;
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
    /** Combined checksum over the .mst file and the event sidecar. */
    checksum: string;
    /** Combined bundle size in bytes. */
    bytes: number;
    frameCount: number;
    snapshotCount: number;
    metadataBytes: number;
    footerChecksum: string;
    dtSeconds: number;
  };
  eventCount: number;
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

/** One executed heat before advancement is attached. */
interface ExecutedHeat {
  round: number;
  heat: number;
  bye: boolean;
  participants: RaceParticipantIdentity[];
  result: RaceResult;
  startTick: number;
  endTick: number;
}

interface SeriesExecution {
  result: RaceResult;
  trace: TraceArtifact;
  events: TraceEventRecord[];
  heats: SeriesHeatOutcome[];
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

/** Maps any stored seed string to the unsigned 64-bit value in the trace header. */
function seedToBigInt(seed: string): bigint {
  const trimmed = seed.trim();
  if (/^[0-9a-fA-F]{1,16}$/.test(trimmed)) {
    return BigInt(`0x${trimmed}`);
  }
  if (/^[0-9]+$/.test(trimmed)) {
    return BigInt(trimmed) & 0xffffffffffffffffn;
  }
  // FNV-1a keeps unusual seed strings deterministic instead of failing.
  let hash = 0xcbf29ce484222325n;
  for (const char of trimmed) {
    hash ^= BigInt(char.codePointAt(0) ?? 0);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash;
}

@Injectable()
export class SimulationService {
  private readonly raceLocks = new Map<string, Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async simulate(raceId: string, input: RaceSimulate) {
    return this.withRaceLock(raceId, () => this.simulateLocked(raceId, input));
  }

  /**
   * Serializes every simulation request for one race. A second request waits
   * for the first to finish and then reuses its completed run, so concurrent
   * clients can never create overlapping RUNNING rows or partial traces.
   */
  private async withRaceLock<T>(raceId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.raceLocks.get(raceId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.raceLocks.set(raceId, tail);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (this.raceLocks.get(raceId) === tail) {
        this.raceLocks.delete(raceId);
      }
    }
  }

  private async simulateLocked(raceId: string, input: RaceSimulate) {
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
    if (
      !isSingleHeatMode(resolved.rules.mode) &&
      resolved.participants.length > MAX_SERIES_PARTICIPANTS
    ) {
      throw new BadRequestException({
        statusCode: 400,
        error: "Bad Request",
        message: `${resolved.rules.mode} supports at most ${MAX_SERIES_PARTICIPANTS} participants so the series trace stays addressable`,
      });
    }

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
      if (reusable && (await this.verifyStoredBundle(reusable))) {
        if (race.status !== "COMPLETED") {
          await this.prisma.race.update({ where: { id: raceId }, data: { status: "COMPLETED" } });
        }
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
    await this.prisma.race.update({ where: { id: raceId }, data: { status: "SIMULATING" } });

    // Content-derived identity keeps forced reruns byte-identical: the mutable
    // database row id never enters the trace metadata.
    const traceId = `trace_${resolved.configHash.slice(0, 32)}`;
    const traceRelative = this.runRelativePath(race.projectId, run.id, "mst");
    const eventsRelative = this.runRelativePath(race.projectId, run.id, "events.jsonl");
    try {
      const execution = await this.executeSeries(resolved, traceId);
      await this.writeAtomic(traceRelative, execution.trace.bytes);
      await this.writeAtomic(eventsRelative, execution.trace.eventsBytes);

      const stored: StoredRunResult = {
        ...execution.result,
        seed: race.seed,
        simulationVersion: RACE_SIMULATION_VERSION,
        configHash: resolved.configHash,
        fixedTimestep: DEFAULT_SIMULATION_DT,
        trace: {
          checksum: execution.trace.checksum,
          bytes: execution.trace.traceBytes,
          frameCount: execution.trace.frameCount,
          snapshotCount: execution.trace.snapshotCount,
          metadataBytes: execution.trace.metadataBytes,
          footerChecksum: execution.trace.footerChecksum,
          dtSeconds: DEFAULT_SIMULATION_DT,
        },
        eventCount: execution.events.length,
      };

      const finishedAt = new Date();
      const completed = (await this.prisma.$transaction(async (tx) => {
        await this.persistStandings(tx, execution.result);
        await this.persistHeats(tx, run.id, execution.heats);
        return (await tx.simulationRun.update({
          where: { id: run.id },
          data: {
            status: "COMPLETED",
            frameCount: execution.trace.frameCount,
            durationTicks: execution.trace.durationTicks,
            tracePath: traceRelative,
            eventsPath: eventsRelative,
            traceBytes: execution.trace.traceBytes,
            traceChecksum: execution.trace.checksum,
            resultJson: canonicalize(stored),
            finishedAt,
          },
        })) as RunRow;
      })) as RunRow;
      await this.prisma.race.update({ where: { id: raceId }, data: { status: "COMPLETED" } });

      return this.presentRun(completed, false, resolved.track);
    } catch (error) {
      // Trace paths are content-derived, so a forced rerun shares them with
      // earlier completed runs. Only remove the files when no completed run
      // still references them; a failed attempt must not break a verified bundle.
      const sharedWithCompleted = await this.prisma.simulationRun
        .count({
          where: {
            status: "COMPLETED",
            OR: [{ tracePath: traceRelative }, { eventsPath: eventsRelative }],
          },
        })
        .catch(() => 1);
      if (sharedWithCompleted === 0) {
        await unlink(this.absolutePath(traceRelative)).catch(() => undefined);
        await unlink(this.absolutePath(eventsRelative)).catch(() => undefined);
      }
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
      await this.prisma.race
        .update({ where: { id: raceId }, data: { status: "READY" } })
        .catch(() => undefined);
      throw error;
    }
  }

  async listRuns(raceId: string) {
    const race = await this.prisma.race.findUnique({
      where: { id: raceId },
      select: { id: true },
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
        heats: { orderBy: [{ round: "asc" }, { heatIndex: "asc" }] },
      },
    })) as
      | (RunRow & {
          race: { id: string; name: string; projectId: string; trackId: string | null };
          heats: HeatRow[];
        })
      | null;
    if (!run) {
      throw new NotFoundException(`Simulation run ${id} was not found`);
    }
    return {
      ...this.presentRun(run, false, null),
      race: run.race,
      heats: run.heats.map((heat) => this.presentHeat(heat)),
    };
  }

  async listHeats(runId: string) {
    const run = await this.prisma.simulationRun.findUnique({
      where: { id: runId },
      select: { id: true },
    });
    if (!run) {
      throw new NotFoundException(`Simulation run ${runId} was not found`);
    }
    const heats = await this.prisma.simulationHeat.findMany({
      where: { runId },
      orderBy: [{ round: "asc" }, { heatIndex: "asc" }],
    });
    return heats.map((heat) => this.presentHeat(heat as HeatRow));
  }

  async resolveTrace(id: string) {
    const run = (await this.prisma.simulationRun.findUnique({
      where: { id },
      select: { id: true, tracePath: true, traceChecksum: true },
    })) as Pick<RunRow, "id" | "tracePath" | "traceChecksum"> | null;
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

  async resolveEventsFile(id: string) {
    const run = (await this.prisma.simulationRun.findUnique({
      where: { id },
      select: { id: true, eventsPath: true, traceChecksum: true },
    })) as Pick<RunRow, "id" | "eventsPath" | "traceChecksum"> | null;
    if (!run) {
      throw new NotFoundException(`Simulation run ${id} was not found`);
    }
    if (!run.eventsPath) {
      throw new NotFoundException(`Simulation run ${id} has no event log`);
    }
    const absolutePath = this.absolutePath(run.eventsPath);
    const info = await stat(absolutePath).catch(() => null);
    if (!info?.isFile()) {
      throw new NotFoundException(`Event log for run ${id} is missing; re-simulate the race`);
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
    const contents = await readFile(absolutePath).catch(() => null);
    if (contents === null) {
      throw new NotFoundException(`Event log for run ${id} is missing; re-simulate the race`);
    }
    let events: TraceEventRecord[];
    try {
      events = parseEvents(contents).events;
    } catch (error) {
      throw new NotFoundException(
        `Event log for run ${id} is not a valid MST1 sidecar; re-simulate the race (${errorMessage(error)})`,
      );
    }
    return {
      runId: run.id,
      events: events.map((event) => ({
        ...event,
        seconds: Number((event.tick * DEFAULT_SIMULATION_DT).toFixed(6)),
      })) as RunEventRecord[],
    };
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

  /**
   * Executes the whole race as a sequence of heats and writes one continuous
   * MST1 trace. Single-heat modes run one heat with the base seed; series modes
   * run every round, deriving a deterministic seed per heat and advancing a
   * fixed, documented set of qualifiers.
   */
  private async executeSeries(input: ResolvedRunInput, traceId: string): Promise<SeriesExecution> {
    const roster = input.identities;
    const slotByParticipantId = new Map(
      roster.map((participant, slot) => [participant.participantId, slot]),
    );
    const rosterIndexById = new Map(
      roster.map((participant, index) => [participant.participantId, index]),
    );
    const baseSeed = seedToBigInt(input.race.seed);
    const seriesMode = !isSingleHeatMode(input.rules.mode);

    const writer = new TraceWriter({
      marbleCount: roster.length,
      seed: baseSeed,
      raceId: input.race.id,
      runId: traceId,
      createdAt: input.race.createdAt.toISOString(),
      participants: roster.map((participant, slot) => ({
        slot,
        participantId: participant.participantId,
        seedIndex: participant.seedIndex,
        countryCode: participant.countryCode,
      })),
      simulationVersion: RACE_SIMULATION_VERSION,
      simulationVersionCode: DEFAULT_SIMULATION_VERSION_CODE,
    });

    const events: TraceEventRecord[] = [];
    const runHeat = async (
      round: number,
      heatIndex: number,
      indexes: readonly number[],
      bye: boolean,
    ): Promise<ExecutedHeat> => {
      const startTick = writer.snapshotCount;
      const heatIdentities = indexes
        .map((index) => roster[index]!)
        .sort((a, b) => a.seedIndex - b.seedIndex);
      const slots = heatIdentities.map((participant) => {
        const slot = slotByParticipantId.get(participant.participantId);
        if (slot === undefined) {
          throw new Error(`Participant ${participant.participantId} is not in the roster`);
        }
        return slot;
      });

      if (seriesMode) {
        events.push({
          tick: startTick,
          type: "series.heat",
          round,
          data: {
            round,
            heat: heatIndex,
            bye,
            participantIds: heatIdentities.map((participant) => participant.participantId),
          },
        });
      }

      const seed = seriesMode ? deriveHeatSeed(baseSeed, round, heatIndex) : input.race.seed;
      const physics = await createPhysicsSimulation({
        seed,
        marbleCount: heatIdentities.length,
        track: input.trackConfig,
        ...(input.gravity !== undefined ? { gravity: input.gravity } : {}),
      });
      const heat = new RaceHeat({
        mode: input.rules.mode,
        rules: input.rules,
        participants: heatIdentities,
      });
      const local = createTransforms(heatIdentities.length);
      const globalTransforms = createTransforms(roster.length);
      const disabled = new Set<number>();
      const maxTicks = Math.max(1, Math.round(input.rules.maxDurationSec / DEFAULT_SIMULATION_DT));

      const pushEvent = (eventTick: number, event: RaceEvent): void => {
        const entry: TraceEventRecord = { tick: eventTick, type: event.type };
        if (event.participantId !== undefined) {
          entry.participantId = event.participantId;
        }
        if (event.seedIndex !== undefined) {
          entry.seedIndex = event.seedIndex;
        }
        if (seriesMode) {
          entry.round = round;
        }
        const data = event.data ? { ...event.data } : undefined;
        if (data && seriesMode) {
          data["heat"] = heatIndex;
        }
        if (data) {
          entry.data = data;
        }
        events.push(entry);
      };

      const writeSnapshot = (localTick: number): void => {
        for (let slot = 0; slot < roster.length; slot += 1) {
          const offset = slot * SNAPSHOT_STRIDE;
          globalTransforms[offset] = 0;
          globalTransforms[offset + 1] = HIDDEN_MARBLE_Y;
          globalTransforms[offset + 2] = 0;
          globalTransforms[offset + 3] = 0;
          globalTransforms[offset + 4] = 0;
          globalTransforms[offset + 5] = 0;
          globalTransforms[offset + 6] = 1;
        }
        for (let localIndex = 0; localIndex < heatIdentities.length; localIndex += 1) {
          const localOffset = localIndex * SNAPSHOT_STRIDE;
          const globalOffset = slots[localIndex]! * SNAPSHOT_STRIDE;
          for (let component = 0; component < SNAPSHOT_STRIDE; component += 1) {
            globalTransforms[globalOffset + component] = local[localOffset + component]!;
          }
        }
        writer.addSnapshot(startTick + localTick, globalTransforms);
      };

      try {
        physics.writeTransforms(local);
        heat.prime(local);
        writeSnapshot(0);
        for (const event of heat.initialEvents()) {
          pushEvent(startTick + event.tick, event);
        }
        // Countdown snapshots repeat the spawn pose: physics and race rules are
        // gated, so no marble can move, finish or fall before race.start.
        for (let countdownTick = 1; countdownTick <= heat.countdownTicks; countdownTick += 1) {
          writeSnapshot(countdownTick);
        }

        let localTick = heat.countdownTicks;
        while (!heat.completed) {
          localTick += 1;
          if (localTick > heat.countdownTicks + maxTicks + 2) {
            throw new Error("Race exceeded its tick cap without completing");
          }
          physics.step(DEFAULT_SIMULATION_DT);
          physics.writeTransforms(local);
          const touches: SensorTouch[] = physics.drainSensorTouches();
          const heatEvents = heat.update({ tick: localTick, transforms: local, touches });
          for (const event of heatEvents) {
            pushEvent(startTick + event.tick, event);
          }
          for (const index of heat.disabledIndices) {
            if (!disabled.has(index)) {
              physics.setMarbleEnabled(index, false);
              disabled.add(index);
            }
          }
          writeSnapshot(localTick);
        }

        const result = heat.result();
        const endTick = startTick + result.frameCount - 1;
        return {
          round,
          heat: heatIndex,
          bye,
          participants: heatIdentities,
          result,
          startTick,
          endTick,
        };
      } finally {
        physics.dispose();
      }
    };

    /**
     * Records the closing series event of one heat. The caller passes the exact
     * advancement decision, so the trace event, the persisted heat row and the
     * bracket always agree — including an all-fall heat that advances a
     * representative without reporting a winner.
     */
    const recordHeatEnd = (
      executed: ExecutedHeat,
      advanced: readonly number[],
      advanceReason: "WINNER" | "ALL_ELIMINATED" | "NONE",
    ): void => {
      if (!seriesMode) {
        return;
      }
      events.push({
        tick: executed.endTick,
        type: "series.heat.end",
        round: executed.round,
        data: {
          round: executed.round,
          heat: executed.heat,
          bye: executed.bye,
          winnerId: executed.result.winner?.participantId ?? null,
          advancedParticipantIds: advanced.map((index) => roster[index]!.participantId),
          advanceReason,
        },
      });
    };

    const placementIndexes = (result: RaceResult): number[] => {
      return result.standings.map((standing) => {
        const index = rosterIndexById.get(standing.participantId);
        if (index === undefined) {
          throw new Error(`Standing for ${standing.participantId} is not in the roster`);
        }
        return index;
      });
    };

    const toOutcome = (executed: ExecutedHeat, advanced: readonly number[]): SeriesHeatOutcome => ({
      round: executed.round,
      heat: executed.heat,
      bye: executed.bye,
      participants: executed.participants,
      result: executed.result,
      startTick: executed.startTick,
      endTick: executed.endTick,
      advancedParticipantIds: advanced.map((index) => roster[index]!.participantId),
    });

    const heats: SeriesHeatOutcome[] = [];
    const indexes = roster.map((_, index) => index);

    if (!seriesMode) {
      const executed = await runHeat(1, 0, indexes, false);
      const advanced = executed.result.winner
        ? [rosterIndexById.get(executed.result.winner.participantId)!]
        : [];
      heats.push(toOutcome(executed, advanced));
    } else if (input.rules.mode === "MULTI_ROUND") {
      // Convergence policy: a round runs only while at least two marbles remain,
      // so the series never schedules a single-marble heat. Rounds continue
      // until one survivor is left (the champion) or the configured round count
      // is exhausted, so a small field can finish before its round budget. A
      // round where every marble falls has no qualifiers and ends the series
      // without a champion rather than inventing one.
      let survivors = indexes;
      let round = 1;
      while (round <= input.rules.rounds && survivors.length > 1) {
        const plan = planMultiRoundHeat(survivors, round);
        const executed = await runHeat(plan.round, plan.heat, plan.participantIndices, false);
        const placement = placementIndexes(executed.result);
        const isFinalRound = round >= input.rules.rounds;
        const advanced = executed.result.winner
          ? isFinalRound
            ? [placement[0]!]
            : multiRoundSurvivors(placement)
          : [];
        recordHeatEnd(executed, advanced, executed.result.winner ? "WINNER" : "ALL_ELIMINATED");
        heats.push(toOutcome(executed, advanced));
        if (isFinalRound || executed.result.winner === null) {
          break;
        }
        if (advanced.length === 0) {
          break;
        }
        survivors = advanced;
        round += 1;
      }
    } else if (input.rules.mode === "TOURNAMENT") {
      let survivors = indexes;
      let round = 1;
      const roundLimit = roster.length + 4;
      while (survivors.length > 1) {
        if (round > roundLimit) {
          throw new Error("Tournament failed to converge on a champion");
        }
        const plans = planTournamentHeats(survivors, round, {
          heatSize: input.rules.tournamentHeatSize,
          advancePerHeat: 1,
        }).sort((a, b) => a.heat - b.heat);
        const seen = new Set<number>();
        const next: number[] = [];
        for (const plan of plans) {
          for (const index of plan.participantIndices) {
            if (seen.has(index)) {
              throw new Error("A tournament round assigned a participant twice");
            }
            seen.add(index);
          }
          const bye = plan.participantIndices.length === 1;
          const executed = await runHeat(round, plan.heat, plan.participantIndices, bye);
          // A heat with no winner (every marble fell) still advances exactly one
          // representative: tournamentAdvance picks the top of the documented
          // placement order and flags the all-fall, so the bracket cannot stall
          // and the heat result never reports a fabricated winner.
          const advance = tournamentAdvance(executed.result);
          const winnerIndex = rosterIndexById.get(advance.participantId);
          if (winnerIndex === undefined) {
            throw new Error(`Tournament advance ${advance.participantId} is not in the roster`);
          }
          if (next.includes(winnerIndex)) {
            throw new Error("A tournament round advanced the same participant twice");
          }
          next.push(winnerIndex);
          recordHeatEnd(executed, [winnerIndex], advance.allFell ? "ALL_ELIMINATED" : "WINNER");
          heats.push(toOutcome(executed, [winnerIndex]));
        }
        if (next.length >= survivors.length) {
          throw new Error("A tournament round eliminated no participant");
        }
        survivors = next;
        round += 1;
      }
    } else {
      throw new BadRequestException(
        `Race mode ${input.rules.mode} does not support series execution`,
      );
    }

    if (heats.length === 0) {
      throw new Error("The race produced no heats");
    }

    let result: RaceResult;
    if (!seriesMode) {
      result = heats[0]!.result;
    } else {
      const outcome = buildSeriesOutcome(roster, heats);
      const finalHeat = heats[heats.length - 1]!;
      const firstHeat = heats[0]!;
      const activeCount = outcome.standings.filter(
        (standing) => standing.status === "SURVIVED",
      ).length;
      const eliminatedCount = outcome.standings.filter(
        (standing) => standing.status === "ELIMINATED",
      ).length;
      const finishedCount = outcome.standings.filter(
        (standing) => standing.status === "FINISHED",
      ).length;
      events.push({
        tick: finalHeat.endTick,
        type: "series.end",
        data: {
          championId: outcome.champion?.participantId ?? null,
          roundsExecuted: outcome.summary.roundsExecuted,
          heatCount: outcome.summary.heatCount,
        },
      });
      result = {
        mode: input.rules.mode,
        completed: true,
        completionReason: finalHeat.result.completionReason,
        durationTicks: 0,
        durationSeconds: 0,
        countdownSeconds: input.rules.countdownSec,
        countdownTicks: firstHeat.result.countdownTicks,
        raceStartTick: firstHeat.result.raceStartTick,
        maxDurationSec: input.rules.maxDurationSec,
        frameCount: 0,
        winner: outcome.champion,
        standings: outcome.standings,
        activeCount,
        eliminatedCount,
        finishedCount,
        series: outcome.summary,
      };
    }

    const eventsBytes = serializeTraceEvents(
      { runId: traceId, simulationVersion: RACE_SIMULATION_VERSION },
      events,
    );
    const trace = await writer.finish({ eventsBytes, eventCount: events.length });
    if (!seriesMode) {
      result = {
        ...result,
        durationTicks: trace.durationTicks,
        durationSeconds: trace.durationSeconds,
        frameCount: trace.frameCount,
      };
    } else {
      result = {
        ...result,
        durationTicks: trace.durationTicks,
        durationSeconds: trace.durationSeconds,
        frameCount: trace.frameCount,
      };
    }

    return { result, trace, events, heats };
  }

  private async persistStandings(
    prisma: Pick<PrismaService, "raceParticipant">,
    result: RaceResult,
  ): Promise<void> {
    const winnerId = result.winner?.participantId ?? null;
    for (const standing of result.standings) {
      await prisma.raceParticipant.update({
        where: { id: standing.participantId },
        data: {
          placement: standing.placement,
          eliminatedTick: standing.eliminatedTick,
          isWinner: standing.participantId === winnerId,
        },
      });
    }
  }

  private async persistHeats(
    prisma: Pick<PrismaService, "simulationHeat">,
    runId: string,
    heats: readonly SeriesHeatOutcome[],
  ): Promise<void> {
    for (const heat of heats) {
      await prisma.simulationHeat.create({
        data: {
          runId,
          round: heat.round,
          heatIndex: heat.heat,
          bye: heat.bye,
          status: "COMPLETED",
          participantIdsJson: canonicalize(
            heat.participants.map((participant) => participant.participantId),
          ),
          advancedParticipantIdsJson: canonicalize([...heat.advancedParticipantIds]),
          startTick: heat.startTick,
          endTick: heat.endTick,
          countdownTicks: heat.result.countdownTicks,
          resultJson: canonicalize(heat.result),
        },
      });
    }
  }

  private async verifyStoredBundle(run: RunRow): Promise<boolean> {
    if (!run.tracePath || !run.eventsPath || !run.traceChecksum) {
      return false;
    }
    try {
      // A completed run is only reusable when its stored payload still parses;
      // corruption falls through to a fresh simulation instead of serving it.
      if (run.resultJson) {
        parseStoredJson<StoredRunResult>(run.resultJson, `result for run ${run.id}`);
      }
      const [mst, events] = await Promise.all([
        readFile(this.absolutePath(run.tracePath)),
        readFile(this.absolutePath(run.eventsPath)),
      ]);
      await verifyTraceBundle(mst, events, {
        checksum: run.traceChecksum,
        ...(run.traceBytes !== null ? { traceBytes: run.traceBytes } : {}),
      });
      return true;
    } catch {
      return false;
    }
  }

  private presentHeat(heat: HeatRow) {
    const label = `heat ${heat.round}.${heat.heatIndex} of run ${heat.runId}`;
    return {
      id: heat.id,
      runId: heat.runId,
      round: heat.round,
      heat: heat.heatIndex,
      bye: heat.bye,
      status: heat.status,
      participantIds: parseStoredIdArray(heat.participantIdsJson, `participant list for ${label}`),
      advancedParticipantIds: parseStoredIdArray(
        heat.advancedParticipantIdsJson,
        `advancement list for ${label}`,
      ),
      startTick: heat.startTick,
      endTick: heat.endTick,
      countdownTicks: heat.countdownTicks,
      result: parseStoredJson<RaceResult>(heat.resultJson, `result for ${label}`),
      createdAt: heat.createdAt,
    };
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
      eventsFileUrl: `/api/runs/${run.id}/events/raw`,
      heatsUrl: `/api/runs/${run.id}/heats`,
      track: track ? { id: track.id, name: track.name, configHash: track.configHash } : null,
      result: run.resultJson
        ? parseStoredJson<StoredRunResult>(run.resultJson, `result for run ${run.id}`)
        : null,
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

  /** Writes a file beside its destination, then renames it into place. */
  private async writeAtomic(relativePath: string, data: Uint8Array): Promise<void> {
    const target = this.absolutePath(relativePath);
    await mkdir(path.dirname(target), { recursive: true });
    const temp = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    try {
      await writeFile(temp, data);
      await rename(temp, target);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}

interface HeatRow {
  id: string;
  runId: string;
  round: number;
  heatIndex: number;
  bye: boolean;
  status: string;
  participantIdsJson: string;
  advancedParticipantIdsJson: string;
  startTick: number;
  endTick: number;
  countdownTicks: number;
  resultJson: string;
  createdAt: Date;
}
