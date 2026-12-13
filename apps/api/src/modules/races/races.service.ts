import { randomBytes } from "node:crypto";
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import {
  canonicalHash,
  canonicalize,
  getCountry,
  MarbleMaterialSchema,
  type MarbleMaterial,
  type RaceCreate,
  type RaceParticipantsReplace,
  type RaceUpdate,
} from "@marble-studio/shared-types";
import { getRaceTemplate, raceTemplateConfig } from "@marble-studio/race-engine";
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
  placement: number | null;
  eliminatedTick: number | null;
  isWinner: boolean;
}

function readMaterial(appearanceJson: string): MarbleMaterial {
  try {
    const parsed: unknown = JSON.parse(appearanceJson);
    if (parsed && typeof parsed === "object" && "material" in parsed) {
      const result = MarbleMaterialSchema.safeParse((parsed as { material?: unknown }).material);
      if (result.success) {
        return result.data;
      }
    }
  } catch {
    // Fall through to the default; a malformed snapshot must not break reads.
  }
  return "glass";
}

function toParticipant(row: ParticipantRow) {
  return {
    id: row.id,
    countryCode: row.countryCode,
    displayName: row.displayName,
    seedIndex: row.seedIndex,
    marbleSize: row.marbleSize,
    marbleMass: row.marbleMass,
    colorPrimary: row.colorPrimary,
    colorSecondary: row.colorSecondary,
    material: readMaterial(row.appearanceJson),
    placement: row.placement,
    eliminatedTick: row.eliminatedTick,
    isWinner: row.isWinner,
  };
}

@Injectable()
export class RacesService {
  constructor(private readonly prisma: PrismaService) {}

