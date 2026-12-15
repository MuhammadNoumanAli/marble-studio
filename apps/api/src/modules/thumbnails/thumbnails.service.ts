import { createHash, randomBytes } from "node:crypto";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  THUMBNAIL_HEIGHT,
  THUMBNAIL_WIDTH,
  ThumbnailConfigV1Schema,
  canonicalHash,
  canonicalize,
  createDefaultThumbnailConfig,
  type ThumbnailAssetUpload,
  type ThumbnailConfigV1,
  type ThumbnailCreate,
  type ThumbnailExport,
  type ThumbnailExportFormat,
  type ThumbnailUpdate,
} from "@marble-studio/shared-types";
import { PrismaService } from "../../prisma/prisma.service.js";
import { inspectImage } from "./image-inspect.js";

const MAX_EXPORT_BYTES = 15 * 1024 * 1024;
const MAX_ASSET_BYTES = 12 * 1024 * 1024;
const MAX_ASSET_DIMENSION = 8192;

@Injectable()
export class ThumbnailsService {
  private readonly storageRoot: string;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.storageRoot = path.resolve(config.getOrThrow<string>("STORAGE_ROOT"));
  }

  private absolutePath(relativePath: string): string {
    const root = this.storageRoot;
    const target = path.resolve(root, ...relativePath.split("/"));
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new BadRequestException("Thumbnail path escapes the storage root");
    }
    return target;
  }

  private async ensureProject(projectId: string): Promise<{ id: string; name: string }> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, name: true },
    });
    if (!project) {
      throw new NotFoundException(`Project ${projectId} was not found`);
    }
    return project;
  }

  private async ensureRaceInProject(
    projectId: string,
    raceId: string | null,
  ): Promise<{
    id: string;
    name: string;
    winner: { countryCode: string; name: string } | null;
  } | null> {
    if (!raceId) {
      return null;
    }
    const race = await this.prisma.race.findUnique({
      where: { id: raceId },
      select: {
        id: true,
        name: true,
        projectId: true,
        participants: {
          select: { countryCode: true, displayName: true, isWinner: true, placement: true },
          orderBy: [{ placement: "asc" }, { seedIndex: "asc" }],
        },
      },
    });
    if (!race || race.projectId !== projectId) {
      throw new NotFoundException(`Race ${raceId} was not found in project ${projectId}`);
    }
    const winnerRow =
      race.participants.find((entry) => entry.isWinner) ??
      race.participants.find((entry) => entry.placement === 1) ??
      null;
    return {
      id: race.id,
      name: race.name,
      winner: winnerRow
        ? { countryCode: winnerRow.countryCode, name: winnerRow.displayName }
        : null,
    };
  }

  private parseConfig(configJson: string, label: string): ThumbnailConfigV1 {
    let value: unknown;
    try {
      value = JSON.parse(configJson);
    } catch {
      throw new BadRequestException(`Stored thumbnail config for ${label} is not valid JSON`);
    }
    const parsed = ThumbnailConfigV1Schema.safeParse(value);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
      throw new BadRequestException(`Stored thumbnail config for ${label} is invalid: ${detail}`);
    }
    return parsed.data;
  }

  private toRecord(row: {
    id: string;
    projectId: string;
    raceId: string | null;
    name: string;
    width: number;
    height: number;
    configVersion: number;
    configJson: string;
    configHash: string;
    previewPath: string | null;
    exportPath: string | null;
    exportFormat: string | null;
    exportBytes: number | null;
    exportChecksum: string | null;
    exportedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    race?: { id: string; name: string } | null;
  }) {
    return {
      id: row.id,
      projectId: row.projectId,
      raceId: row.raceId,
      race: row.race ? { id: row.race.id, name: row.race.name } : null,
      name: row.name,
      width: row.width,
      height: row.height,
      configVersion: row.configVersion,
      configJson: row.configJson,
      configHash: row.configHash,
      previewPath: row.previewPath,
      exportPath: row.exportPath,
      exportFormat: row.exportFormat,
      exportBytes: row.exportBytes,
      exportChecksum: row.exportChecksum,
      exportedAt: row.exportedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      exportUrl: row.exportPath && row.exportFormat ? `/api/thumbnails/${row.id}/file` : null,
    };
  }

  private raceInclude = { select: { id: true, name: true } } as const;

  async list(projectId: string) {
    await this.ensureProject(projectId);
    const rows = await this.prisma.thumbnail.findMany({
      where: { projectId },
      orderBy: { updatedAt: "desc" },
      include: { race: this.raceInclude },
    });
    return rows.map((row) => this.toRecord(row));
  }

  async get(id: string) {
    const row = await this.prisma.thumbnail.findUnique({
      where: { id },
      include: { race: this.raceInclude },
    });
    if (!row) {
      throw new NotFoundException(`Thumbnail ${id} was not found`);
    }
    return this.toRecord(row);
  }

  async create(projectId: string, input: ThumbnailCreate) {
    const project = await this.ensureProject(projectId);
    const race = await this.ensureRaceInProject(projectId, input.raceId ?? null);
    const config: ThumbnailConfigV1 =
      input.config ??
      createDefaultThumbnailConfig({
        projectName: project.name,
        raceName: race?.name,
        winner: race?.winner ?? null,
      });
    const configJson = canonicalize(config);
    const configHash = await canonicalHash(config);
    const row = await this.prisma.thumbnail.create({
      data: {
        projectId,
        raceId: race?.id ?? null,
        name: input.name,
        width: config.canvas.width,
        height: config.canvas.height,
        configVersion: config.version,
        configJson,
        configHash,
      },
      include: { race: this.raceInclude },
    });
    return this.toRecord(row);
  }

  async update(id: string, input: ThumbnailUpdate) {
    const existing = await this.prisma.thumbnail.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Thumbnail ${id} was not found`);
    }
    if (input.raceId !== undefined) {
      await this.ensureRaceInProject(existing.projectId, input.raceId);
    }
    const data: Record<string, unknown> = {};
    if (input.name !== undefined) {
      data.name = input.name;
    }
    if (input.raceId !== undefined) {
      data.raceId = input.raceId;
    }
    let staleExportPath: string | null = null;
    if (input.config !== undefined) {
      const configJson = canonicalize(input.config);
      const configHash = await canonicalHash(input.config);
      data.configJson = configJson;
      data.configHash = configHash;
      data.configVersion = input.config.version;
      data.width = input.config.canvas.width;
      data.height = input.config.canvas.height;
      if (configHash !== existing.configHash) {
        // Any rendered export belongs to the previous config and is now stale.
        staleExportPath = existing.exportPath;
        data.exportPath = null;
        data.exportFormat = null;
        data.exportBytes = null;
        data.exportChecksum = null;
        data.exportedAt = null;
      }
    }
    const row = await this.prisma.thumbnail.update({
      where: { id },
      data,
      include: { race: this.raceInclude },
    });
    if (staleExportPath) {
      await this.removeStorageFile(staleExportPath);
    }
    return this.toRecord(row);
  }

  async remove(id: string): Promise<{ ok: true; id: string; filesRemoved: number }> {
    const existing = await this.prisma.thumbnail.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Thumbnail ${id} was not found`);
    }
    await this.prisma.thumbnail.delete({ where: { id } });
    let filesRemoved = 0;
    for (const relativePath of [existing.exportPath, existing.previewPath]) {
      if (relativePath && (await this.removeStorageFile(relativePath))) {
        filesRemoved += 1;
      }
    }
    return { ok: true, id, filesRemoved };
  }

  private async removeStorageFile(relativePath: string): Promise<boolean> {
    const target = this.absolutePath(relativePath);
    const thumbnailsRoot = path.join(this.storageRoot, "thumbnails");
    if (!target.startsWith(thumbnailsRoot + path.sep)) {
      return false;
    }
    try {
      await rm(target);
      return true;
    } catch {
      return false;
    }
  }

  async exportImage(id: string, input: ThumbnailExport) {
    const existing = await this.prisma.thumbnail.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Thumbnail ${id} was not found`);
    }
    if (input.configHash !== existing.configHash) {
      throw new ConflictException(
        "The thumbnail config changed after this image was rendered; render it again before exporting",
      );
    }
    const bytes = Buffer.from(input.dataBase64, "base64");
    if (bytes.length === 0) {
      throw new BadRequestException("Export data is empty");
    }
    if (bytes.length > MAX_EXPORT_BYTES) {
      throw new BadRequestException(
        `Export is ${bytes.length} bytes; the limit is ${MAX_EXPORT_BYTES} bytes`,
      );
    }
    const inspected = inspectImage(bytes);
    if (!inspected) {
      throw new BadRequestException("Export data is not a valid PNG or JPEG image");
    }
    const expectedFormat: ThumbnailExportFormat = inspected.format === "png" ? "png" : "jpeg";
    if (expectedFormat !== input.format) {
      throw new BadRequestException(
        `Export data is ${expectedFormat.toUpperCase()} but the request declared ${input.format.toUpperCase()}`,
      );
    }
    if (inspected.width !== THUMBNAIL_WIDTH || inspected.height !== THUMBNAIL_HEIGHT) {
      throw new BadRequestException(
        `Export is ${inspected.width}×${inspected.height}; thumbnail exports must be exactly ${THUMBNAIL_WIDTH}×${THUMBNAIL_HEIGHT}`,
      );
    }

    const extension = input.format === "png" ? "png" : "jpg";
    const relativePath = `thumbnails/${id}.${extension}`;
    const absolutePath = this.absolutePath(relativePath);
    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, bytes);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const previous = existing.exportPath;

    const row = await this.prisma.thumbnail.update({
      where: { id },
      data: {
        exportPath: relativePath,
        exportFormat: input.format,
        exportBytes: bytes.length,
        exportChecksum: checksum,
        exportedAt: new Date(),
      },
      include: { race: this.raceInclude },
    });
    if (previous && previous !== relativePath) {
      await this.removeStorageFile(previous);
    }
    return this.toRecord(row);
  }

  async resolveExport(id: string): Promise<{
    path: string;
    bytes: number;
    checksum: string;
    name: string;
    contentType: string;
  }> {
    const row = await this.prisma.thumbnail.findUnique({ where: { id } });
    if (!row) {
      throw new NotFoundException(`Thumbnail ${id} was not found`);
    }
    if (!row.exportPath || !row.exportFormat) {
      throw new NotFoundException(`Thumbnail ${id} has no exported image yet`);
    }
    const absolutePath = this.absolutePath(row.exportPath);
    let bytes: number;
    try {
      const info = await stat(absolutePath);
      if (!info.isFile()) {
        throw new NotFoundException(`Thumbnail export file for ${id} is not a file`);
      }
      bytes = info.size;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new NotFoundException(`Thumbnail export file for ${id} is missing from storage`);
    }
    const safeName =
      row.name
        .replace(/[^a-zA-Z0-9._-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60) || "thumbnail";
    const extension = row.exportFormat === "png" ? "png" : "jpg";
    return {
      path: absolutePath,
      bytes,
      checksum: row.exportChecksum ?? "",
      name: `${safeName}.${extension}`,
      contentType: row.exportFormat === "png" ? "image/png" : "image/jpeg",
    };
  }

  async uploadAsset(projectId: string, input: ThumbnailAssetUpload) {
    await this.ensureProject(projectId);
    const bytes = Buffer.from(input.dataBase64, "base64");
    if (bytes.length === 0) {
      throw new BadRequestException("Image data is empty");
    }
    if (bytes.length > MAX_ASSET_BYTES) {
      throw new BadRequestException(
        `Image is ${bytes.length} bytes; the limit is ${MAX_ASSET_BYTES} bytes`,
      );
    }
    const inspected = inspectImage(bytes);
    if (!inspected) {
      throw new BadRequestException("Image data is not a valid PNG or JPEG image");
    }
    const matchesMime =
      (input.mimeType === "image/png" && inspected.format === "png") ||
      (input.mimeType === "image/jpeg" && inspected.format === "jpeg");
    if (!matchesMime) {
      throw new BadRequestException(
        `Image data is ${inspected.format.toUpperCase()} but the request declared ${input.mimeType}`,
      );
    }
    if (inspected.width > MAX_ASSET_DIMENSION || inspected.height > MAX_ASSET_DIMENSION) {
      throw new BadRequestException(
        `Image is ${inspected.width}×${inspected.height}; the limit is ${MAX_ASSET_DIMENSION}×${MAX_ASSET_DIMENSION}`,
      );
    }

    const extension = inspected.format === "png" ? "png" : "jpg";
    const base = input.name
      .replace(/\.[a-z0-9]+$/i, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60);
    const fileName = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}-${base || "image"}.${extension}`;
    const relativePath = `media/${projectId}/${fileName}`;
    const absolutePath = this.absolutePath(relativePath);
    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, bytes);
    const checksum = createHash("sha256").update(bytes).digest("hex");

    try {
      const asset = await this.prisma.mediaAsset.create({
        data: {
          projectId,
          type: "THUMBNAIL_BG",
          name: input.name,
          relativePath,
          mimeType: input.mimeType,
          bytes: bytes.length,
          checksum,
          metadataJson: canonicalize({
            version: 1,
            image: { width: inspected.width, height: inspected.height, format: inspected.format },
            source: input.metadata?.source ?? "upload",
            ...(input.metadata?.raceId ? { raceId: input.metadata.raceId } : {}),
            ...(input.metadata?.runId ? { runId: input.metadata.runId } : {}),
            ...(input.metadata?.tick !== undefined ? { tick: input.metadata.tick } : {}),
          }),
        },
      });
      return {
        asset: {
          id: asset.id,
          projectId: asset.projectId,
          type: asset.type,
          name: asset.name,
          mimeType: asset.mimeType,
          bytes: asset.bytes,
          checksum: asset.checksum,
          width: inspected.width,
          height: inspected.height,
          source: input.metadata?.source ?? "upload",
          url: `/api/media/${asset.id}`,
        },
      };
    } catch (error) {
      await rm(absolutePath).catch(() => undefined);
      throw error;
    }
  }

  /** Validates that a stored thumbnail config still parses as its version. */
  async verifyConfig(id: string): Promise<ThumbnailConfigV1> {
    const row = await this.prisma.thumbnail.findUnique({ where: { id } });
    if (!row) {
      throw new NotFoundException(`Thumbnail ${id} was not found`);
    }
    return this.parseConfig(row.configJson, id);
  }
}
