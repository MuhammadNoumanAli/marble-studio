import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from "@nestjs/common";
import {
  IdSchema,
  YoutubeUploadCreateSchema,
  YoutubeUploadReconcileSchema,
  YoutubeUploadUpdateSchema,
  type YoutubeUploadCreate,
  type YoutubeUploadReconcile,
  type YoutubeUploadUpdate,
} from "@marble-studio/shared-types";
import type { Response } from "express";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe.js";
import { YoutubeService } from "./youtube.service.js";

@Controller()
export class YoutubeController {
  constructor(private readonly youtube: YoutubeService) {}

  @Get("youtube/connect")
  connect() {
    return this.youtube.connect();
  }

  @Get("youtube/oauth/callback")
  async callback(
    @Query() query: Record<string, unknown>,
    @Res() response: Response,
  ): Promise<void> {
    const target = await this.youtube.handleOAuthCallback({
      code: typeof query.code === "string" ? query.code : undefined,
      state: typeof query.state === "string" ? query.state : undefined,
      error: typeof query.error === "string" ? query.error : undefined,
    });
    response.redirect(302, target);
  }

  @Get("youtube/accounts")
  listAccounts() {
    return this.youtube.listAccounts();
  }

  @Delete("youtube/accounts/:id")
  disconnect(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.youtube.disconnectAccount(id);
  }

  @Get("uploads")
  listUploads() {
    return this.youtube.listUploads();
  }

  @Post("uploads")
  createUpload(@Body(new ZodValidationPipe(YoutubeUploadCreateSchema)) body: YoutubeUploadCreate) {
    return this.youtube.createUpload(body);
  }

  @Get("uploads/:id")
  getUpload(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.youtube.getUpload(id);
  }

  @Patch("uploads/:id")
  updateUpload(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Body(new ZodValidationPipe(YoutubeUploadUpdateSchema)) body: YoutubeUploadUpdate,
  ) {
    return this.youtube.updateUpload(id, body);
  }

  @Post("uploads/:id/approve")
  @HttpCode(200)
  approveUpload(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.youtube.approveUpload(id);
  }

  @Post("uploads/:id/cancel")
  @HttpCode(200)
  cancelUpload(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.youtube.cancelUpload(id);
  }

  @Post("uploads/:id/reconcile")
  @HttpCode(200)
  reconcileUpload(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Body(new ZodValidationPipe(YoutubeUploadReconcileSchema)) _body: YoutubeUploadReconcile,
  ) {
    return this.youtube.reconcileUpload(id);
  }
}
