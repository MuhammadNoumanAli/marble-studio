import { Module } from "@nestjs/common";
import { AudioCatalogService } from "./audio-catalog.service.js";
import { AudioController } from "./audio.controller.js";

@Module({
  controllers: [AudioController],
  providers: [AudioCatalogService],
  exports: [AudioCatalogService],
})
export class AudioModule {}
