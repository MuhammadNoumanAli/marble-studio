import { Injectable, NotFoundException } from "@nestjs/common";
import {
  canonicalHash,
  canonicalize,
  type TrackCreate,
  type TrackUpdate,
} from "@marble-studio/shared-types";
import { PrismaService } from "../../prisma/prisma.service.js";

@Injectable()
export class TracksService {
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

  private async ensureTrack(id: string): Promise<void> {
    const track = await this.prisma.track.findUnique({ where: { id }, select: { id: true } });
    if (!track) {
      throw new NotFoundException(`Track ${id} was not found`);
    }
  }

  async listForProject(projectId: string) {
    await this.ensureProject(projectId);
    return this.prisma.track.findMany({
      where: { projectId },
      orderBy: { updatedAt: "desc" },
      include: { _count: { select: { races: true } } },
    });
  }

  async get(id: string) {
    const track = await this.prisma.track.findUnique({
      where: { id },
      include: {
        project: { select: { id: true, name: true } },
        _count: { select: { races: true } },
      },
    });
    if (!track) {
      throw new NotFoundException(`Track ${id} was not found`);
    }
    return track;
  }

  async create(projectId: string, input: TrackCreate) {
    await this.ensureProject(projectId);

    const config = input.config ?? { version: 1, segments: [], obstacles: [] };

    return this.prisma.track.create({
      data: {
        projectId,
        name: input.name,
        description: input.description,
        configJson: canonicalize(config),
        configHash: await canonicalHash(config),
      },
      include: { _count: { select: { races: true } } },
    });
  }

  async update(id: string, input: TrackUpdate) {
    await this.ensureTrack(id);

    const data: {
      name?: string;
      description?: string;
      configJson?: string;
      configHash?: string;
    } = {};

    if (input.name !== undefined) {
      data.name = input.name;
    }
    if (input.description !== undefined) {
      data.description = input.description;
    }
    if (input.config !== undefined) {
      data.configJson = canonicalize(input.config);
      data.configHash = await canonicalHash(input.config);
    }

    return this.prisma.track.update({
      where: { id },
      data,
      include: { _count: { select: { races: true } } },
    });
  }

  async remove(id: string): Promise<{ id: string }> {
    await this.ensureTrack(id);
    await this.prisma.track.delete({ where: { id } });
    return { id };
  }
}
