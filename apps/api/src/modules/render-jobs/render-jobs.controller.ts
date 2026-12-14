import {
  Body,
  Controller,
  Get,
  Head,
  Param,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { RenderJobCreateSchema, type RenderJobCreate } from "@marble-studio/shared-types";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe.js";
import { serveResolvedFile } from "../../common/http/file-response.js";
import { IdSchema } from "@marble-studio/shared-types";
import { RenderJobsService } from "./render-jobs.service.js";

@Controller()
export class RenderJobsController {
  constructor(private readonly jobs: RenderJobsService) {}

  @Post("races/:raceId/render-jobs")
  create(
    @Param("raceId", new ZodValidationPipe(IdSchema)) raceId: string,
    @Body(new ZodValidationPipe(RenderJobCreateSchema)) body: RenderJobCreate,
  ) {
    return this.jobs.create(raceId, body);
  }

  @Get("render-jobs")
  list(@Query("raceId") raceId?: string) {
    return this.jobs.list(raceId || undefined);
  }

  @Get("render-jobs/:id")
  get(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.jobs.get(id);
  }

  @Post("render-jobs/:id/cancel")
  cancel(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.jobs.cancel(id);
  }

  @Get("render-jobs/:id/logs")
  async logs(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const file = await this.jobs.logs(id);
    const stream = serveResolvedFile(file, request, response, {
      contentType: "text/plain; charset=utf-8",
      disposition: `attachment; filename="${file.name}"`,
    });
    if (!stream) {
      return new StreamableFile(Buffer.from(""));
    }
    return stream;
  }

  @Get("render-jobs/:id/download")
  async download(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const file = await this.jobs.download(id);
    const stream = serveResolvedFile(file, request, response, {
      contentType: "video/mp4",
      disposition: `attachment; filename="${file.name}"`,
      checksumHeader: true,
    });
    if (!stream) {
      return new StreamableFile(Buffer.from(""));
    }
    return stream;
  }
}

@Controller()
export class RenderPageController {
  constructor(private readonly jobs: RenderJobsService) {}

  @Get("internal/jobs/:id/trace")
  async trace(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Query("token") queryToken: string | undefined,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const token = (request.headers["x-render-token"] as string | undefined) ?? queryToken;
    const file = await this.jobs.resolveJobFile(id, token, "trace");
    const stream = serveResolvedFile(file, request, response, {
      contentType: "application/octet-stream",
      checksumHeader: true,
    });
    if (!stream) {
      return new StreamableFile(Buffer.from(""));
    }
    return stream;
  }

  @Head("internal/jobs/:id/trace")
  async headTrace(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Query("token") queryToken: string | undefined,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const token = (request.headers["x-render-token"] as string | undefined) ?? queryToken;
    const file = await this.jobs.resolveJobFile(id, token, "trace");
    serveResolvedFile(file, request, response, {
      contentType: "application/octet-stream",
      checksumHeader: true,
    });
    response.end();
  }

  @Get("internal/jobs/:id/events")
  async events(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Query("token") queryToken: string | undefined,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const token = (request.headers["x-render-token"] as string | undefined) ?? queryToken;
    const file = await this.jobs.resolveJobFile(id, token, "events");
    const stream = serveResolvedFile(file, request, response, {
      contentType: "application/x-ndjson; charset=utf-8",
      checksumHeader: true,
    });
    if (!stream) {
      return new StreamableFile(Buffer.from(""));
    }
    return stream;
  }
}
