import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Req,
  Res,
  StreamableFile,
} from "@nestjs/common";
import {
  IdSchema,
  ThumbnailAssetUploadSchema,
  ThumbnailCreateSchema,
  ThumbnailExportSchema,
  ThumbnailUpdateSchema,
  type ThumbnailAssetUpload,
  type ThumbnailCreate,
  type ThumbnailExport,
  type ThumbnailUpdate,
} from "@marble-studio/shared-types";
import type { Request, Response } from "express";
import { serveResolvedFile } from "../../common/http/file-response.js";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe.js";
import { ThumbnailsService } from "./thumbnails.service.js";

@Controller()
export class ThumbnailsController {
  constructor(private readonly thumbnails: ThumbnailsService) {}

  @Get("projects/:projectId/thumbnails")
  list(@Param("projectId", new ZodValidationPipe(IdSchema)) projectId: string) {
    return this.thumbnails.list(projectId);
  }

  @Post("projects/:projectId/thumbnails")
  create(
    @Param("projectId", new ZodValidationPipe(IdSchema)) projectId: string,
    @Body(new ZodValidationPipe(ThumbnailCreateSchema)) body: ThumbnailCreate,
  ) {
    return this.thumbnails.create(projectId, body);
  }

  @Post("projects/:projectId/thumbnails/assets")
  uploadAsset(
    @Param("projectId", new ZodValidationPipe(IdSchema)) projectId: string,
    @Body(new ZodValidationPipe(ThumbnailAssetUploadSchema)) body: ThumbnailAssetUpload,
  ) {
    return this.thumbnails.uploadAsset(projectId, body);
  }

  @Get("thumbnails/:id")
  get(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.thumbnails.get(id);
  }

  @Patch("thumbnails/:id")
  update(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Body(new ZodValidationPipe(ThumbnailUpdateSchema)) body: ThumbnailUpdate,
  ) {
    return this.thumbnails.update(id, body);
  }

  @Delete("thumbnails/:id")
  remove(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.thumbnails.remove(id);
  }

  @Post("thumbnails/:id/export")
  exportImage(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Body(new ZodValidationPipe(ThumbnailExportSchema)) body: ThumbnailExport,
  ) {
    return this.thumbnails.exportImage(id, body);
  }

  @Get("thumbnails/:id/file")
  async download(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const file = await this.thumbnails.resolveExport(id);
    response.setHeader("X-Thumbnail-Checksum", file.checksum);
    const stream = serveResolvedFile(
      {
        path: file.path,
        bytes: file.bytes,
        checksum: file.checksum,
        name: file.name,
        contentType: file.contentType,
      },
      request,
      response,
      {
        contentType: file.contentType,
        disposition: `inline; filename="${file.name}"`,
      },
    );
    return stream ?? new StreamableFile(Buffer.from(""));
  }
}
