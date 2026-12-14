import { Controller, Get, Head, Param, Req, Res, StreamableFile } from "@nestjs/common";
import type { Request, Response } from "express";
import { serveResolvedFile } from "../../common/http/file-response.js";
import { AudioCatalogService } from "./audio-catalog.service.js";

@Controller("audio")
export class AudioController {
  constructor(private readonly catalog: AudioCatalogService) {}

  @Get("assets")
  list() {
    return this.catalog.catalog();
  }

  @Get("assets/:id/file")
  async file(
    @Param("id") id: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const file = await this.catalog.resolveAssetFile(id);
    const stream = serveResolvedFile(file, request, response, {
      contentType: file.contentType ?? "application/octet-stream",
    });
    if (!stream) {
      return new StreamableFile(Buffer.from(""));
    }
    return stream;
  }

  @Head("assets/:id/file")
  async headFile(
    @Param("id") id: string,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const file = await this.catalog.resolveAssetFile(id);
    serveResolvedFile(file, request, response, {
      contentType: file.contentType ?? "application/octet-stream",
    });
    response.end();
  }
}
