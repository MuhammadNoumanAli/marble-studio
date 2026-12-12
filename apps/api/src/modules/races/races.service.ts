import { randomBytes } from "node:crypto";
import { Injectable, NotFoundException } from "@nestjs/common";
import {
  canonicalHash,
  canonicalize,
  type RaceCreate,
  type RaceUpdate,
} from "@marble-studio/shared-types";
import { PrismaService } from "../../prisma/prisma.service.js";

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

    const seed = input.seed ?? randomBytes(8).toString("hex");
    const config = input.config ?? { version: 1, raceType: input.raceType };

    return this.prisma.race.create({
      data: {
        projectId,
        name: input.name,
        description: input.description,
        raceType: input.raceType,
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
    await this.ensureRace(id);

    const data: {
      name?: string;
      description?: string;
      raceType?: string;
      status?: string;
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
}
