import { Injectable, NotFoundException } from "@nestjs/common";
import type { ProjectCreate, ProjectUpdate } from "@marble-studio/shared-types";
import { PrismaService } from "../../prisma/prisma.service.js";

const projectSummarySelect = {
  id: true,
  name: true,
  description: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { races: true, tracks: true, thumbnails: true } },
} as const;

@Injectable()
export class ProjectsService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.project.findMany({
      orderBy: { updatedAt: "desc" },
      select: projectSummarySelect,
    });
  }

  async get(id: string) {
    const project = await this.prisma.project.findUnique({
      where: { id },
      select: projectSummarySelect,
    });
    if (!project) {
      throw new NotFoundException(`Project ${id} was not found`);
    }
    return project;
  }

  async create(input: ProjectCreate) {
    return this.prisma.project.create({
      data: {
        name: input.name,
        description: input.description,
        status: input.status,
      },
      select: projectSummarySelect,
    });
  }

  async update(id: string, input: ProjectUpdate) {
    await this.get(id);
    return this.prisma.project.update({
      where: { id },
      data: input,
      select: projectSummarySelect,
    });
  }

  async remove(id: string): Promise<{ id: string }> {
    await this.get(id);
    await this.prisma.project.delete({ where: { id } });
    return { id };
  }
}
