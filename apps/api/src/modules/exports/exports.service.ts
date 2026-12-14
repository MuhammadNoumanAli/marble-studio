import { rm } from "node:fs/promises";
import path from "node:path";
import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "../../prisma/prisma.service.js";

export interface ExportListRecord {
  id: string;
  renderJobId: string;
  raceId: string;
  raceName: string;
  projectId: string;
  projectName: string;
  relativePath: string;
  format: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  bytes: number;
  checksum: string;
  createdAt: Date;
  downloadUrl: string;
}

@Injectable()
export class ExportsService {
  private readonly logger = new Logger(ExportsService.name);
  private readonly storageRoot: string;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.storageRoot = path.resolve(config.getOrThrow<string>("STORAGE_ROOT"));
  }

  async list(projectId?: string): Promise<{
    exports: ExportListRecord[];
    totals: { count: number; bytes: number };
  }> {
    const where = projectId ? { race: { projectId } } : undefined;
    const [rows, aggregate] = await Promise.all([
      this.prisma.videoExport.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: 200,
        include: {
          race: {
            select: {
              id: true,
              name: true,
              projectId: true,
              project: { select: { id: true, name: true } },
            },
          },
        },
      }),
      this.prisma.videoExport.aggregate({
        where,
        _count: { _all: true },
        _sum: { bytes: true },
      }),
    ]);
    return {
      exports: rows.map((row) => ({
        id: row.id,
        renderJobId: row.renderJobId,
        raceId: row.raceId,
        raceName: row.race.name,
        projectId: row.race.projectId,
        projectName: row.race.project.name,
        relativePath: row.relativePath,
        format: row.format,
        width: row.width,
        height: row.height,
        fps: row.fps,
        durationSec: row.durationSec,
        bytes: row.bytes,
        checksum: row.checksum,
        createdAt: row.createdAt,
        downloadUrl: `/api/render-jobs/${row.renderJobId}/download`,
      })),
      totals: {
        count: aggregate._count._all,
        bytes: aggregate._sum.bytes ?? 0,
      },
    };
  }

  async remove(id: string): Promise<{ ok: true; id: string; fileRemoved: boolean }> {
    const row = await this.prisma.videoExport.findUnique({ where: { id } });
    if (!row) {
      throw new NotFoundException(`Video export ${id} was not found`);
    }
    const exportsRoot = path.join(this.storageRoot, "exports");
    const target = path.resolve(this.storageRoot, ...row.relativePath.split("/"));
    if (!target.startsWith(exportsRoot + path.sep)) {
      throw new BadRequestException("Export path is outside the exports directory");
    }
    await this.prisma.videoExport.delete({ where: { id } });
    let fileRemoved = false;
    try {
      await rm(target);
      fileRemoved = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.logger.warn(
          `Export ${id} was deleted from the database but its file could not be removed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return { ok: true, id, fileRemoved };
  }
}
