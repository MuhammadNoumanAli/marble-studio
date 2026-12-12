import { Module } from "@nestjs/common";
import { ObstaclesController } from "./obstacles.controller.js";

@Module({
  controllers: [ObstaclesController],
})
export class ObstaclesModule {}