  private async ensureProject(projectId: string): Promise<void> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true },
    });
    if (!project) {
      throw new NotFoundException(`Project ${projectId} was not found`);
    }
  }

  private async ensureRace(id: string): Promise<void> {
    const race = await this.prisma.race.findUnique({ where: { id }, select: { id: true } });
    if (!race) {
      throw new NotFoundException(`Race ${id} was not found`);
    }
  }

  private async ensureProjectTrack(projectId: string, trackId: string): Promise<void> {
    const track = await this.prisma.track.findUnique({
      where: { id: trackId },
      select: { id: true, projectId: true },
    });
    if (!track || track.projectId !== projectId) {
      throw new NotFoundException(`Track ${trackId} was not found in this project`);
    }
  }

  async listForProject(projectId: string) {
    await this.ensureProject(projectId);
    return this.prisma.race.findMany({
      where: { projectId },
      orderBy: { updatedAt: "desc" },
      include: {
        track: { select: { id: true, name: true } },
        _count: { select: { participants: true, simulationRuns: true, renderJobs: true } },
      },
    });
  }

  async get(id: string) {
    const race = await this.prisma.race.findUnique({
      where: { id },
      include: {
        project: { select: { id: true, name: true } },
        track: { select: { id: true, name: true } },
        _count: { select: { participants: true, simulationRuns: true, renderJobs: true } },
      },
    });
    if (!race) {
      throw new NotFoundException(`Race ${id} was not found`);
    }
    return race;
  }

  async create(projectId: string, input: RaceCreate) {
    await this.ensureProject(projectId);

    const template = input.templateKey ? getRaceTemplate(input.templateKey) : null;
    if (input.templateKey && !template) {
      throw new BadRequestException({
        statusCode: 400,
        error: "Bad Request",
        message: `Unknown race template "${input.templateKey}"`,
      });
    }
    if (input.trackId) {
      await this.ensureProjectTrack(projectId, input.trackId);
    }

    const seed = input.seed ?? randomBytes(8).toString("hex");
    const raceType = template?.mode ?? input.raceType;
    const config: Record<string, unknown> = {
      ...(template ? raceTemplateConfig(template) : {}),
      ...(input.config ?? {}),
      version: 1,
      raceType,
      ...(template ? { templateKey: template.key } : {}),
    };

    return this.prisma.race.create({
      data: {
        projectId,
        trackId: input.trackId ?? null,
        name: input.name,
        description: input.description,
        raceType,
        seed,
        configJson: canonicalize(config),
        configHash: await canonicalHash(config),
      },
      include: {
        track: { select: { id: true, name: true } },
        _count: { select: { participants: true, simulationRuns: true, renderJobs: true } },
      },
    });
  }

  async update(id: string, input: RaceUpdate) {
    const existing = await this.prisma.race.findUnique({
      where: { id },
      select: { id: true, projectId: true },
    });
    if (!existing) {
      throw new NotFoundException(`Race ${id} was not found`);
    }
    if (input.trackId !== undefined && input.trackId !== null) {
      await this.ensureProjectTrack(existing.projectId, input.trackId);
    }

    const data: {
      name?: string;
      description?: string;
      raceType?: string;
      status?: string;
      trackId?: string | null;
      configJson?: string;
      configHash?: string;
    } = {};

    if (input.name !== undefined) {
      data.name = input.name;
    }
    if (input.description !== undefined) {
      data.description = input.description;
    }
    if (input.raceType !== undefined) {
      data.raceType = input.raceType;
    }
    if (input.status !== undefined) {
      data.status = input.status;
    }
    if (input.trackId !== undefined) {
      data.trackId = input.trackId;
    }
    if (input.config !== undefined) {
      data.configJson = canonicalize(input.config);
      data.configHash = await canonicalHash(input.config);
    }

    return this.prisma.race.update({
      where: { id },
      data,
      include: {
        track: { select: { id: true, name: true } },
        _count: { select: { participants: true, simulationRuns: true, renderJobs: true } },
      },
    });
  }

  async remove(id: string): Promise<{ id: string }> {
    await this.ensureRace(id);
    await this.prisma.race.delete({ where: { id } });
    return { id };
  }

  async listParticipants(raceId: string) {
    await this.ensureRace(raceId);
    const rows = await this.prisma.raceParticipant.findMany({
      where: { raceId },
      orderBy: { seedIndex: "asc" },
    });
    return rows.map(toParticipant);
  }

  /**
   * Replaces the whole participant list in one transaction. Order defines
   * `seedIndex`; the race config and its hash are rewritten so a saved race
   * carries the exact appearance snapshot. Count limits are enforced by
   * `RaceParticipantsReplaceSchema` and are never applied by truncation.
   */
  async replaceParticipants(raceId: string, input: RaceParticipantsReplace) {
    const race = await this.prisma.race.findUnique({
      where: { id: raceId },
      select: { id: true, raceType: true, seed: true, configJson: true },
    });
    if (!race) {
      throw new NotFoundException(`Race ${raceId} was not found`);
    }

    const rows = input.participants.map((participant, seedIndex) => {
      const country = getCountry(participant.countryCode);
      return {
        raceId,
        countryCode: participant.countryCode,
        displayName: participant.displayName ?? country.name,
        seedIndex,
        marbleSize: participant.marbleSize,
        marbleMass: participant.marbleMass,
        colorPrimary: participant.colorPrimary,
        colorSecondary: participant.colorSecondary,
        appearanceJson: canonicalize({ version: 1, material: participant.material }),
        startPositionJson: canonicalize({}),
      };
    });

    let existingConfig: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(race.configJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        existingConfig = parsed as Record<string, unknown>;
      }
    } catch {
      // A malformed draft config is replaced by a clean V1 document below.
    }

    const config: Record<string, unknown> = {
      ...existingConfig,
      version: 1,
      raceType: race.raceType,
      randomSeed: race.seed,
      participants: rows.map((row) => ({
        countryCode: row.countryCode,
        displayName: row.displayName,
        seedIndex: row.seedIndex,
        marbleSize: row.marbleSize,
        marbleMass: row.marbleMass,
        colorPrimary: row.colorPrimary,
        colorSecondary: row.colorSecondary,
        material: input.participants[row.seedIndex]?.material ?? "glass",
      })),
    };

    const configHash = await canonicalHash(config);
    const configJson = canonicalize(config);

    const saved = await this.prisma.$transaction(async (transaction) => {
      await transaction.raceParticipant.deleteMany({ where: { raceId } });
      await transaction.raceParticipant.createMany({ data: rows });
      await transaction.race.update({
        where: { id: raceId },
        data: {
          participantCount: rows.length,
          configJson,
          configHash,
        },
      });
      return transaction.raceParticipant.findMany({
        where: { raceId },
        orderBy: { seedIndex: "asc" },
      });
    });

    return {
      participantCount: rows.length,
      configHash,
      participants: saved.map(toParticipant),
    };
  }
}
