import { Body, Controller, Get, Param, Post, Res, StreamableFile } from "@nestjs/common";
import { GlbUploadSchema, IdSchema, type GlbUpload } from "@marble-studio/shared-types";
import type { Response } from "express";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe.js";
import { MediaService } from "./media.service.js";

@Controller()
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @Post("projects/:projectId/media/glb")
  uploadGlb(
    @Param("projectId", new ZodValidationPipe(IdSchema)) projectId: string,
    @Body(new ZodValidationPipe(GlbUploadSchema)) body: GlbUpload,
  ) {
    return this.media.uploadGlb(projectId, body);
  }

  @Get("media/:id")
  async download(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const file = await this.media.resolve(id);
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]+/g, "-") || "model.glb";
    response.setHeader("Content-Type", file.mimeType);
    response.setHeader("Content-Length", String(file.bytes));
    response.setHeader("Content-Disposition", `inline; filename="${safeName}"`);
    return new StreamableFile(this.media.stream(file));
  }
}
