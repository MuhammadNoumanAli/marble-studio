import { Module } from "@nestjs/common";
import { ThumbnailsController } from "./thumbnails.controller.js";
import { ThumbnailsService } from "./thumbnails.service.js";

@Module({
  controllers: [ThumbnailsController],
  providers: [ThumbnailsService],
})
export class ThumbnailsModule {}
