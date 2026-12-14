import { Body, Controller, Param, Post, UseGuards } from "@nestjs/common";
import {
  IdSchema,
  RenderClaimSchema,
  RenderHeartbeatSchema,
  RenderJobLogSchema,
  RenderWorkerStatusSchema,
  type RenderClaim,
  type RenderHeartbeat,
  type RenderJobLog,
  type RenderWorkerStatus,
} from "@marble-studio/shared-types";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe.js";
import { RenderJobsService } from "./render-jobs.service.js";
import { WorkerTokenGuard } from "./worker-token.guard.js";

@Controller("internal/jobs")
@UseGuards(WorkerTokenGuard)
export class InternalJobsController {
  constructor(private readonly jobs: RenderJobsService) {}

  @Post("claim")
  claim(@Body(new ZodValidationPipe(RenderClaimSchema)) body: RenderClaim) {
    return this.jobs.claim(body);
  }

  @Post(":id/heartbeat")
  heartbeat(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Body(new ZodValidationPipe(RenderHeartbeatSchema)) body: RenderHeartbeat,
  ) {
    return this.jobs.heartbeat(id, body);
  }

  @Post(":id/status")
  status(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Body(new ZodValidationPipe(RenderWorkerStatusSchema)) body: RenderWorkerStatus,
  ) {
    return this.jobs.updateStatus(id, body);
  }

  @Post(":id/log")
  log(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Body(new ZodValidationPipe(RenderJobLogSchema)) body: RenderJobLog,
  ) {
    return this.jobs.appendLog(id, body);
  }
}
