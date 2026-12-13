import { Controller, Get, Param, Post, Body, Res, StreamableFile } from "@nestjs/common";
import { IdSchema, RaceSimulateSchema, type RaceSimulate } from "@marble-studio/shared-types";
import type { Response } from "express";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe.js";
import { SimulationService } from "./simulation.service.js";

@Controller()
export class SimulationController {
  constructor(private readonly simulation: SimulationService) {}

  @Post("races/:raceId/simulate")
  simulate(
    @Param("raceId", new ZodValidationPipe(IdSchema)) raceId: string,
    @Body(new ZodValidationPipe(RaceSimulateSchema)) body: RaceSimulate,
  ) {
    return this.simulation.simulate(raceId, body);
  }

  @Get("races/:raceId/runs")
  listRuns(@Param("raceId", new ZodValidationPipe(IdSchema)) raceId: string) {
    return this.simulation.listRuns(raceId);
  }

  @Get("runs/:id")
  getRun(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.simulation.getRun(id);
  }

  @Get("runs/:id/events")
  getEvents(@Param("id", new ZodValidationPipe(IdSchema)) id: string) {
    return this.simulation.getEvents(id);
  }

  @Get("runs/:id/trace")
  async downloadTrace(
    @Param("id", new ZodValidationPipe(IdSchema)) id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const trace = await this.simulation.resolveTrace(id);
    response.setHeader("Content-Type", "application/octet-stream");
    response.setHeader("Content-Length", String(trace.bytes));
    if (trace.checksum) {
      response.setHeader("X-Trace-Checksum", trace.checksum);
    }
    return new StreamableFile(trace.stream());
  }
}
