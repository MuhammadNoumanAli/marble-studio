import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  canonicalize,
  formatGlbIssues,
  validateGlb,
  type GlbUpload,
} from "@marble-studio/shared-types";
import { PrismaService } from "../../prisma/prisma.service.js";

export interface ResolvedMediaFile {
  absolutePath: string;
  name: string;
  mimeType: string;
  bytes: number;
}

@Injectable()
export class MediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private storageRoot(): string {
    return path.resolve(this.config.getOrThrow<string>("STORAGE_ROOT"));
  }

  private absolutePath(relativePath: string): string {
    const root = this.storageRoot();
    const target = path.resolve(root, ...relativePath.split("/"));
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new NotFoundException("Media path escapes the storage root");
    }
    return target;
  }

  private async ensureProject(projectId: string): Promise<void> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true },
    });
    if (!project) {
      throw new NotFoundException(`Project ${projectId} was not found`);
    }
  }

  /**
   * Accepts a base64 GLB, validates the container and triangle bounds, then
   * writes it under the configured storage root. Invalid files never reach the
   * disk, and the validation report is returned with the saved asset.
   */
  async uploadGlb(projectId: string, input: GlbUpload) {
    await this.ensureProject(projectId);
    if (input.dataBase64.length % 4 !== 0) {
      throw new BadRequestException({
        statusCode: 400,
        error: "Bad Request",
        message: "Model data is not valid base64",
      });
    }
    const bytes = Buffer.from(input.dataBase64, "base64");
    if (bytes.length === 0) {
      throw new BadRequestException({
        statusCode: 400,
        error: "Bad Request",
        message: "Model data is empty",
      });
    }

    const report = validateGlb(bytes);
    if (!report.valid) {
      throw new BadRequestException({
        statusCode: 400,
        error: "Bad Request",
        message: `GLB validation failed: ${formatGlbIssues(report)}`,
        errors: report.issues
          .filter((entry) => entry.severity === "error")
          .map((entry) => ({
            path: entry.path,
            code: "glb",
            message: entry.message,
          })),
      });
    }

    const base = input.name
      .replace(/\.glb$/i, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60);
    const fileName = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}-${base || "model"}.glb`;
    const relativePath = `media/${projectId}/${fileName}`;
    const absolutePath = this.absolutePath(relativePath);

    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, bytes);

    try {
      const mediaAsset = await this.prisma.mediaAsset.create({
        data: {
          projectId,
          type: "MODEL",
          name: input.name,
          relativePath,
          mimeType: "model/gltf-binary",
          bytes: bytes.length,
          checksum: createHash("sha256").update(bytes).digest("hex"),
          metadataJson: canonicalize({
            version: 1,
            glb: {
              triangleCount: report.triangleCount,
              meshCount: report.meshCount,
              primitiveCount: report.primitiveCount,
              bounds: report.bounds,
            },
          }),
        },
      });
      return { mediaAsset, report };
    } catch (error) {
      await unlink(absolutePath).catch(() => undefined);
      throw error;
    }
  }

  async resolve(id: string): Promise<ResolvedMediaFile> {
    const asset = await this.prisma.mediaAsset.findUnique({ where: { id } });
    if (!asset) {
      throw new NotFoundException(`Media asset ${id} was not found`);
    }
    const absolutePath = this.absolutePath(asset.relativePath);
    try {
      const info = await stat(absolutePath);
      if (!info.isFile()) {
        throw new NotFoundException(`Media asset ${id} is not a file`);
      }
      return {
        absolutePath,
        name: asset.name,
        mimeType: asset.mimeType,
        bytes: info.size,
      };
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new NotFoundException(`Media file for asset ${id} is missing from storage`);
    }
  }

  stream(file: ResolvedMediaFile): ReturnType<typeof createReadStream> {
    return createReadStream(file.absolutePath);
  }
}
