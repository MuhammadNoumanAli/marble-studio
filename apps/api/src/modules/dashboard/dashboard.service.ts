import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "../../prisma/prisma.service.js";
import { directorySize } from "../../storage/directory-size.js";

export interface DashboardSummary {
  counts: {
    projects: number;
    races: number;
    completedVideos: number;
    queuedRenderJobs: number;
    activeRenderJobs: number;
    failedRenderJobs: number;
    publishedUploads: number;
  };
  storage: {
    totalBytes: number;
    exportBytes: number;
  };
  recentProjects: Array<{
    id: string;
    name: string;
    status: string;
    updatedAt: Date;
    _count: { races: number; tracks: number };
  }>;
  recentExports: Array<{
    id: string;
    relativePath: string;
    bytes: number;
    createdAt: Date;
    race: { id: string; name: string; projectId: string; project: { name: string } };
  }>;
}

@Injectable()
export class DashboardService {
  private readonly storageRoot: string;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.storageRoot = config.getOrThrow<string>("STORAGE_ROOT");
  }

  async getSummary(): Promise<DashboardSummary> {
    const [
      projects,
      races,
      completedVideos,
      queuedRenderJobs,
      activeRenderJobs,
      failedRenderJobs,
      publishedUploads,
      exportAggregate,
      recentProjects,
      recentExports,
      totalBytes,
    ] = await Promise.all([
      this.prisma.project.count(),
      this.prisma.race.count(),
      this.prisma.videoExport.count(),
      this.prisma.renderJob.count({ where: { status: "QUEUED" } }),
      this.prisma.renderJob.count({
        where: { status: { in: ["PREPARING", "RENDERING", "MUXING"] } },
      }),
      this.prisma.renderJob.count({ where: { status: "FAILED" } }),
      this.prisma.youTubeUpload.count({ where: { status: { in: ["PUBLISHED", "SCHEDULED"] } } }),
      this.prisma.videoExport.aggregate({ _sum: { bytes: true } }),
      this.prisma.project.findMany({
        take: 5,
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          name: true,
          status: true,
          updatedAt: true,
          _count: { select: { races: true, tracks: true } },
        },
      }),
      this.prisma.videoExport.findMany({
        take: 5,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          relativePath: true,
          bytes: true,
          createdAt: true,
          race: {
            select: {
              id: true,
              name: true,
              projectId: true,
              project: { select: { name: true } },
            },
          },
        },
      }),
      directorySize(this.storageRoot),
    ]);

    return {
      counts: {
        projects,
        races,
        completedVideos,
        queuedRenderJobs,
        activeRenderJobs,
        failedRenderJobs,
        publishedUploads,
      },
      storage: {
        totalBytes,
        exportBytes: exportAggregate._sum.bytes ?? 0,
      },
      recentProjects,
      recentExports,
    };
  }
}
