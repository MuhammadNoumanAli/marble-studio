import { Module } from "@nestjs/common";
import { AudioModule } from "../audio/audio.module.js";
import { RealtimeModule } from "../realtime/realtime.module.js";
import { InternalJobsController } from "./internal-jobs.controller.js";
import { RenderJobsController, RenderPageController } from "./render-jobs.controller.js";
import { RenderJobsService } from "./render-jobs.service.js";
import { WorkerTokenGuard } from "./worker-token.guard.js";

@Module({
  imports: [RealtimeModule, AudioModule],
  controllers: [RenderJobsController, RenderPageController, InternalJobsController],
  providers: [RenderJobsService, WorkerTokenGuard],
  exports: [RenderJobsService],
})
export class RenderJobsModule {}
