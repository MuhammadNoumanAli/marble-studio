import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import type { Request } from "express";
import { RenderJobsService } from "./render-jobs.service.js";

/** Protects `/api/internal/jobs/*` worker-control routes with `WORKER_API_TOKEN`. */
@Injectable()
export class WorkerTokenGuard implements CanActivate {
  constructor(private readonly jobs: RenderJobsService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    this.jobs.assertWorkerToken(request.headers["x-worker-token"] as string | undefined);
    return true;
  }
}
